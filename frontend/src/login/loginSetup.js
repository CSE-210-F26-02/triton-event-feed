/**
 * What the app does around logins that left the page, without the login libraries.
 *
 * "Log in with Bluesky" (OAuth) sends the user to their account server's sign-in page
 * and back, so its outcome is only known after the page reloads; reportRestoredLogins
 * turns that outcome into a toast and the route to return to. The login methods
 * themselves are built in loginMethodsFactory.js, which the app loads on demand; this
 * module stays small because app.js imports it for the first screen.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module login/loginSetup
 */

/** Toasts after coming back from the Bluesky (OAuth) sign-in page. */
export const LOGIN_CANCELLED_MESSAGE = "Login cancelled.";
export const LOGIN_FAILED_MESSAGE = "Bluesky login failed. Please try again.";

/** Toast when a login session ended by itself and cannot be refreshed. */
export const SESSION_EXPIRED_MESSAGE =
  "Your Bluesky session expired. Please log in again.";

/** Routes start with this; anything else in returnTo is ignored. */
const ROUTE_HASH_PREFIX = "#/";

/**
 * The parameters an OAuth sign-in page sends back in the URL fragment: always `state`,
 * plus `code` on success or `error` on failure. The same rule the OAuth client uses to
 * recognize its callback (@atproto/oauth-client-browser, readCallbackParams, with its
 * default "fragment" response mode).
 */
const OAUTH_STATE_PARAM = "state";
const OAUTH_RESULT_PARAMS = Object.freeze(["code", "error"]);

/**
 * Tell the user what happened to logins that left the page (e.g. denied consent on the
 * Bluesky sign-in page), and log methods that could not start (e.g. offline).
 * @param {import('./loginMethods.js').RestoreSummary} summary - from restoreAll()
 * @param {(message: string, options?: object) => void} toast - shows a message
 * @returns {string|null} - the route to go back to (the login's returnTo), if any
 */
export function reportRestoredLogins(summary, toast) {
  if (summary.cancelled) toast(LOGIN_CANCELLED_MESSAGE);
  else if (summary.loginFailures.length)
    toast(LOGIN_FAILED_MESSAGE, { kind: "error" });
  for (const { methodId, error } of summary.unavailable)
    console.warn(`Login method "${methodId}" is unavailable:`, error);
  return summary.returnTo;
}

/**
 * Go back to the route a login started from (e.g. the event being subscribed to).
 * @param {string|null} returnTo - the hash to restore, e.g. "#/event/did:plc:abc/3kabc"
 * @param {{location?: Location, history?: History}} [browser] - injected for tests
 * @returns {void}
 */
export function returnToRoute(
  returnTo,
  { location = globalThis.location, history = globalThis.history } = {},
) {
  if (typeof returnTo !== "string" || !returnTo.startsWith(ROUTE_HASH_PREFIX))
    return;
  history.replaceState(
    null,
    "",
    `${location.pathname}${location.search}${returnTo}`,
  );
}

/**
 * Check whether this page load is the return from the Bluesky (OAuth) sign-in page.
 * Until the login code has read and removed them, the URL fragment then holds the
 * sign-in result instead of a route, so the router must wait for the login restore.
 * @param {{hash?: string}} [location] - the page location (injected for tests)
 * @returns {boolean} - true when the fragment holds an OAuth sign-in result
 */
export function isOAuthCallbackUrl(location = globalThis.location) {
  const fragment = typeof location?.hash === "string" ? location.hash : "";
  const params = new URLSearchParams(fragment.replace(/^#/, ""));
  return (
    params.has(OAUTH_STATE_PARAM) &&
    OAUTH_RESULT_PARAMS.some((name) => params.has(name))
  );
}
