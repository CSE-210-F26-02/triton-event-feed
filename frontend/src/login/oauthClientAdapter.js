/**
 * OAuthClientAdapter: runs "Log in with Bluesky" (AT Protocol OAuth) for OAuthLogin, on
 * top of @atproto/oauth-client-browser.
 *
 * On the AT Protocol network each user's data lives in their own account, stored on a
 * server they choose, their PDS (Personal Data Server, e.g. bsky.social). With OAuth the
 * user approves this app on their own PDS's sign-in page, so they never type a password
 * into our site. The library handles the security steps the AT Protocol requires: PKCE
 * (proves the redirect came back to the app that started it), PAR (the login request is
 * sent to the server first, not in the URL) and DPoP (every request is signed with a key
 * that never leaves this browser, so a stolen token alone is useless).
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 *
 * This adapter is the "OAuth provider" OAuthLogin (oauthLogin.js) talks to; in ?mock
 * mode stubs/mockOAuth.js stands in for it with the same members. It only wraps the
 * library: it builds the client id, starts the redirect to the sign-in page, finishes
 * the redirect back (oAuthRestore), and ends the session. Outcomes are returned or
 * thrown, never reported through callbacks.
 *
 * Mostly follows https://github.com/bluesky-social/cookbook/tree/main/vanillajs-oauth-web-app.
 * Note the privacy concern of using Bluesky's handle resolver (DEFAULT_HANDLE_RESOLVER):
 * it sees which handles our users log in with.
 * @module login/oauthClientAdapter
 */
// The classes come from the browser package (which re-exports @atproto/oauth-client), so
// `instanceof` checks always use the same copy as the client that created the objects.
import {
  BrowserOAuthClient,
  OAuthCallbackError,
} from "@atproto/oauth-client-browser";
import clientMetadataTemplate from "../../../shared/oauth-client-metadata.json";
import { normalizeLoginIdentifier } from "./accountServerDiscovery.js";

/** Turns a handle into an account id (DID) during OAuth; injectable per instance. */
export const DEFAULT_HANDLE_RESOLVER = "https://bsky.social";

/**
 * Only the permissions the app needs: "atproto" (log in) plus writing our own four
 * record types (event, group, listener, subscription). Read from the client metadata template, the one place it is defined,
 * which the backend also serves (GET /oauth-client-metadata.json).
 */
export const OAUTH_SCOPE = clientMetadataTemplate.scope;

/** Where the backend publishes the client metadata document in production. */
export const OAUTH_CLIENT_METADATA_PATH = "/oauth-client-metadata.json";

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

/** Name of the callback parameter holding the OAuth error code. */
const CALLBACK_ERROR_PARAMETER = "error";

/**
 * What oAuthRestore found when the app started.
 * @typedef {object} OAuthRestoreResult
 * @property {boolean} loggedIn - true when an OAuth session is active
 * @property {unknown} loginFailure - the error of a login that failed (or was
 *   cancelled) on the sign-in page, null if none
 * @property {string|null} returnTo - what the login passed as `returnTo` (e.g. the route
 *   of the event the user wanted to subscribe to), null if none
 */

/**
 * Check whether a login failure means the user cancelled (denied consent on the PDS's
 * authorization page), as opposed to something going wrong.
 * @param {unknown} error - what oAuthRestore reported as the login failure
 * @returns {boolean} - true for a denied consent
 */
export function isLoginCancelled(error) {
  return (
    error instanceof OAuthCallbackError &&
    error.params.get(CALLBACK_ERROR_PARAMETER) === CONSENT_DENIED_ERROR
  );
}

/**
 * Check whether the page is served by a local development server.
 * @param {{hostname: string}} location - the page's location
 * @returns {boolean} - true on localhost or 127.0.0.1
 */
export function isLocal(location) {
  return LOOPBACK_HOSTNAMES.has(location?.hostname);
}

/**
 * Build the OAuth client id. In production it is the URL of our client metadata
 * document; locally it is a "loopback" id that carries the scope and redirect itself,
 * because a PDS cannot download a document from the developer's machine.
 * See https://atproto.com/specs/oauth.
 * @param {{origin: string, hostname: string, pathname: string}} location - the page's
 *   location
 * @param {string} [scope] - the permissions to ask for
 * @returns {string} - the client id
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
 * @param {{hostname: string, href: string}} location - the page's location
 * @returns {void} - nothing; throws on localhost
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
 * The options of OAuthClient.signIn: the route to come back to, the sign-in page's
 * language and, locally, always showing the sign-in page.
 * @param {{hostname: string}} location - the page's location
 * @param {string|undefined} returnTo - given back by oAuthRestore after the redirect
 * @returns {object} - the signIn options
 */
function signInOptions(location, returnTo) {
  return {
    ...(returnTo ? { state: returnTo } : {}),
    // Locally there is no remembered consent, so always show the sign-in page.
    ...(isLocal(location) ? { prompt: LOCAL_SIGN_IN_PROMPT } : {}),
    ui_locales: SIGN_IN_UI_LOCALE,
  };
}

/**
 * Check the adapter's dependencies before using them.
 * @param {{location: unknown, handleResolver: unknown, loadOAuthClient: unknown}}
 *   dependencies - what the constructor was given
 * @returns {void} - nothing; throws when one is unusable
 * @throws {TypeError} naming the unusable dependency
 */
function assertAdapterDependencies({
  location,
  handleResolver,
  loadOAuthClient,
}) {
  if (typeof location?.origin !== "string" || !location.hostname)
    throw new TypeError("OAuthClientAdapter needs the page location");
  if (typeof handleResolver !== "string" || !handleResolver)
    throw new TypeError("OAuthClientAdapter needs a handle resolver URL");
  if (typeof loadOAuthClient !== "function")
    throw new TypeError("OAuthClientAdapter needs a loadOAuthClient function");
}

/** Runs the OAuth login through @atproto/oauth-client-browser (see the module comment). */
export class OAuthClientAdapter {
  /** The OAuth client id (see buildClientId). */
  #clientId;

  /** The OAuth client from @atproto/oauth-client-browser, created by oAuthRestore(). */
  #oAuthClient = null;

  /** The active OAuthSession; null while logged out. */
  #session = null;

  /** @type {{location: Location, handleResolver: string, plcDirectoryUrl?: string,
   *   loadOAuthClient: (options: object) => Promise<BrowserOAuthClient>}} */
  #dependencies;

  /**
   * Create the adapter (nothing is loaded until oAuthRestore()).
   * @param {{location?: Location, handleResolver?: string, plcDirectoryUrl?: string,
   *   loadOAuthClient?: (options: object) => Promise<BrowserOAuthClient>}} [options] -
   *   `handleResolver` / `plcDirectoryUrl` come from the app config; `location` and
   *   `loadOAuthClient` are injected for tests
   * @throws {TypeError} when the location, handle resolver or loader is unusable
   */
  constructor({
    location = globalThis.location,
    handleResolver = DEFAULT_HANDLE_RESOLVER,
    plcDirectoryUrl,
    loadOAuthClient = (options) => BrowserOAuthClient.load(options),
  } = {}) {
    assertAdapterDependencies({ location, handleResolver, loadOAuthClient });
    this.#clientId = buildClientId(location);
    this.#dependencies = {
      location,
      handleResolver,
      plcDirectoryUrl,
      loadOAuthClient,
    };
  }

  /**
   * The active OAuth session, whose fetchHandler signs requests (DPoP) and refreshes
   * tokens itself.
   * @returns {import('@atproto/oauth-client-browser').OAuthSession|null} - the session,
   *   or null while logged out
   */
  get oAuthSession() {
    return this.#session;
  }

  /**
   * At startup: create the OAuth client, then let it finish a redirect back from the
   * PDS or restore the last OAuth session.
   * @returns {Promise<OAuthRestoreResult>} - whether an OAuth session is active, the
   *   error of a login that failed on the sign-in page, and the route it started from
   * @throws {Error} when the OAuth client cannot start (e.g. offline in production)
   */
  async oAuthRestore() {
    const { loadOAuthClient, handleResolver, plcDirectoryUrl } =
      this.#dependencies;
    this.#oAuthClient = await loadOAuthClient({
      clientId: this.#clientId,
      handleResolver,
      ...(plcDirectoryUrl ? { plcDirectoryUrl } : {}),
    });
    let initResult;
    try {
      initResult = await this.#oAuthClient.init();
    } catch (error) {
      if (!(error instanceof OAuthCallbackError)) throw error;
      return { loggedIn: false, loginFailure: error, returnTo: null };
    }
    this.#session = initResult?.session ?? null;
    return {
      loggedIn: this.#session !== null,
      loginFailure: null,
      returnTo: initResult?.state ?? null,
    };
  }

  /**
   * Send the user to their PDS's sign-in page.
   * @param {string} handle - e.g. "alice.bsky.social" (spaces and a leading "@" are
   *   dropped)
   * @param {{returnTo?: string}} [options] - `returnTo` is given back by oAuthRestore
   *   after the redirect (e.g. "#/event/did:plc:abc/3kabc")
   * @returns {Promise<void>} - never resolves normally: the page navigates away
   * @throws {OAuthResolverError} when the handle cannot be found
   * @throws {Error} when oAuthRestore() was not called first, or locally on "localhost"
   */
  async startOAuthLogin(handle, { returnTo } = {}) {
    if (!this.#oAuthClient)
      throw new Error("Call oAuthRestore() before logging in");
    const { location } = this.#dependencies;
    assertOAuthReachable(location);
    await this.#oAuthClient.signIn(
      normalizeLoginIdentifier(handle),
      signInOptions(location, returnTo),
    );
  }

  /**
   * Log out: the PDS revokes the session's tokens, then it is forgotten here.
   * @returns {Promise<void>} - resolves once the session is forgotten
   */
  async logout() {
    await this.#session?.signOut();
    this.invalidateSession();
  }

  /**
   * Forget the current session without telling the PDS (e.g. after it expired or was
   * revoked).
   * @returns {void} - nothing
   */
  invalidateSession() {
    this.#session = null;
  }
}
