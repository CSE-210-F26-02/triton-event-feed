/**
 * OAuthLogin: "Log in with Bluesky". The user types their handle and approves this app
 * on their own Bluesky (PDS) sign-in page, so they never type a password into our site.
 *
 * Implements LoginMethod (loginMethod.js). The OAuth protocol itself (PKCE, PAR, DPoP,
 * token storage and refresh) is run by an OAuth provider (see OAuthProvider below):
 * OAuthClientAdapter (oauthClientAdapter.js) on the real site, the stand-in from
 * stubs/mockOAuth.js in ?mock mode. Requests go through the OAuth session's fetchHandler, which
 * signs each one with a key that never leaves this browser (DPoP) and refreshes expired
 * access tokens on its own. When the session can no longer be refreshed (revoked, or too
 * old) this method logs out, tells onSessionExpired, and throws the shared
 * session-expired error. Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module login/oauthLogin
 */
import {
  TokenInvalidError,
  TokenRefreshError,
  TokenRevokedError,
} from "@atproto/oauth-client-browser";
import { readXrpcResponse } from "../xrpc/xrpcRequests.js";
import { NOT_LOGGED_IN_MESSAGE } from "../accountErrors.js";
import { LoginMethod, sessionExpiredError } from "./loginMethod.js";
import { isLoginCancelled } from "./oauthClientAdapter.js";

/**
 * What OAuthLogin needs from whoever runs the OAuth protocol: OAuthClientAdapter, or the
 * ?mock stand-in (stubs/mockOAuth.js).
 * @typedef {object} OAuthProvider
 * @property {{did: string, fetchHandler: (pathname: string, init: RequestInit) =>
 *   Promise<Response>}|null} oAuthSession - the active session, null while logged out
 * @property {() => Promise<import('./oauthClientAdapter.js').OAuthRestoreResult>}
 *   oAuthRestore - at startup: finish a redirect back, or restore the last session
 * @property {(handle: string, options?: {returnTo?: string}) => Promise<void>}
 *   startOAuthLogin - send the user to the sign-in page
 * @property {() => Promise<void>} logout - end the session on the PDS and here
 * @property {() => void} invalidateSession - forget the session here only
 */

/** Stable id of this login method (also used in the login dialog's element ids). */
const OAUTH_METHOD_ID = "oauth";

/** Members an OAuthProvider must have (checked by the constructor). */
const OAUTH_PROVIDER_FUNCTIONS = Object.freeze([
  "oAuthRestore",
  "startOAuthLogin",
  "logout",
  "invalidateSession",
]);

/** Headers of a write: a JSON body, and a JSON reply expected. */
const JSON_WRITE_HEADERS = Object.freeze({
  Accept: "application/json",
  "Content-Type": "application/json",
});

/** Headers of a read: a JSON reply expected. */
const JSON_READ_HEADERS = Object.freeze({ Accept: "application/json" });

/** The XRPC method that returns an account's handle (username) for its DID. */
const DESCRIBE_REPO_METHOD = "com.atproto.repo.describeRepo";

/** Message of the error thrown when the OAuth session can no longer be used. */
export const OAUTH_SESSION_EXPIRED_MESSAGE = "Your Bluesky session has expired";

/** Errors from the OAuth library meaning the session cannot be refreshed any more. */
const SESSION_ENDED_ERRORS = [
  TokenRefreshError,
  TokenRevokedError,
  TokenInvalidError,
];

/** The login form: just the handle; the password is typed on Bluesky's own page. */
const OAUTH_FORM = Object.freeze({
  tabLabel: "Bluesky",
  fields: Object.freeze([
    Object.freeze({
      name: "handle",
      label: "Bluesky handle",
      autocomplete: "username",
      placeholder: "you.bsky.social",
      hint: "You will approve this app on Bluesky's own sign-in page. We never see your password.",
    }),
  ]),
  submitLabel: "Log in with Bluesky",
  submittingMessage: "Taking you to Bluesky to sign in…",
  failurePrefix: "Could not start the Bluesky login",
  leavesPage: true,
});

/**
 * Check whether an error means the OAuth session has ended for good.
 * @param {unknown} error - what the session's fetchHandler threw
 * @returns {boolean} - true when the session can no longer be refreshed
 */
const isSessionEnded = (error) =>
  SESSION_ENDED_ERRORS.some((errorClass) => error instanceof errorClass);

/** The OAuth login method (see the module comment). */
export class OAuthLogin extends LoginMethod {
  /** @type {OAuthProvider} */
  #authProvider;

  /** The logged-in account's handle (OAuth sessions only carry the DID). */
  #handle = null;

  /**
   * Create the method around an OAuth provider.
   * @param {{authProvider: OAuthProvider}
   *   & import('./loginMethod.js').LoginMethodHooks} options - `authProvider` runs the
   *   OAuth protocol
   * @throws {TypeError} when authProvider is missing or lacks a member
   */
  constructor({ authProvider, onSessionExpired } = {}) {
    super({ onSessionExpired });
    if (!authProvider) throw new TypeError("OAuthLogin needs authProvider");
    for (const functionName of OAUTH_PROVIDER_FUNCTIONS)
      if (typeof authProvider[functionName] !== "function")
        throw new TypeError(`OAuthLogin needs authProvider.${functionName}()`);
    this.#authProvider = authProvider;
  }

  /**
   * Stable id of this method.
   * @returns {string} - "oauth"
   */
  get id() {
    return OAUTH_METHOD_ID;
  }

  /**
   * The handle-only form (the password is typed on Bluesky's own page).
   * @returns {import('./loginMethod.js').LoginForm} - the form description
   */
  get form() {
    return OAUTH_FORM;
  }

  /**
   * Whether an OAuth session is active.
   * @returns {boolean} - true while logged in
   */
  get loggedIn() {
    return Boolean(this.#authProvider.oAuthSession);
  }

  /**
   * The logged-in account's permanent id.
   * @returns {string|null} - the DID, or null while logged out
   */
  get did() {
    return this.#authProvider.oAuthSession?.did ?? null;
  }

  /**
   * The logged-in account's username (looked up at restore()).
   * @returns {string|null} - the handle, or null while logged out or unknown
   */
  get handle() {
    return this.loggedIn ? this.#handle : null;
  }

  /**
   * At startup: finish a redirect back from the PDS, or restore the last session.
   * @returns {Promise<import('./loginMethod.js').RestoreResult>} - what was found
   * @throws {Error} when the OAuth client cannot start (e.g. offline in production)
   */
  async restore() {
    const { loggedIn, loginFailure, returnTo } =
      await this.#authProvider.oAuthRestore();
    if (loggedIn) this.#handle = await this.#lookUpHandle();
    return {
      loggedIn,
      cancelled: isLoginCancelled(loginFailure),
      loginFailure,
      returnTo,
    };
  }

  /**
   * Send the user to their PDS's sign-in page.
   * @param {import('./loginMethod.js').Credentials} credentials - {handle}
   * @param {{returnTo?: string}} [options] - the route to come back to
   * @returns {Promise<{did: null, handle: null}>} - once the browser is on its way to
   *   the sign-in page; the account is known after the redirect back (restore())
   * @throws {Error} when the handle cannot be found
   */
  async login(credentials, options) {
    await this.#authProvider.startOAuthLogin(
      String(credentials?.handle ?? ""),
      options,
    );
    return { did: null, handle: null };
  }

  /**
   * Log out: the PDS revokes the tokens, then the session is forgotten.
   * @returns {Promise<void>} - resolves once logged out
   */
  async logout() {
    await this.#authProvider.logout();
    this.#handle = null;
  }

  /**
   * Send a write through the OAuth session.
   * @param {string} xrpcMethod - e.g. "com.atproto.repo.createRecord"
   * @param {object} body - the JSON body
   * @returns {Promise<object>} - the decoded JSON reply
   */
  postXrpc(xrpcMethod, body) {
    return this.#sendThroughSession(`/xrpc/${xrpcMethod}`, {
      method: "POST",
      headers: { ...JSON_WRITE_HEADERS },
      body: JSON.stringify(body),
    });
  }

  /**
   * Send a read through the OAuth session.
   * @param {string} xrpcMethod - e.g. "com.atproto.repo.listRecords"
   * @param {URLSearchParams} params - the query parameters
   * @returns {Promise<object>} - the decoded JSON reply
   */
  getXrpc(xrpcMethod, params) {
    return this.#sendThroughSession(`/xrpc/${xrpcMethod}?${params}`, {
      method: "GET",
      headers: { ...JSON_READ_HEADERS },
    });
  }

  /**
   * Send one request through the OAuth session, ending the session for good when it
   * can no longer be refreshed.
   * @param {string} pathname - e.g. "/xrpc/com.atproto.repo.createRecord"
   * @param {RequestInit} init - the request
   * @returns {Promise<object>} - the decoded JSON reply
   * @throws {XrpcError|Error} a refused request, or the session-expired error
   */
  async #sendThroughSession(pathname, init) {
    const session = this.#authProvider.oAuthSession;
    if (!session) throw new Error(NOT_LOGGED_IN_MESSAGE);
    let response;
    try {
      response = await session.fetchHandler(pathname, init);
    } catch (error) {
      if (!isSessionEnded(error)) throw error;
      this.#authProvider.invalidateSession();
      this.#handle = null;
      this.onSessionExpired();
      throw sessionExpiredError(OAUTH_SESSION_EXPIRED_MESSAGE);
    }
    return readXrpcResponse(response);
  }

  /**
   * Look up the logged-in account's handle.
   * @returns {Promise<string|null>} - the handle, or null when it cannot be read
   */
  async #lookUpHandle() {
    const params = new URLSearchParams({ repo: this.did });
    const description = await this.getXrpc(DESCRIBE_REPO_METHOD, params).catch(
      () => ({}),
    );
    return typeof description.handle === "string" ? description.handle : null;
  }
}
