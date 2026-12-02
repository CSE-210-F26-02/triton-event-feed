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
import { APP_PASSWORD_SESSION_KEY } from "./savedLoginHints.js";

/**
 * sessionStorage key of the app-password session. Defined in savedLoginHints.js, which
 * looks for it at startup to decide whether the login code is needed.
 */
const SESSION_KEY = APP_PASSWORD_SESSION_KEY;

/** XRPC error name a PDS sends when the short-lived access token has expired. */
const EXPIRED_TOKEN_ERROR = "ExpiredToken";

/** HTTP statuses a PDS uses for an expired or rejected token. */
const TOKEN_REJECTED_STATUSES = new Set([400, 401]);

/** Message of the error thrown once the refresh token is rejected too. */
export const PASSWORD_SESSION_EXPIRED_MESSAGE =
  "Your login session has expired";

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
 * @throws {Error|XrpcError} when the account cannot be found or the login is refused
 */
async function createPasswordSession(services, identifier, appPassword) {
  const { fetchImpl, resolverBases, plcBase } = services;
  const loginName = String(identifier ?? "")
    .trim()
    .replace(/^@/, "");
  const accountDid = loginName.startsWith("did:")
    ? loginName
    : await resolveHandle(fetchImpl, resolverBases, loginName);
  const didDocument = await sendXrpc(
    fetchImpl,
    didDocumentUrl(accountDid, plcBase),
  );
  const pdsUrl = pdsUrlFromDidDocument(didDocument);
  if (!pdsUrl) throw new Error("No PDS found in DID document");
  const created = await sendXrpc(
    fetchImpl,
    `${pdsUrl}/xrpc/com.atproto.server.createSession`,
    { method: "POST", body: { identifier: loginName, password: appPassword } },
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
