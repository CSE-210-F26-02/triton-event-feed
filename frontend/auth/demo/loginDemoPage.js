/**
 * The login demo page (auth/demo/login.html): both logins, "Log in with Bluesky"
 * (OAuth) and app password, on one bare page, driven through the same LoginMethods the
 * app uses (src/login/), so the demo exercises the real login code and never a copy.
 *
 * The page shows one of four headers after each step (logged in, logged out, login
 * failed, invalid handle or password) and logs the session state to the console.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module auth/demo/loginDemoPage
 */
import { OAuthResolverError } from "@atproto/oauth-client-browser";
import { APP_PASSWORD_CREDENTIALS_REQUIRED_MESSAGE } from "../../src/login/appPasswordLogin.js";

/** Ids of the page's outcome headers (only one is shown at a time). */
export const DEMO_HEADER_IDS = Object.freeze({
  success: "success-header",
  logout: "logout-header",
  failure: "fail-header",
  invalidUser: "invalid-user-header",
});

/** Ids of the page's inputs and buttons. */
export const DEMO_CONTROL_IDS = Object.freeze({
  handleInput: "user-handle",
  passwordInput: "app-pw",
  oAuthButton: "bsky-oauth-login",
  passwordButton: "password-login",
  logoutButton: "logout",
});

/** Ids of the login methods the demo offers (see each LoginMethod's `id`). */
export const DEMO_METHOD_IDS = Object.freeze({
  oAuth: "oauth",
  appPassword: "app-password",
});

/** CSS display value of a shown header, and of a hidden one. */
const SHOWN_DISPLAY = "inherit";
const HIDDEN_DISPLAY = "none";

/** HTTP status a PDS answers a wrong handle or app password with. */
const UNAUTHORIZED_STATUS = 401;

/**
 * Show one outcome header and hide the others.
 * @param {Document} pageDocument - the demo page
 * @param {string} visibleHeaderId - one of DEMO_HEADER_IDS
 * @returns {void} - nothing
 */
export function showOnlyHeader(pageDocument, visibleHeaderId) {
  for (const headerId of Object.values(DEMO_HEADER_IDS)) {
    const header = pageDocument.getElementById(headerId);
    if (header)
      header.style.display =
        headerId === visibleHeaderId ? SHOWN_DISPLAY : HIDDEN_DISPLAY;
  }
}

/**
 * Check whether a login failed because of what the user typed: an unknown handle, a
 * wrong app password, or an empty field.
 * @param {unknown} error - what LoginMethod.login threw
 * @returns {boolean} - true when the handle or password is invalid
 */
export function isInvalidUserInfoError(error) {
  return (
    error instanceof OAuthResolverError ||
    error?.status === UNAUTHORIZED_STATUS ||
    error?.message === APP_PASSWORD_CREDENTIALS_REQUIRED_MESSAGE
  );
}

/**
 * Log whether someone is logged in, and as whom.
 * @param {import('../../src/login/loginMethods.js').LoginMethods} loginMethods - the
 *   demo's login methods
 * @returns {void} - nothing
 */
export function logSessionState(loginMethods) {
  const activeMethod = loginMethods.active;
  console.log(`Session valid: ${Boolean(activeMethod)}`);
  if (activeMethod) console.log(`Session: ${activeMethod.did}`);
}

/**
 * Show what the startup restore found: a login that failed (or was cancelled) on the
 * sign-in page, or a restored session.
 * @param {Document} pageDocument - the demo page
 * @param {import('../../src/login/loginMethods.js').RestoreSummary} summary - from
 *   LoginMethods.restoreAll()
 * @param {import('../../src/login/loginMethods.js').LoginMethods} loginMethods - the
 *   demo's login methods
 * @returns {void} - nothing
 */
export function reportRestoreSummary(pageDocument, summary, loginMethods) {
  if (summary.cancelled || summary.loginFailures.length > 0)
    showOnlyHeader(pageDocument, DEMO_HEADER_IDS.failure);
  else if (loginMethods.active)
    showOnlyHeader(pageDocument, DEMO_HEADER_IDS.success);
  for (const { methodId, error } of summary.unavailable)
    console.warn(`Login method "${methodId}" is unavailable:`, error);
}

/**
 * Log in with one method and show the outcome. Does nothing while someone is already
 * logged in. A successful OAuth login leaves the page (to the sign-in page).
 * @param {{pageDocument: Document,
 *   loginMethods: import('../../src/login/loginMethods.js').LoginMethods,
 *   methodId: string, credentials: import('../../src/login/loginMethod.js').Credentials}}
 *   request - the page, the login methods, which method to use, and what was typed
 * @returns {Promise<void>} - resolves once the outcome is shown
 */
export async function logInAndReport({
  pageDocument,
  loginMethods,
  methodId,
  credentials,
}) {
  if (loginMethods.active) return;
  const loginMethod = loginMethods.byId(methodId);
  if (!loginMethod) throw new Error(`Unknown login method "${methodId}"`);
  try {
    await loginMethod.login(credentials);
    if (loginMethod.loggedIn)
      showOnlyHeader(pageDocument, DEMO_HEADER_IDS.success);
  } catch (error) {
    console.error(error);
    showOnlyHeader(
      pageDocument,
      isInvalidUserInfoError(error)
        ? DEMO_HEADER_IDS.invalidUser
        : DEMO_HEADER_IDS.failure,
    );
  }
}

/**
 * Log out of the active method and show the logged-out header.
 * @param {Document} pageDocument - the demo page
 * @param {import('../../src/login/loginMethods.js').LoginMethods} loginMethods - the
 *   demo's login methods
 * @returns {Promise<void>} - resolves once logged out
 */
export async function logOutAndReport(pageDocument, loginMethods) {
  await loginMethods.logout();
  showOnlyHeader(pageDocument, DEMO_HEADER_IDS.logout);
}

/**
 * What the user typed into the demo's inputs.
 * @param {Document} pageDocument - the demo page
 * @returns {{handle: string, password: string}} - the handle and the app password
 */
export function readTypedCredentials(pageDocument) {
  const valueOf = (inputId) =>
    pageDocument.getElementById(inputId)?.value ?? "";
  return {
    handle: valueOf(DEMO_CONTROL_IDS.handleInput),
    password: valueOf(DEMO_CONTROL_IDS.passwordInput),
  };
}

/**
 * Connect the demo's buttons to the login methods.
 * @param {Document} pageDocument - the demo page
 * @param {import('../../src/login/loginMethods.js').LoginMethods} loginMethods - the
 *   demo's login methods
 * @returns {void} - nothing
 */
export function connectDemoButtons(pageDocument, loginMethods) {
  const onClick = (buttonId, action) => {
    pageDocument.getElementById(buttonId).onclick = async () => {
      await action();
      logSessionState(loginMethods);
    };
  };
  const logInWith = (methodId, credentials) =>
    logInAndReport({ pageDocument, loginMethods, methodId, credentials });
  onClick(DEMO_CONTROL_IDS.oAuthButton, () =>
    logInWith(DEMO_METHOD_IDS.oAuth, {
      handle: readTypedCredentials(pageDocument).handle,
    }),
  );
  onClick(DEMO_CONTROL_IDS.passwordButton, () =>
    logInWith(DEMO_METHOD_IDS.appPassword, readTypedCredentials(pageDocument)),
  );
  onClick(DEMO_CONTROL_IDS.logoutButton, () =>
    logOutAndReport(pageDocument, loginMethods),
  );
}

/**
 * Start the demo: restore a saved session (or finish an OAuth redirect), show what was
 * found, then connect the buttons.
 * @param {{pageDocument: Document,
 *   loginMethods: import('../../src/login/loginMethods.js').LoginMethods}} page - the
 *   demo page and its login methods
 * @returns {Promise<void>} - resolves once the page is ready
 * @throws {TypeError} when the page or the login methods are missing
 */
export async function runLoginDemo({ pageDocument, loginMethods } = {}) {
  if (!pageDocument?.getElementById)
    throw new TypeError("runLoginDemo needs the page document");
  if (typeof loginMethods?.restoreAll !== "function")
    throw new TypeError("runLoginDemo needs the LoginMethods");
  const summary = await loginMethods.restoreAll();
  reportRestoreSummary(pageDocument, summary, loginMethods);
  logSessionState(loginMethods);
  connectDemoButtons(pageDocument, loginMethods);
}
