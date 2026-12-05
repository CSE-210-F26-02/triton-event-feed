/**
 * Whether this browser might have a saved login, decided without the login code.
 *
 * The login code (the Bluesky OAuth client and friends, about 80 KB) is only needed to
 * bring back a saved login or to log in. Most visitors are logged out, so at startup
 * the app first looks for the traces a saved login leaves in browser storage; with
 * none, it skips the login code until someone clicks "Log in" (see runStartup in
 * app.js). A trace that turns out to be stale only costs the download it saved.
 *
 * Each login method keeps its session under one of the keys below. The app's own keys
 * are defined here and imported by the methods that write them, so they cannot drift
 * apart. OAUTH_CLIENT_SESSION_KEY belongs to @atproto/oauth-client-browser (it is not
 * exported by the library); tests/savedLoginHints.test.js reads the installed library
 * and fails if a new version stops using it.
 * @module login/savedLoginHints
 */
import { BROWSER_STORAGE_KEY_PREFIX } from "../browserStorageKeyPrefix.js";
import { getStorage } from "../util.js";
import { isOAuthCallbackUrl } from "./loginSetup.js";

/**
 * localStorage key where @atproto/oauth-client-browser remembers which account (DID)
 * is logged in; set on login, removed on logout or when the session cannot be renewed.
 * It holds only the account's public id: the library keeps the tokens in IndexedDB,
 * bound (DPoP) to a key the page can use but never read.
 */
export const OAUTH_CLIENT_SESSION_KEY = "@@atproto/oauth-client-browser(sub)";

/** sessionStorage key of the app-password session (login/appPasswordLogin.js): "cm:atproto-session". */
export const APP_PASSWORD_SESSION_KEY = `${BROWSER_STORAGE_KEY_PREFIX}atproto-session`;

/**
 * sessionStorage key of a ?mock OAuth login on its way to the pretend sign-in page:
 * "cm:mock-oauth-pending".
 */
export const MOCK_OAUTH_PENDING_KEY = `${BROWSER_STORAGE_KEY_PREFIX}mock-oauth-pending`;

/**
 * sessionStorage key of the logged-in ?mock OAuth session (stubs/mockOAuth.js):
 * "cm:mock-oauth-session".
 */
export const MOCK_OAUTH_SESSION_KEY = `${BROWSER_STORAGE_KEY_PREFIX}mock-oauth-session`;

/** Where each login method leaves a trace of a saved (or half-finished) login. */
export const SAVED_LOGIN_TRACES = Object.freeze([
  { storageName: "localStorage", key: OAUTH_CLIENT_SESSION_KEY },
  { storageName: "sessionStorage", key: APP_PASSWORD_SESSION_KEY },
  { storageName: "sessionStorage", key: MOCK_OAUTH_SESSION_KEY },
  { storageName: "sessionStorage", key: MOCK_OAUTH_PENDING_KEY },
]);

/**
 * localStorage keys where earlier versions kept login tokens: the app-password session
 * of the old auth/auth.js ("session") and the ?mock OAuth session. Both are gone from
 * localStorage now (sessions live in sessionStorage).
 */
export const LEGACY_LOCAL_STORAGE_TOKEN_KEYS = Object.freeze([
  "session",
  MOCK_OAUTH_SESSION_KEY,
]);

/**
 * Delete login tokens an earlier version left in localStorage (where any script on the
 * page could read them, for good). The user simply logs in again.
 * @param {Storage|null} [storage] - the page's localStorage (injected for tests)
 * @returns {void}
 */
export function forgetLegacyLoginTokens(storage = getStorage("localStorage")) {
  for (const key of LEGACY_LOCAL_STORAGE_TOKEN_KEYS) {
    try {
      storage?.removeItem(key);
    } catch {
      /* storage blocked (some private modes): nothing can be stored there either */
    }
  }
}

/**
 * Check whether one storage holds a key. Storage that cannot be read (blocked in some
 * private modes) cannot hold a session either.
 * @param {Storage|null} storage - the storage to look in
 * @param {string} key - the key to look for
 * @returns {boolean} - true when the key holds a value
 */
function storageHasKey(storage, key) {
  try {
    return storage?.getItem(key) != null;
  } catch {
    return false;
  }
}

/**
 * Decide whether the login code must load at startup: when coming back from the
 * Bluesky sign-in page, or when any login method left a trace of a saved session.
 * @param {{location?: {hash?: string},
 *   getStorageByName?: (name: string) => (Storage|null)}} [browser] - injected for tests
 * @returns {boolean} - true when a login might need restoring
 */
export function mightHaveSavedLogin({
  location = globalThis.location,
  getStorageByName = getStorage,
} = {}) {
  if (isOAuthCallbackUrl(location)) return true;
  return SAVED_LOGIN_TRACES.some(({ storageName, key }) =>
    storageHasKey(getStorageByName(storageName), key),
  );
}
