/**
 * AppPasswordLogin: log in with a Bluesky handle and an app password (a password the
 * user creates for one app only, in Bluesky → Settings → Privacy and security → App
 * passwords, so we never see their real password).
 *
 * Implements LoginMethod (loginMethod.js). Logging in first finds the account's PDS
 * (accountServerDiscovery.js: handle → DID → DID document → PDS), then opens a session
 * there with @atproto/lex-password-session (createSession), which returns a short-lived
 * access token and a longer-lived refresh token. Writes go through that session: it
 * adds the access token, and when the PDS says it expired, refreshes it once and
 * retries. When the refresh token is refused too, the session is over: this method
 * forgets it, tells onSessionExpired and throws the shared session-expired error.
 *
 * The session lives only in sessionStorage (under APP_PASSWORD_SESSION_KEY, in the same
 * {did, handle, accessJwt, refreshJwt, pds} shape as before), so it survives a reload
 * but ends when the tab closes; the library itself stores nothing. Reads stay
 * unauthenticated, as before: records are public. The one exception is
 * getAuthenticatedXrpc, for reads the PDS answers only for the account itself (the
 * service auth token that proves "I am this DID" to our notifications backend).
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module login/appPasswordLogin
 */
// @atproto/lex-password-session is Bluesky's official app-password session client (the
// same monorepo as the OAuth client): it runs createSession, token refresh with retry
// and deleteSession, which this file used to re-implement by hand.
import { PasswordSession } from "@atproto/lex-password-session";
import {
  asXrpcError,
  getXrpcJson,
  readXrpcResponse,
} from "../xrpc/xrpcRequests.js";
import { getStorage, storageGet, storageSet } from "../util.js";
import {
  findAccountPds,
  normalizeLoginIdentifier,
} from "./accountServerDiscovery.js";
import { NOT_LOGGED_IN_MESSAGE } from "../accountErrors.js";
import { LoginMethod, sessionExpiredError } from "./loginMethod.js";
import { APP_PASSWORD_SESSION_KEY } from "./savedLoginHints.js";
import {
  APP_PASSWORDS_SETTINGS_URL,
  explainLoginFailure,
  lookupFailureCode,
  sessionFailureCode,
} from "./loginFailures.js";

/** Stable id of this login method (also used in the login dialog's element ids). */
const APP_PASSWORD_METHOD_ID = "app-password";

/** Message of the error thrown once the refresh token is rejected too. */
export const PASSWORD_SESSION_EXPIRED_MESSAGE =
  "Your login session has expired";

/** Thrown by login() when the handle or the app password is empty. */
export const APP_PASSWORD_CREDENTIALS_REQUIRED_MESSAGE =
  "Enter your Bluesky handle and app password";

/** Every XRPC method is served under this path of the PDS. */
const XRPC_PATH_PREFIX = "/xrpc/";

/** HTTP method of an XRPC procedure (a write). */
const PROCEDURE_HTTP_METHOD = "POST";

/** HTTP method of an XRPC query (a read). */
const QUERY_HTTP_METHOD = "GET";

/** Headers of an authenticated read: a JSON reply expected. */
const JSON_READ_HEADERS = Object.freeze({ Accept: "application/json" });

/** Headers of a write: a JSON body, and a JSON reply expected. */
const JSON_WRITE_HEADERS = Object.freeze({
  Accept: "application/json",
  "Content-Type": "application/json",
});

/** Fields of the saved session; each must be a non-empty string. */
const SAVED_SESSION_FIELDS = Object.freeze([
  "did",
  "handle",
  "accessJwt",
  "refreshJwt",
  "pds",
]);

/**
 * The notice above the app-password form (#3): app passwords are a stopgap for
 * development, kept until Bluesky login (OAuth) is the only way in.
 */
export const DEV_LOGIN_NOTICE =
  "Dev login: app passwords are a temporary way to log in while we build Bluesky login (OAuth). Use the Bluesky tab when you can.";

/** The login form: handle + app password. */
const APP_PASSWORD_FORM = Object.freeze({
  tabLabel: "App password",
  notice: DEV_LOGIN_NOTICE,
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
 * The session as saved in sessionStorage.
 * @typedef {object} SavedPasswordSession
 * @property {string} did - the account's permanent id
 * @property {string} handle - the account's username
 * @property {string} accessJwt - the short-lived access token
 * @property {string} refreshJwt - the longer-lived refresh token
 * @property {string} pds - the URL of the account's PDS
 */

/**
 * Check the AT Protocol service URLs (from the app config) are present.
 * @param {unknown} resolverBases - handle resolvers: servers that turn a username into
 *   an account id (DID)
 * @param {unknown} plcBase - the PLC directory, which lists did:plc account ids
 * @returns {void} - nothing; throws when either is missing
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
 * Convert the library's session data into the saved shape (its `service` is our `pds`).
 * @param {{did: string, handle: string, accessJwt: string, refreshJwt: string,
 *   service: string}} sessionData - PasswordSession.session
 * @returns {SavedPasswordSession} - only the fields the app needs (no e-mail etc.)
 */
function toSavedSession(sessionData) {
  const { did, handle, accessJwt, refreshJwt, service } = sessionData;
  return { did, handle, accessJwt, refreshJwt, pds: service };
}

/**
 * Convert a saved session into the session data the library resumes from.
 * @param {SavedPasswordSession} savedSession - read from sessionStorage
 * @returns {{did: string, handle: string, accessJwt: string, refreshJwt: string,
 *   service: string}} - the library's SessionData
 */
function toLibrarySessionData(savedSession) {
  const { did, handle, accessJwt, refreshJwt, pds } = savedSession;
  return { did, handle, accessJwt, refreshJwt, service: pds };
}

/**
 * Check that a value read from storage is a complete saved session.
 * @param {unknown} candidate - the parsed value (untrusted)
 * @returns {boolean} - true when every SAVED_SESSION_FIELDS entry is a non-empty string
 */
function isCompleteSavedSession(candidate) {
  return SAVED_SESSION_FIELDS.every(
    (field) =>
      typeof candidate?.[field] === "string" && candidate[field] !== "",
  );
}

/**
 * Read the saved app-password session.
 * @param {Storage|null} storage - the tab's sessionStorage
 * @returns {SavedPasswordSession|null} - the session, or null when none (or an
 *   unreadable or incomplete one) is saved
 */
function loadSavedSession(storage) {
  try {
    const savedSession = JSON.parse(
      storageGet(storage, APP_PASSWORD_SESSION_KEY) || "null",
    );
    return isCompleteSavedSession(savedSession) ? savedSession : null;
  } catch {
    return null;
  }
}

/**
 * Check what the user typed into the form, and clean up the login name.
 * @param {import('./loginMethod.js').Credentials} credentials - {handle, password}
 * @returns {{loginName: string, password: string}} - the cleaned handle (or DID) and
 *   the app password
 * @throws {TypeError} APP_PASSWORD_CREDENTIALS_REQUIRED_MESSAGE when either is empty
 */
function readCredentials(credentials) {
  const loginName = normalizeLoginIdentifier(credentials?.handle);
  const password = credentials?.password;
  if (!loginName || typeof password !== "string" || !password)
    throw new TypeError(APP_PASSWORD_CREDENTIALS_REQUIRED_MESSAGE);
  return { loginName, password };
}

/** The app-password login method (see the module comment). */
export class AppPasswordLogin extends LoginMethod {
  /** @type {import('./accountServerDiscovery.js').DiscoveryServices} */
  #services;

  /** @type {Storage|null} */
  #storage;

  /** The open session (from @atproto/lex-password-session); null while logged out. */
  #passwordSession = null;

  /**
   * Create the method, resuming a session saved in this tab (no network request).
   * @param {{resolverBases: string[], plcBase: string, fetchImpl?: typeof fetch,
   *   storage?: Storage|null} & import('./loginMethod.js').LoginMethodHooks} options -
   *   `resolverBases` / `plcBase` come from the app config
   *   (VITE_ATPROTO_HANDLE_RESOLVER_URLS / VITE_ATPROTO_PLC_DIRECTORY_URL);
   *   `fetchImpl` is the ?mock fake PDS (mockMode.js) or a test fake; `storage` is
   *   injected for tests
   * @throws {TypeError} when a service URL is missing or fetchImpl is not a function
   */
  constructor({
    resolverBases,
    plcBase,
    fetchImpl = (...fetchArguments) => fetch(...fetchArguments),
    storage = getStorage("sessionStorage"),
    onSessionExpired,
  } = {}) {
    super({ onSessionExpired });
    assertServiceUrls(resolverBases, plcBase);
    if (typeof fetchImpl !== "function")
      throw new TypeError("AppPasswordLogin needs fetchImpl to be a function");
    this.#services = { fetchImpl, resolverBases, plcBase };
    this.#storage = storage;
    this.#passwordSession = this.#resumeSavedSession();
  }

  /**
   * Stable id of this method.
   * @returns {string} - "app-password"
   */
  get id() {
    return APP_PASSWORD_METHOD_ID;
  }

  /**
   * The handle + app password form.
   * @returns {import('./loginMethod.js').LoginForm} - the form description
   */
  get form() {
    return APP_PASSWORD_FORM;
  }

  /**
   * Whether a session is open.
   * @returns {boolean} - true while logged in
   */
  get loggedIn() {
    return this.#activeSessionData() !== null;
  }

  /**
   * The logged-in account's permanent id.
   * @returns {string|null} - the DID, or null while logged out
   */
  get did() {
    return this.#activeSessionData()?.did ?? null;
  }

  /**
   * The logged-in account's username.
   * @returns {string|null} - the handle, or null while logged out
   */
  get handle() {
    return this.#activeSessionData()?.handle ?? null;
  }

  /**
   * Log in with a handle (or DID) and an app password.
   * @param {import('./loginMethod.js').Credentials} credentials - {handle, password}
   * @returns {Promise<{did: string, handle: string}>} - the logged-in account
   * @throws {TypeError} when the handle or password is empty
   * @throws {import('./loginFailures.js').LoginError} when the account cannot be found,
   *   its servers cannot be reached or the login is refused (the message says which,
   *   and what to do)
   * @throws {Error} any other failure, unchanged
   */
  async login(credentials) {
    const { loginName, password } = readCredentials(credentials);
    const pdsUrl = await explainLoginFailure(
      () => findAccountPds(this.#services, loginName),
      lookupFailureCode,
    );
    const passwordSession = await explainLoginFailure(
      () => this.#openSession(pdsUrl, loginName, password),
      sessionFailureCode,
    );
    this.#passwordSession = passwordSession;
    this.#saveSession(passwordSession);
    return { did: this.did, handle: this.handle };
  }

  /**
   * Forget the session here, then ask the PDS to end it (best effort).
   * @returns {Promise<void>} - resolves once the PDS answered (or failed to)
   */
  async logout() {
    const endedSession = this.#passwordSession;
    this.#forgetSession();
    if (!endedSession || endedSession.destroyed) return;
    await endedSession.logout().catch(() => {});
  }

  /**
   * Send a logged-in write through the session, which refreshes an expired access
   * token once and retries. When the refresh token is refused too, the session is
   * over: it is forgotten, onSessionExpired is told, and a session-expired error is
   * thrown.
   * @param {string} xrpcMethod - e.g. "com.atproto.repo.createRecord"
   * @param {object} body - the JSON body
   * @returns {Promise<object>} - the decoded JSON reply
   * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out, or the session-expired error
   * @throws {import('../xrpc/xrpcRequests.js').XrpcError} when the PDS refuses the write
   */
  async postXrpc(xrpcMethod, body) {
    return this.#sendThroughSession(`${XRPC_PATH_PREFIX}${xrpcMethod}`, {
      method: PROCEDURE_HTTP_METHOD,
      headers: { ...JSON_WRITE_HEADERS },
      body: JSON.stringify(body),
    });
  }

  /**
   * Send a read that must prove who is asking (e.g. com.atproto.server.getServiceAuth)
   * through the session, which adds the access token and refreshes it like a write.
   * Every other read stays unauthenticated (see getXrpc).
   * @param {string} xrpcMethod - e.g. "com.atproto.server.getServiceAuth"
   * @param {URLSearchParams} params - the query parameters
   * @returns {Promise<object>} - the decoded JSON reply
   * @throws {TypeError} when the method name is empty or params is not URLSearchParams
   * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out, or the session-expired error
   * @throws {import('../xrpc/xrpcRequests.js').XrpcError} when the PDS refuses the read
   */
  async getAuthenticatedXrpc(xrpcMethod, params) {
    if (typeof xrpcMethod !== "string" || !xrpcMethod)
      throw new TypeError("getAuthenticatedXrpc needs an XRPC method name");
    if (!(params instanceof URLSearchParams))
      throw new TypeError("getAuthenticatedXrpc needs URLSearchParams");
    return this.#sendThroughSession(
      `${XRPC_PATH_PREFIX}${xrpcMethod}?${params}`,
      { method: QUERY_HTTP_METHOD, headers: { ...JSON_READ_HEADERS } },
    );
  }

  /**
   * Send a read to the account's PDS. Records are public, so no token is sent (and
   * none can expire).
   * @param {string} xrpcMethod - e.g. "com.atproto.repo.listRecords"
   * @param {URLSearchParams} params - the query parameters
   * @returns {Promise<object>} - the decoded JSON reply
   * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out
   * @throws {import('../xrpc/xrpcRequests.js').XrpcError} when the PDS refuses the read
   */
  async getXrpc(xrpcMethod, params) {
    const { service: pdsUrl } = this.#requireSession().session;
    return getXrpcJson(
      this.#services.fetchImpl,
      `${pdsUrl}${XRPC_PATH_PREFIX}${xrpcMethod}?${params}`,
    );
  }

  /**
   * Send one request through the session, which adds the access token, and refreshes
   * an expired one once and retries. When the refresh token is refused too, the
   * session is over (see #endExpiredSession).
   * @param {string} pathname - e.g. "/xrpc/com.atproto.repo.createRecord"
   * @param {RequestInit} requestInit - the request (method, headers, body)
   * @returns {Promise<object>} - the decoded JSON reply
   * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out, or the session-expired error
   * @throws {import('../xrpc/xrpcRequests.js').XrpcError} when the PDS refuses it
   */
  async #sendThroughSession(pathname, requestInit) {
    const passwordSession = this.#requireSession();
    const response = await passwordSession.fetchHandler(pathname, requestInit);
    if (passwordSession.destroyed) this.#endExpiredSession(passwordSession);
    // The session may have refreshed its tokens: keep the new ones for a reload.
    if (passwordSession === this.#passwordSession)
      this.#saveSession(passwordSession);
    return readXrpcResponse(response);
  }

  /**
   * Open a session on the account's PDS (createSession).
   * @param {string} pdsUrl - the account's PDS
   * @param {string} loginName - the cleaned handle or DID
   * @param {string} password - the app password
   * @returns {Promise<PasswordSession>} - the open session
   * @throws {import('../xrpc/xrpcRequests.js').XrpcError|Error} when the PDS refuses the login
   *   (as an XrpcError) or cannot be reached
   */
  async #openSession(pdsUrl, loginName, password) {
    try {
      return await PasswordSession.login({
        service: pdsUrl,
        identifier: loginName,
        password,
        fetch: this.#services.fetchImpl,
      });
    } catch (error) {
      throw asXrpcError(error);
    }
  }

  /**
   * Resume the session saved in this tab, if any. Nothing is sent: the session's own
   * retry refreshes the tokens on the first write that needs it.
   * @returns {PasswordSession|null} - the resumed session, or null when none is saved
   */
  #resumeSavedSession() {
    const savedSession = loadSavedSession(this.#storage);
    if (!savedSession) return null;
    return new PasswordSession(toLibrarySessionData(savedSession), {
      fetch: this.#services.fetchImpl,
    });
  }

  /**
   * The open session's data, or null while logged out (or once the library ended it).
   * @returns {{did: string, handle: string, service: string}|null} - the session data
   */
  #activeSessionData() {
    const passwordSession = this.#passwordSession;
    if (!passwordSession || passwordSession.destroyed) return null;
    return passwordSession.session;
  }

  /**
   * The open session, or the not-logged-in error.
   * @returns {PasswordSession} - the open session
   * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out
   */
  #requireSession() {
    if (!this.#activeSessionData()) throw new Error(NOT_LOGGED_IN_MESSAGE);
    return this.#passwordSession;
  }

  /**
   * End a session the library found could not be refreshed any more.
   * @param {PasswordSession} passwordSession - the session a write was sent through
   * @returns {never} - always throws
   * @throws {Error} the session-expired error, or NOT_LOGGED_IN_MESSAGE when the user
   *   had already logged out of that session
   */
  #endExpiredSession(passwordSession) {
    if (passwordSession !== this.#passwordSession)
      throw new Error(NOT_LOGGED_IN_MESSAGE);
    this.#forgetSession();
    this.onSessionExpired();
    throw sessionExpiredError(PASSWORD_SESSION_EXPIRED_MESSAGE);
  }

  /**
   * Save a session in sessionStorage, so it survives a reload of this tab.
   * @param {PasswordSession} passwordSession - the session to save
   * @returns {void} - nothing
   */
  #saveSession(passwordSession) {
    storageSet(
      this.#storage,
      APP_PASSWORD_SESSION_KEY,
      JSON.stringify(toSavedSession(passwordSession.session)),
    );
  }

  /**
   * Forget the session here and in sessionStorage.
   * @returns {void} - nothing
   */
  #forgetSession() {
    this.#passwordSession = null;
    storageSet(this.#storage, APP_PASSWORD_SESSION_KEY, null);
  }
}
