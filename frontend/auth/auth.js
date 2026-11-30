/**
 * AuthProvider: logs a user in to their AT Protocol account, by OAuth or by app password.
 *
 * On the AT Protocol network each user's data lives in their own account, stored on a
 * server they choose, their PDS (Personal Data Server, e.g. bsky.social). Logging in
 * gives this app a session that can save records (events, subscriptions) there for
 * them. Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 *
 * OAuth ("Log in with Bluesky") is the default: the user approves this app on their own
 * PDS's sign-in page, so they never type a password into our site. The library handles
 * the security steps the AT Protocol requires: PKCE (proves the redirect came back to
 * the app that started it), PAR (the login request is sent to the server first, not in
 * the URL) and DPoP (every request is signed with a key that never leaves this browser,
 * so a stolen token alone is useless). App-password login is the second option.
 *
 * Mostly follows https://github.com/bluesky-social/atproto/tree/main/packages/lex/lex
 * and https://github.com/bluesky-social/cookbook/tree/main/vanillajs-oauth-web-app.
 * Note the privacy concern of using Bluesky's handle resolver (DEFAULT_HANDLE_RESOLVER):
 * it sees which handles our users log in with.
 * @module auth
 */
// The classes come from the browser package (which re-exports @atproto/oauth-client), so
// `instanceof` checks always use the same copy as the client that created the objects.
import {
  BrowserOAuthClient,
  OAuthCallbackError,
  OAuthResolverError,
  OAuthSession,
} from "@atproto/oauth-client-browser";
import { PasswordSession } from "@atproto/lex-password-session";
import { Client, XrpcAuthenticationError } from "@atproto/lex-client";
import clientMetadataTemplate from "../../shared/oauth-client-metadata.json";

/** Turns a handle into an account id (DID) during OAuth; injectable per instance. */
export const DEFAULT_HANDLE_RESOLVER = "https://bsky.social";

/** The PDS used for app-password logins (change it if we host our own PDS). */
const DEFAULT_PASSWORD_SERVICE = "https://bsky.social";

/**
 * Only the permissions the app needs: "atproto" (log in) plus writing our own three
 * record types. Read from the client metadata template, the one place it is defined,
 * which the backend also serves (GET /oauth-client-metadata.json).
 */
export const OAUTH_SCOPE = clientMetadataTemplate.scope;

/** Where the backend publishes the client metadata document in production. */
export const OAUTH_CLIENT_METADATA_PATH = "/oauth-client-metadata.json";

/**
 * Delete the app-password session an earlier version kept in localStorage, where any
 * script on the page could read its tokens. The user simply logs in again.
 * @returns {void}
 */
function forgetLegacyPasswordSession() {
  try {
    globalThis.localStorage?.removeItem(PASSWORD_SESSION_STORAGE_KEY);
  } catch {
    /* storage blocked (some private modes): nothing was stored there either */
  }
}

/**
 * The page's sessionStorage, or null where reading it throws (some private modes).
 * @returns {Storage|null} - the tab's session storage
 */
function getSessionStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * sessionStorage key of a saved app-password session (resumed on reload). It holds the
 * session's tokens, so it is never put in localStorage: sessionStorage ends with the
 * tab instead of lasting forever (see the README's "Where login data is kept").
 */
const PASSWORD_SESSION_STORAGE_KEY = "session";

/** Hostnames of a local development server (a "loopback" OAuth client). */
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1"]);

/**
 * The OAuth spec requires local redirects to use the IP address, not "localhost", so
 * a local dev site must be opened at http://127.0.0.1:<port> for OAuth to work.
 */
const LOOPBACK_REDIRECT_HOSTNAME = "127.0.0.1";

/** The local hostname OAuth cannot redirect back to (it must be 127.0.0.1). */
const LOCALHOST_HOSTNAME = "localhost";

/** Base of a loopback client id; the scope and redirect go in its query string. */
const LOOPBACK_CLIENT_ID_BASE = "http://localhost";

/** Locally, always show the sign-in page (there is no remembered consent to reuse). */
const LOCAL_SIGN_IN_PROMPT = "login";

/** Language of the PDS's sign-in page. */
const SIGN_IN_UI_LOCALE = "en";

/** OAuth `error` code the PDS returns when the user denies consent. */
const CONSENT_DENIED_ERROR = "access_denied";

/**
 * Check whether a login failure means the user cancelled (denied consent on the PDS's
 * authorization page), as opposed to something going wrong.
 * @param {unknown} error what init() or a login reported
 * @returns {boolean}
 */
export function isLoginCancelled(error) {
  return (
    error instanceof OAuthCallbackError &&
    error.params.get("error") === CONSENT_DENIED_ERROR
  );
}

/**
 * Check whether the page is served by a local development server.
 * @param {{hostname: string}} location the page's location
 * @returns {boolean}
 */
export function isLocal(location) {
  return LOOPBACK_HOSTNAMES.has(location.hostname);
}

/**
 * Build the OAuth client id. In production it is the URL of our client metadata
 * document; locally it is a "loopback" id that carries the scope and redirect itself,
 * because a PDS cannot download a document from the developer's machine.
 * See https://atproto.com/specs/oauth.
 * @param {{origin: string, hostname: string, pathname: string}} location the page's location
 * @param {string} [scope] the permissions to ask for
 * @returns {string} the client id
 */
export function buildClientId(location, scope = OAUTH_SCOPE) {
  if (!isLocal(location))
    return `${location.origin}${OAUTH_CLIENT_METADATA_PATH}`;
  const redirectUri = Object.assign(new URL(location.origin), {
    hostname: LOOPBACK_REDIRECT_HOSTNAME,
    pathname: location.pathname,
  }).href;
  const query = new URLSearchParams({ scope, redirect_uri: redirectUri });
  return `${LOOPBACK_CLIENT_ID_BASE}?${query}`;
}

/**
 * Refuse to start an OAuth login that cannot come back. Locally the PDS must redirect
 * to 127.0.0.1, which is a different origin from "localhost", so the login's saved
 * state would be missing there and the login would fail after the user approved it.
 * @param {{hostname: string, href: string}} location the page's location
 * @returns {void}
 * @throws {Error} explaining which address to open instead
 */
export function assertOAuthReachable(location) {
  if (location.hostname !== LOCALHOST_HOSTNAME) return;
  const loopbackUrl = Object.assign(new URL(location.href), {
    hostname: LOOPBACK_REDIRECT_HOSTNAME,
  });
  throw new Error(
    `Bluesky login needs the app opened at ${loopbackUrl.origin} (not localhost) during local development.`,
  );
}

/**
 * Logs users in by OAuth or app password and keeps the resulting session.
 *
 * Usage: call init() once at startup (it finishes an OAuth redirect or restores a saved
 * session), then login() when the user asks. The `on…` hooks report what happened.
 */
class AuthProvider {
  /** The OAuth client id (see buildClientId). */
  #clientId;

  /** The OAuth client from @atproto/oauth-client-browser, created by oAuthInit(). */
  #oAuthClient = null;

  /**
   * The current session: an OAuthSession or a PasswordSession; null while logged out.
   * Use `client` (or `oAuthSession`) for actual reads and writes.
   */
  #session = null;

  /** A Client (from @atproto/lex) for the current session; null while logged out. */
  #client = null;

  /** Everything injected through the constructor (see its JSDoc). */
  #dependencies;

  /**
   * The error of the last failed login, e.g. an OAuthCallbackError when the user
   * denied consent (see isLoginCancelled). Null after a successful login.
   * @type {unknown}
   */
  lastLoginFailure = null;

  /**
   * What the app passed as `returnTo` to startOAuthLogin, given back after the redirect
   * (e.g. the route of the event the user wanted to subscribe to). Null otherwise.
   * @type {string|null}
   */
  returnTo = null;

  /** Called when a login attempt fails; receives the error. Assign to handle it. */
  onFailedLogin = () => {
    console.log("Failed to login.");
  };

  /** Called when an invalid handle or password is provided; receives the error. */
  onInvalidUserInfo = () => {
    console.log("Invalid user login information was provided, cannot login.");
  };

  /** Called when a login (or a restored session) succeeds. */
  onSuccessfulLogin = () => {
    console.log("User successfully logged in.");
  };

  /** Called when the user logs out. */
  onLogout = () => {
    console.log("User has logged out.");
  };

  /**
   * @param {{location?: Location, storage?: Storage|null, handleResolver?: string,
   *   plcDirectoryUrl?: string, passwordService?: string,
   *   loadOAuthClient?: (options: object) => Promise<BrowserOAuthClient>,
   *   passwordSessionApi?: typeof PasswordSession,
   *   createClient?: (session: object) => object}} [options] all injectable for tests;
   *   `handleResolver` / `plcDirectoryUrl` come from the app config
   */
  constructor({
    location = globalThis.location,
    storage = getSessionStorage(),
    handleResolver = DEFAULT_HANDLE_RESOLVER,
    plcDirectoryUrl,
    passwordService = DEFAULT_PASSWORD_SERVICE,
    loadOAuthClient = (options) => BrowserOAuthClient.load(options),
    passwordSessionApi = PasswordSession,
    createClient = (session) => new Client(session),
  } = {}) {
    // Earlier versions kept this session's tokens in localStorage: delete them there.
    forgetLegacyPasswordSession();
    this.#clientId = buildClientId(location);
    this.#dependencies = {
      location,
      storage,
      handleResolver,
      plcDirectoryUrl,
      passwordService,
      loadOAuthClient,
      passwordSessionApi,
      createClient,
    };
  }

  /**
   * Finish an OAuth redirect or restore a saved session. Tries OAuth first, then a saved
   * app-password session. Call once at startup, before login.
   * @returns {Promise<boolean>} true when a session was recovered
   */
  async init() {
    // oAuthInit must always run (it also completes a redirect back from the PDS).
    if (await this.oAuthInit()) return true;
    return this.passwordInit();
  }

  /**
   * Create the OAuth client and let it finish a redirect back from the PDS, or restore
   * the last OAuth session. A denied consent is reported through onFailedLogin.
   * @returns {Promise<boolean>} true when an OAuth session is active
   */
  async oAuthInit() {
    const { loadOAuthClient, handleResolver, plcDirectoryUrl } =
      this.#dependencies;
    this.#oAuthClient = await loadOAuthClient({
      clientId: this.#clientId,
      handleResolver,
      ...(plcDirectoryUrl ? { plcDirectoryUrl } : {}),
    });
    let oAuthResult;
    try {
      oAuthResult = await this.#oAuthClient.init();
    } catch (error) {
      if (!(error instanceof OAuthCallbackError)) throw error;
      this.lastLoginFailure = error;
      this.onFailedLogin(error);
      return false;
    }
    if (!oAuthResult) return false;
    this.returnTo = oAuthResult.state ?? null;
    this.#adoptSession(oAuthResult.session);
    return true;
  }

  /**
   * Like oAuthInit, but returns everything the startup needs in one result, so callers
   * do not have to read lastLoginFailure and returnTo afterwards.
   * @returns {Promise<{loggedIn: boolean, loginFailure: unknown,
   *   returnTo: string|null}>} - whether an OAuth session is active, the error of a
   *   login that failed on the sign-in page (null if none), and the route the login
   *   started from (null if none)
   * @throws {Error} when the OAuth client cannot start (e.g. offline in production)
   */
  async oAuthRestore() {
    const loggedIn = await this.oAuthInit();
    return {
      loggedIn,
      loginFailure: this.lastLoginFailure,
      returnTo: this.returnTo,
    };
  }

  /**
   * Resume a saved app-password session (tokens are refreshed automatically).
   * @returns {Promise<boolean>} true when a saved session was resumed
   */
  async passwordInit() {
    const savedSession = this.#readSavedPasswordSession();
    if (!savedSession) return false;
    let session;
    try {
      session = await this.#dependencies.passwordSessionApi.resume(
        savedSession,
        this.#passwordSessionCallbacks(),
      );
    } catch (error) {
      // The saved session can no longer be used (e.g. its refresh token expired).
      this.lastLoginFailure = error;
      this.#passwordSessionCallbacks().onDeleted();
      return false;
    }
    this.#adoptSession(session);
    return true;
  }

  /**
   * Log in, by app password when one is given, otherwise by OAuth (which redirects).
   * Does nothing when someone is already logged in.
   * @param {string} handle e.g. "alice.bsky.social"
   * @param {string|null} [password] an app password, or null for OAuth
   * @returns {Promise<void>}
   */
  async login(handle, password = null) {
    if (this.isSessionValid()) return;
    if (password) await this.loginPassword(handle, password);
    else await this.loginOAuth(handle);
  }

  /**
   * Log in by OAuth, reporting failures through the hooks instead of throwing. On
   * success the page navigates to the PDS's sign-in page and never returns here.
   * @param {string} handle e.g. "alice.bsky.social"
   * @returns {Promise<void>}
   */
  async loginOAuth(handle) {
    try {
      await this.startOAuthLogin(handle);
    } catch (error) {
      this.lastLoginFailure = error;
      if (error instanceof OAuthResolverError) this.onInvalidUserInfo(error);
      else console.error(error);
      this.invalidateSession();
    }
  }

  /**
   * Send the user to their PDS's sign-in page. Unlike loginOAuth, failures throw, so a
   * login form can show them.
   * @param {string} handle e.g. "alice.bsky.social"
   * @param {{returnTo?: string}} [options] `returnTo` is given back as this.returnTo
   *   after the redirect (e.g. "#/event/did:plc:abc/3kabc")
   * @returns {Promise<void>} never resolves normally: the page navigates away
   * @throws {OAuthResolverError} when the handle cannot be found
   * @throws {Error} when init() was not called first, or locally on "localhost"
   */
  async startOAuthLogin(handle, { returnTo } = {}) {
    if (!this.#oAuthClient) throw new Error("Call init() before logging in");
    assertOAuthReachable(this.#dependencies.location);
    await this.#oAuthClient.signIn(handle.trim().replace(/^@/, ""), {
      ...(returnTo ? { state: returnTo } : {}),
      // Locally there is no remembered consent, so always show the sign-in page.
      ...(isLocal(this.#dependencies.location)
        ? { prompt: LOCAL_SIGN_IN_PROMPT }
        : {}),
      ui_locales: SIGN_IN_UI_LOCALE,
    });
  }

  /**
   * Log in with an app password. Failures are reported through the hooks.
   * @param {string} handle e.g. "alice.bsky.social"
   * @param {string} password an app password
   * @returns {Promise<void>}
   */
  async loginPassword(handle, password) {
    try {
      const session = await this.#dependencies.passwordSessionApi.login({
        service: this.#dependencies.passwordService,
        identifier: handle,
        password,
        ...this.#passwordSessionCallbacks(),
      });
      this.#adoptSession(session);
    } catch (error) {
      this.lastLoginFailure = error;
      if (error instanceof XrpcAuthenticationError)
        this.onInvalidUserInfo(error);
      else console.error(error);
      this.invalidateSession();
    }
  }

  /**
   * Log out: end the session on the server (OAuth revokes its tokens), then forget it.
   * @returns {Promise<void>}
   */
  async logout() {
    if (this.#session instanceof OAuthSession) await this.#session.signOut();
    else if (this.#session) await this.#session.logout?.();
    this.invalidateSession();
    this.onLogout();
  }

  /** Forget the current session (e.g. after it expired or was revoked). */
  invalidateSession() {
    this.#session = null;
    this.#client = null;
  }

  /** @returns {boolean} whether a session is active */
  isSessionValid() {
    return Boolean(this.#session && this.#client);
  }

  /** @returns {object|null} the @atproto/lex Client for reading and writing records */
  get client() {
    return this.#client;
  }

  /**
   * The active OAuth session, whose fetchHandler signs requests (DPoP) and refreshes
   * tokens itself. Null when logged out or logged in by app password.
   * @returns {OAuthSession|null}
   */
  get oAuthSession() {
    return this.#session instanceof OAuthSession ? this.#session : null;
  }

  /**
   * Keep a new session and report the login.
   * @param {object} session an OAuthSession or a PasswordSession
   * @returns {void}
   */
  #adoptSession(session) {
    this.#session = session;
    this.#client = this.#dependencies.createClient(session);
    this.lastLoginFailure = null;
    this.onSuccessfulLogin();
  }

  /**
   * The saved app-password session, if any.
   * @returns {object|null}
   */
  #readSavedPasswordSession() {
    try {
      const saved = this.#dependencies.storage?.getItem(
        PASSWORD_SESSION_STORAGE_KEY,
      );
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  }

  /**
   * Callbacks that keep the saved app-password session in sync with the library.
   * @returns {{onUpdated: (data: object) => void, onDeleted: () => void}}
   */
  #passwordSessionCallbacks() {
    const { storage } = this.#dependencies;
    return {
      onUpdated: (data) =>
        storage?.setItem(PASSWORD_SESSION_STORAGE_KEY, JSON.stringify(data)),
      onDeleted: () => storage?.removeItem(PASSWORD_SESSION_STORAGE_KEY),
    };
  }
}

export { AuthProvider };
