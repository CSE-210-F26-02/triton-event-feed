/**
 * OAuthLogin: "Log in with Bluesky". The user types their handle and approves this app
 * on their own Bluesky (PDS) sign-in page, so they never type a password into our site.
 *
 * Implements LoginMethod (loginMethod.js). The OAuth protocol itself (PKCE, PAR, DPoP,
 * token storage and refresh) is run by Charlie's AuthProvider (frontend/auth/auth.js),
 * which this class wraps. Requests go through the OAuth session's fetchHandler, which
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
import { isLoginCancelled } from "../../auth/auth.js";
import { readXrpcResponse } from "../atproto.js";
import { NOT_LOGGED_IN_MESSAGE } from "../repoRecords.js";
import { LoginMethod, sessionExpiredError } from "./loginMethod.js";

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
 * @param {unknown} error
 * @returns {boolean}
 */
const isSessionEnded = (error) =>
  SESSION_ENDED_ERRORS.some((errorClass) => error instanceof errorClass);

/** The OAuth login method (see the module comment). */
export class OAuthLogin extends LoginMethod {
  /** @type {import('../../auth/auth.js').AuthProvider} */
  #authProvider;

  /** The logged-in account's handle (OAuth sessions only carry the DID). */
  #handle = null;

  /**
   * @param {{authProvider: import('../../auth/auth.js').AuthProvider}
   *   & import('./loginMethod.js').LoginMethodHooks} options `authProvider` runs the
   *   OAuth protocol
   * @throws {TypeError} when authProvider is missing
   */
  constructor({ authProvider, onSessionExpired }) {
    super({ onSessionExpired });
    if (!authProvider) throw new TypeError("OAuthLogin needs authProvider");
    this.#authProvider = authProvider;
  }

  /** @returns {string} */
  get id() {
    return "oauth";
  }

  /** @returns {import('./loginMethod.js').LoginForm} */
  get form() {
    return OAUTH_FORM;
  }

  /** @returns {boolean} */
  get loggedIn() {
    return Boolean(this.#authProvider.oAuthSession);
  }

  /** @returns {string|null} */
  get did() {
    return this.#authProvider.oAuthSession?.did ?? null;
  }

  /** @returns {string|null} */
  get handle() {
    return this.loggedIn ? this.#handle : null;
  }

  /**
   * At startup: finish a redirect back from the PDS, or restore the last session.
   * @returns {Promise<import('./loginMethod.js').RestoreResult>}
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
   * @param {import('./loginMethod.js').Credentials} credentials {handle}
   * @param {{returnTo?: string}} [options] the route to come back to
   * @returns {Promise<{did: null, handle: null}>} once the browser is on its way to
   *   the sign-in page; the account is known after the redirect back (restore())
   * @throws {Error} when the handle cannot be found
   */
  async login({ handle }, options) {
    await this.#authProvider.startOAuthLogin(String(handle ?? ""), options);
    return { did: null, handle: null };
  }

  /** Log out: the PDS revokes the tokens, then the session is forgotten. */
  async logout() {
    await this.#authProvider.logout();
    this.#handle = null;
  }

  /**
   * Send a write through the OAuth session.
   * @param {string} xrpcMethod e.g. "com.atproto.repo.createRecord"
   * @param {object} body the JSON body
   * @returns {Promise<object>} the decoded JSON reply
   */
  postXrpc(xrpcMethod, body) {
    return this.#sendThroughSession(`/xrpc/${xrpcMethod}`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  }

  /**
   * Send a read through the OAuth session.
   * @param {string} xrpcMethod e.g. "com.atproto.repo.listRecords"
   * @param {URLSearchParams} params the query parameters
   * @returns {Promise<object>} the decoded JSON reply
   */
  getXrpc(xrpcMethod, params) {
    return this.#sendThroughSession(`/xrpc/${xrpcMethod}?${params}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
  }

  /**
   * Send one request through the OAuth session, ending the session for good when it
   * can no longer be refreshed.
   * @param {string} pathname e.g. "/xrpc/com.atproto.repo.createRecord"
   * @param {RequestInit} init the request
   * @returns {Promise<object>} the decoded JSON reply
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
   * @returns {Promise<string|null>} the handle, or null when it cannot be read
   */
  async #lookUpHandle() {
    const params = new URLSearchParams({ repo: this.did });
    const description = await this.getXrpc(DESCRIBE_REPO_METHOD, params).catch(
      () => ({}),
    );
    return typeof description.handle === "string" ? description.handle : null;
  }
}
