/**
 * TEST INFRASTRUCTURE (permanent): a stand-in for the OAuth provider
 * (OAuthClientAdapter, src/login/oauthClientAdapter.js), so the "Log in with Bluesky"
 * tab works in `?mock` mode too, next to the app-password tab.
 *
 * Real OAuth sends the user to their account server's sign-in page and back. In mock
 * mode there is no such page, so startOAuthLogin remembers the request and reloads the
 * page, which stands for the trip there and back; on the way back, oAuthRestore logs
 * the account in on the fake PDS (stubs/mockPds.js) and reports where the login
 * started (returnTo), exactly like the real provider. It implements the OAuthProvider
 * members OAuthLogin (src/login/oauthLogin.js) uses. Any handle is approved.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module stubs/mockOAuth
 */
import { MOCK_PDS_ORIGIN } from "./mockPds.js";
import {
  MOCK_OAUTH_PENDING_KEY,
  MOCK_OAUTH_SESSION_KEY,
} from "../login/savedLoginHints.js";
import { getStorage, randomId, storageGet, storageSet } from "../util.js";
import { LEADING_AT_SIGN } from "./stubConstants.js";

// sessionStorage key of a login on its way to the (pretend) sign-in page, and the
// sessionStorage key of the logged-in mock OAuth session (survives reloads; like every
// session with tokens, never localStorage, even fake ones). Defined in
// login/savedLoginHints.js, which looks for them at startup.
export { MOCK_OAUTH_PENDING_KEY, MOCK_OAUTH_SESSION_KEY };

/** The XRPC call that opens a session on the fake PDS. */
const CREATE_SESSION_URL = `${MOCK_PDS_ORIGIN}/xrpc/com.atproto.server.createSession`;

/** Thrown when the fake PDS refuses the sign-in without saying why. */
const MOCK_SIGN_IN_FAILED_MESSAGE = "Mock sign-in failed";

/** Thrown when the handle field is empty, as a real handle lookup would fail. */
export const MOCK_HANDLE_REQUIRED_MESSAGE = "Enter your Bluesky handle";

/**
 * Read a JSON value saved in a storage.
 * @param {Storage|null} storage - where it is saved
 * @param {string} key - its key
 * @returns {object|null} - the value, or null when missing or unreadable
 */
function readJson(storage, key) {
  try {
    return JSON.parse(storageGet(storage, key) || "null");
  } catch {
    return null;
  }
}

/**
 * Open a session on the fake PDS for a handle.
 * @param {(url: string, init?: RequestInit) => Promise<Response>} pdsFetch - the fake PDS
 * @param {string} handle - the account to log in
 * @returns {Promise<{did: string, handle: string, accessJwt: string}>} - the session
 * @throws {Error} when the fake PDS refuses
 */
async function signIn(pdsFetch, handle) {
  const response = await pdsFetch(CREATE_SESSION_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      identifier: handle,
      // The fake PDS accepts any non-empty password, so each mock sign-in sends a
      // throwaway random one instead of a password written into the code.
      password: randomId(),
    }),
  });
  const session = await response.json();
  if (!response.ok)
    throw new Error(session.message ?? MOCK_SIGN_IN_FAILED_MESSAGE);
  return {
    did: session.did,
    handle: session.handle,
    accessJwt: session.accessJwt,
  };
}

/**
 * The OAuth-session stand-in OAuthLogin sends requests through.
 * @param {{did: string, accessJwt: string}} savedSession - the logged-in session
 * @param {(url: string, init?: RequestInit) => Promise<Response>} pdsFetch - the fake PDS
 * @returns {{did: string, fetchHandler(pathname: string, init?: RequestInit):
 *   Promise<Response>}} - like an OAuthSession: requests are sent to the account's PDS
 */
const sessionView = (savedSession, pdsFetch) => ({
  did: savedSession.did,
  fetchHandler: (pathname, init = {}) =>
    pdsFetch(`${MOCK_PDS_ORIGIN}${pathname}`, {
      ...init,
      headers: {
        ...init.headers,
        Authorization: `Bearer ${savedSession.accessJwt}`,
      },
    }),
});

/**
 * Finish a login on the way back from the (pretend) sign-in page: sign the pending
 * handle in on the fake PDS and save the session.
 * @param {{pdsFetch: Function, storage: Storage|null, pendingStorage: Storage|null}}
 *   dependencies - the fake PDS and where the session and the pending login are kept
 * @returns {Promise<{session: object|null, returnTo: string|null}>} - the new session
 *   (null when no login was pending) and where the login started
 */
async function finishPendingLogin({ pdsFetch, storage, pendingStorage }) {
  const pending = readJson(pendingStorage, MOCK_OAUTH_PENDING_KEY);
  storageSet(pendingStorage, MOCK_OAUTH_PENDING_KEY, null);
  if (!pending?.handle)
    return { session: null, returnTo: pending?.returnTo ?? null };
  const session = await signIn(pdsFetch, pending.handle);
  storageSet(storage, MOCK_OAUTH_SESSION_KEY, JSON.stringify(session));
  return { session, returnTo: pending.returnTo ?? null };
}

/**
 * Remember a login on its way to the (pretend) sign-in page.
 * @param {Storage|null} pendingStorage - where the pending login is kept
 * @param {unknown} handle - the handle typed (untrusted), with or without "@"
 * @param {string|null|undefined} returnTo - where to go back to after the login
 * @returns {void}
 * @throws {Error} when the handle is empty
 */
function savePendingLogin(pendingStorage, handle, returnTo) {
  const trimmedHandle = String(handle ?? "")
    .trim()
    .replace(LEADING_AT_SIGN, "");
  if (!trimmedHandle) throw new Error(MOCK_HANDLE_REQUIRED_MESSAGE);
  storageSet(
    pendingStorage,
    MOCK_OAUTH_PENDING_KEY,
    JSON.stringify({ handle: trimmedHandle, returnTo: returnTo ?? null }),
  );
}

/**
 * Create the mock OAuth provider.
 * @param {{pdsFetch: (url: string, init?: RequestInit) => Promise<Response>,
 *   storage?: Storage|null, pendingStorage?: Storage|null, reload?: () => void}}
 *   dependencies - the fake PDS, where the session and the in-flight login are kept
 *   (both sessionStorage), and how to "leave" the page (injected for tests)
 * @returns {object} - oAuthSession, oAuthRestore, startOAuthLogin, logout,
 *   invalidateSession: the OAuthProvider members OAuthLogin uses
 */
export function createMockOAuthProvider({
  pdsFetch,
  storage = getStorage("sessionStorage"),
  pendingStorage = getStorage("sessionStorage"),
  reload = () => globalThis.location.reload(),
}) {
  if (typeof pdsFetch !== "function")
    throw new TypeError("createMockOAuthProvider needs pdsFetch");
  let savedSession = readJson(storage, MOCK_OAUTH_SESSION_KEY);
  const forget = () => {
    savedSession = null;
    storageSet(storage, MOCK_OAUTH_SESSION_KEY, null);
  };
  return {
    get oAuthSession() {
      return savedSession ? sessionView(savedSession, pdsFetch) : null;
    },
    async oAuthRestore() {
      const { session, returnTo } = await finishPendingLogin({
        pdsFetch,
        storage,
        pendingStorage,
      });
      if (session) savedSession = session;
      return { loggedIn: Boolean(savedSession), loginFailure: null, returnTo };
    },
    async startOAuthLogin(handle, { returnTo } = {}) {
      savePendingLogin(pendingStorage, handle, returnTo);
      reload();
    },
    async logout() {
      forget();
    },
    invalidateSession: forget,
  };
}
