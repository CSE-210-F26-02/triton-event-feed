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
import { getStorage, storageGet, storageSet } from "../util.js";

// sessionStorage key of a login on its way to the (pretend) sign-in page, and the
// sessionStorage key of the logged-in mock OAuth session (survives reloads; like every
// session with tokens, never localStorage, even fake ones). Defined in
// login/savedLoginHints.js, which looks for them at startup.
export { MOCK_OAUTH_PENDING_KEY, MOCK_OAUTH_SESSION_KEY };

/** The fake PDS accepts any password; the mock sign-in uses this one. */
const MOCK_SIGN_IN_PASSWORD = "mock-oauth-sign-in";

/** The XRPC call that opens a session on the fake PDS. */
const CREATE_SESSION_URL = `${MOCK_PDS_ORIGIN}/xrpc/com.atproto.server.createSession`;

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
      password: MOCK_SIGN_IN_PASSWORD,
    }),
  });
  const session = await response.json();
  if (!response.ok) throw new Error(session.message ?? "Mock sign-in failed");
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
 * Create the mock OAuth provider.
 * @param {{pdsFetch: (url: string, init?: RequestInit) => Promise<Response>,
 *   storage?: Storage|null, pendingStorage?: Storage|null, reload?: () => void}}
 *   dependencies - the fake PDS, where the session and the in-flight login are kept
 *   (both sessionStorage), and how to "leave" the page (injected for tests)
 * @returns {object} - oAuthSession, oAuthRestore, startOAuthLogin, logout,
 *   invalidateSession: the OAuthProvider members OAuthLogin uses
 */
export function createMockAuthProvider({
  pdsFetch,
  storage = getStorage("sessionStorage"),
  pendingStorage = getStorage("sessionStorage"),
  reload = () => globalThis.location.reload(),
}) {
  if (typeof pdsFetch !== "function")
    throw new TypeError("createMockAuthProvider needs pdsFetch");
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
      const pending = readJson(pendingStorage, MOCK_OAUTH_PENDING_KEY);
      storageSet(pendingStorage, MOCK_OAUTH_PENDING_KEY, null);
      if (pending?.handle) {
        savedSession = await signIn(pdsFetch, pending.handle);
        storageSet(
          storage,
          MOCK_OAUTH_SESSION_KEY,
          JSON.stringify(savedSession),
        );
      }
      return {
        loggedIn: Boolean(savedSession),
        loginFailure: null,
        returnTo: pending?.returnTo ?? null,
      };
    },
    async startOAuthLogin(handle, { returnTo } = {}) {
      const trimmedHandle = String(handle ?? "")
        .trim()
        .replace(/^@/, "");
      if (!trimmedHandle) throw new Error(MOCK_HANDLE_REQUIRED_MESSAGE);
      storageSet(
        pendingStorage,
        MOCK_OAUTH_PENDING_KEY,
        JSON.stringify({ handle: trimmedHandle, returnTo: returnTo ?? null }),
      );
      reload();
    },
    async logout() {
      forget();
    },
    invalidateSession: forget,
  };
}
