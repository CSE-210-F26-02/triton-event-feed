/**
 * AppPasswordLogin: log in with a Bluesky handle and an app password (a password the
 * user creates for one app only, in Bluesky → Settings → Privacy and security → App
 * passwords, so we never see their real password).
 *
 * Implements LoginMethod (loginMethod.js). Logging in takes four steps: handle → DID
 * (handle resolver), DID → DID document, DID document → the account's PDS, then
 * createSession on that PDS, which returns a short-lived access token and a longer-lived
 * refresh token. Requests carry the access token; when it expires it is refreshed once
 * and the request retried. The session lives in sessionStorage, so it survives a reload
 * but ends when the tab closes. Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module login/appPasswordLogin
 */
import {
  XrpcError,
  didDocumentUrl,
  pdsUrlFromDidDocument,
  resolveHandle,
  sendXrpc,
} from "../atproto.js";
import { NOT_LOGGED_IN_MESSAGE } from "../repoRecords.js";
import { getStorage, storageGet, storageSet } from "../util.js";
import { LoginMethod, sessionExpiredError } from "./loginMethod.js";

/** sessionStorage key of the app-password session. */
const SESSION_KEY = "cm:atproto-session";

/** XRPC error name a PDS sends when the short-lived access token has expired. */
const EXPIRED_TOKEN_ERROR = "ExpiredToken";

/** HTTP statuses a PDS uses for an expired or rejected token. */
const TOKEN_REJECTED_STATUSES = new Set([400, 401]);

/** Message of the error thrown once the refresh token is rejected too. */
export const PASSWORD_SESSION_EXPIRED_MESSAGE =
  "Your login session has expired";

/** Bluesky's settings page where users create app passwords. */
export const APP_PASSWORDS_SETTINGS_URL =
  "https://bsky.app/settings/app-passwords";

/**
 * What the login form says when a login fails, one message per cause. The PDS's own
 * messages ("Invalid identifier or password", "Failed to fetch") don't say what to do.
 */
export const LOGIN_FAILURE_MESSAGES = Object.freeze({
  handleNotFound:
    "We couldn't find that Bluesky handle. Check the spelling, e.g. alice.bsky.social.",
  directoryUnreachable:
    "Couldn't reach Bluesky to look up that handle. Check your connection and try again.",
  noPds:
    "That account doesn't list a Bluesky server (PDS), so it can't log in here.",
  pdsUnreachable:
    "Couldn't reach your Bluesky server (PDS). Check your connection, or try again in a minute.",
  wrongPassword:
    "That app password didn't work. Check it, or create a new one in Bluesky's settings.",
  needsAppPassword:
    "This account asked for an email code, which means a main password was used. Log in with an app password instead.",
});

/** A login that failed for a known reason; `code` names the reason, `cause` the original error. */
export class LoginError extends Error {
  /**
   * @param {keyof typeof LOGIN_FAILURE_MESSAGES} code
   * @param {unknown} cause
   */
  constructor(code, cause) {
    super(LOGIN_FAILURE_MESSAGES[code], { cause });
    this.name = "LoginError";
    this.code = code;
  }
}

/** HTTP status from which a server error means "the PDS is down", not "you got it wrong". */
const SERVER_ERROR_STATUS = 500;

/**
 * Run one step of the login, turning its failure into a LoginError.
 * @template T
 * @param {() => Promise<T>} step
 * @param {(error: unknown) => (keyof typeof LOGIN_FAILURE_MESSAGES|null)} codeFor
 *   the reason for a failure, or null to rethrow it unchanged
 * @returns {Promise<T>}
 */
async function loginStep(step, codeFor) {
  try {
    return await step();
  } catch (error) {
    const code = codeFor(error);
    throw code ? new LoginError(code, error) : error;
  }
}

/**
 * Why a handle or DID document lookup failed: the server answered "no such account",
 * or it could not be reached at all (fetch rejects with a TypeError).
 * @param {unknown} error
 * @returns {"handleNotFound"|"directoryUnreachable"|null}
 */
const lookupFailure = (error) => {
  if (error instanceof XrpcError)
    return error.status >= SERVER_ERROR_STATUS
      ? "directoryUnreachable"
      : "handleNotFound";
  if (error instanceof TypeError) return "directoryUnreachable";
  return null;
};

/**
 * Why createSession failed.
 * @param {unknown} error
 * @returns {"wrongPassword"|"needsAppPassword"|"pdsUnreachable"|null}
 */
const sessionFailure = (error) => {
  if (error instanceof TypeError) return "pdsUnreachable";
  if (!(error instanceof XrpcError)) return null;
  if (error.status >= SERVER_ERROR_STATUS) return "pdsUnreachable";
  if (error.error === "AuthFactorTokenRequired") return "needsAppPassword";
  if (error.status === 401) return "wrongPassword";
  return null;
};

/** The login form: handle + app password. */
const APP_PASSWORD_FORM = Object.freeze({
  tabLabel: "App password",
  fields: Object.freeze([
    Object.freeze({
      name: "handle",
      label: "Bluesky handle",
      autocomplete: "username",
      placeholder: "you.bsky.social",
    }),
    Object.freeze({
      name: "password",
      label: "App password",
      type: "password",
      autocomplete: "current-password",
      hint: "Create one in Bluesky → Settings → Privacy and security → App passwords. Never use your main password.",
      hintLink: Object.freeze({
        href: APP_PASSWORDS_SETTINGS_URL,
        text: "Open app password settings",
      }),
    }),
  ]),
  submitLabel: "Log in",
  submittingMessage: "Logging in…",
  failurePrefix: "Login failed",
  leavesPage: false,
});

/**
 * Check the AT Protocol service URLs (from the app config) are present.
 * @param {unknown} resolverBases handle resolvers: servers that turn a username into
 *   an account id (DID)
 * @param {unknown} plcBase the PLC directory, which lists did:plc account ids
 * @returns {void}
 * @throws {TypeError} when either is missing
 */
function assertServiceUrls(resolverBases, plcBase) {
  const hasResolvers =
    Array.isArray(resolverBases) &&
    resolverBases.length > 0 &&
    resolverBases.every((base) => typeof base === "string" && base);
  if (!hasResolvers || typeof plcBase !== "string" || !plcBase)
    throw new TypeError(
      "AppPasswordLogin needs resolverBases and plcBase (see src/config.js)",
    );
}

/**
 * Log in with an app password: handle → DID → DID document → PDS → createSession.
 * @param {{fetchImpl: typeof fetch, resolverBases: string[], plcBase: string}} services
 * @param {string} identifier username (e.g. alice.bsky.social) or account id (DID)
 * @param {string} appPassword a password the user created for this app only
 * @returns {Promise<{did: string, handle: string, accessJwt: string, refreshJwt: string,
 *   pds: string}>} the new session
 * @throws {LoginError} when the account cannot be found, its servers cannot be
 *   reached or the login is refused (message says which and what to do)
 */
async function createPasswordSession(services, identifier, appPassword) {
  const { fetchImpl, resolverBases, plcBase } = services;
  const loginName = String(identifier ?? "")
    .trim()
    .replace(/^@/, "");
  const accountDid = loginName.startsWith("did:")
    ? loginName
    : await loginStep(
        () => resolveHandle(fetchImpl, resolverBases, loginName),
        lookupFailure,
      );
  const didDocument = await loginStep(
    () => sendXrpc(fetchImpl, didDocumentUrl(accountDid, plcBase)),
    lookupFailure,
  );
  const pdsUrl = pdsUrlFromDidDocument(didDocument);
  if (!pdsUrl) throw new LoginError("noPds", null);
  const created = await loginStep(
    () =>
      sendXrpc(fetchImpl, `${pdsUrl}/xrpc/com.atproto.server.createSession`, {
        method: "POST",
        body: { identifier: loginName, password: appPassword },
      }),
    sessionFailure,
  );
  const { did, handle, accessJwt, refreshJwt } = created;
  return { did, handle, accessJwt, refreshJwt, pds: pdsUrl };
}

/**
 * Check whether an XRPC error means the short-lived access token has expired.
 * @param {unknown} error
 * @returns {boolean}
 */
const isExpiredToken = (error) =>
  error instanceof XrpcError &&
  TOKEN_REJECTED_STATUSES.has(error.status) &&
  error.error === EXPIRED_TOKEN_ERROR;

/**
 * Check whether the PDS refused a refresh token (the session is over).
 * @param {unknown} error
 * @returns {boolean}
 */
const isRefreshRejected = (error) =>
  error instanceof XrpcError && TOKEN_REJECTED_STATUSES.has(error.status);

/**
 * Read the saved app-password session.
 * @param {Storage|null} storage
 * @returns {object|null} the session, or null when none (or an unreadable one) is saved
 */
function loadSavedSession(storage) {
  try {
    return JSON.parse(storageGet(storage, SESSION_KEY) || "null");
  } catch {
    return null;
  }
}

/** The app-password login method (see the module comment). */
export class AppPasswordLogin extends LoginMethod {
  /** @type {{fetchImpl: typeof fetch, resolverBases: string[], plcBase: string}} */
  #services;

  /** @type {Storage|null} */
  #storage;

  /** @type {{did: string, handle: string, accessJwt: string, refreshJwt: string, pds: string}|null} */
  #session;

  /**
   * @param {{resolverBases: string[], plcBase: string, fetchImpl?: typeof fetch,
   *   storage?: Storage|null} & import('./loginMethod.js').LoginMethodHooks} options
   *   `resolverBases` / `plcBase` come from the app config
   *   (VITE_ATPROTO_HANDLE_RESOLVER_URLS / VITE_ATPROTO_PLC_DIRECTORY_URL);
   *   `fetchImpl` and `storage` are injected for tests
   * @throws {TypeError} when a service URL is missing
   */
  constructor({
    resolverBases,
    plcBase,
    fetchImpl = (...fetchArguments) => fetch(...fetchArguments),
    storage = getStorage("sessionStorage"),
    onSessionExpired,
  }) {
    super({ onSessionExpired });
    assertServiceUrls(resolverBases, plcBase);
    this.#services = { fetchImpl, resolverBases, plcBase };
    this.#storage = storage;
    this.#session = loadSavedSession(storage);
  }

  /** @returns {string} */
  get id() {
    return "app-password";
  }

  /** @returns {import('./loginMethod.js').LoginForm} */
  get form() {
    return APP_PASSWORD_FORM;
  }

  /** @returns {boolean} */
  get loggedIn() {
    return Boolean(this.#session);
  }

  /** @returns {string|null} */
  get did() {
    return this.#session?.did ?? null;
  }

  /** @returns {string|null} */
  get handle() {
    return this.#session?.handle ?? null;
  }

  /**
   * Log in with a handle (or DID) and an app password.
   * @param {import('./loginMethod.js').Credentials} credentials {handle, password}
   * @returns {Promise<{did: string, handle: string}>}
   * @throws {Error|XrpcError} when the account cannot be found or the login is refused
   */
  async login({ handle, password }) {
    this.#save(await createPasswordSession(this.#services, handle, password));
    return { did: this.#session.did, handle: this.#session.handle };
  }

  /** Forget the session here, then ask the PDS to end it (best effort). */
  async logout() {
    const endedSession = this.#session;
    this.#save(null);
    if (!endedSession) return;
    await sendXrpc(
      this.#services.fetchImpl,
      `${endedSession.pds}/xrpc/com.atproto.server.deleteSession`,
      { method: "POST", token: endedSession.refreshJwt },
    ).catch(() => {});
  }

  /**
   * Send a logged-in write, refreshing the access token once if it has expired. When
   * the refresh token is refused too, the session is over: it is forgotten,
   * onSessionExpired is told, and a session-expired error is thrown.
   * @param {string} xrpcMethod e.g. "com.atproto.repo.createRecord"
   * @param {object} body the JSON body
   * @returns {Promise<object>} the decoded JSON reply
   */
  async postXrpc(xrpcMethod, body) {
    if (!this.#session) throw new Error(NOT_LOGGED_IN_MESSAGE);
    try {
      return await this.#sendLoggedIn(xrpcMethod, body);
    } catch (error) {
      if (!isExpiredToken(error)) throw error;
      await this.#refresh();
      return this.#sendLoggedIn(xrpcMethod, body);
    }
  }

  /**
   * Send a read. Records are public, so no token is sent (and none can expire).
   * @param {string} xrpcMethod e.g. "com.atproto.repo.listRecords"
   * @param {URLSearchParams} params the query parameters
   * @returns {Promise<object>} the decoded JSON reply
   */
  async getXrpc(xrpcMethod, params) {
    if (!this.#session) throw new Error(NOT_LOGGED_IN_MESSAGE);
    return sendXrpc(
      this.#services.fetchImpl,
      `${this.#session.pds}/xrpc/${xrpcMethod}?${params}`,
    );
  }

  /**
   * Send one write with the current access token.
   * @param {string} xrpcMethod
   * @param {object} body
   * @returns {Promise<object>}
   */
  #sendLoggedIn(xrpcMethod, body) {
    return sendXrpc(
      this.#services.fetchImpl,
      `${this.#session.pds}/xrpc/${xrpcMethod}`,
      { method: "POST", body, token: this.#session.accessJwt },
    );
  }

  /** Swap the refresh token for a new pair of tokens, or end the session. */
  async #refresh() {
    let refreshed;
    try {
      refreshed = await sendXrpc(
        this.#services.fetchImpl,
        `${this.#session.pds}/xrpc/com.atproto.server.refreshSession`,
        { method: "POST", token: this.#session.refreshJwt },
      );
    } catch (error) {
      if (!isRefreshRejected(error)) throw error;
      this.#save(null);
      this.onSessionExpired();
      throw sessionExpiredError(PASSWORD_SESSION_EXPIRED_MESSAGE);
    }
    const { accessJwt, refreshJwt } = refreshed;
    const handle = refreshed.handle || this.#session.handle;
    this.#save({ ...this.#session, accessJwt, refreshJwt, handle });
  }

  /** @param {object|null} nextSession the session to remember; null logs out */
  #save(nextSession) {
    this.#session = nextSession;
    storageSet(
      this.#storage,
      SESSION_KEY,
      nextSession && JSON.stringify(nextSession),
    );
  }
}
