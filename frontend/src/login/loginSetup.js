/**
 * Builds the app's login methods and reports what happened to logins that left the page.
 *
 * "Log in with Bluesky" (OAuth) sends the user to their account server's sign-in page
 * and back, so its outcome is only known after the page reloads; reportRestoredLogins
 * turns that outcome into a toast and the route to return to. To add a login method,
 * create it in createLoginMethods (see README "Adding a login method").
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module login/loginSetup
 */
import { AuthProvider } from "../../auth/auth.js";
import { AppPasswordLogin } from "./appPasswordLogin.js";
import { LoginMethods } from "./loginMethods.js";
import { OAuthLogin } from "./oauthLogin.js";

/** Toasts after coming back from the Bluesky (OAuth) sign-in page. */
export const LOGIN_CANCELLED_MESSAGE = "Login cancelled.";
export const LOGIN_FAILED_MESSAGE = "Bluesky login failed. Please try again.";

/** Toast when a login session ended by itself and cannot be refreshed. */
export const SESSION_EXPIRED_MESSAGE =
  "Your Bluesky session expired. Please log in again.";

/** Routes start with this; anything else in returnTo is ignored. */
const ROUTE_HASH_PREFIX = "#/";

/**
 * Create the real OAuth AuthProvider from the app config (?mock mode uses the mock
 * one from stubs/mockOAuth.js instead).
 * @param {import('../config.js').AppConfig} appConfig - the validated frontend config
 * @returns {AuthProvider} - the OAuth client wrapper
 */
export const createDefaultAuthProvider = (appConfig) =>
  new AuthProvider({
    handleResolver: appConfig.atproto.resolverBases[0],
    plcDirectoryUrl: appConfig.atproto.plcBase,
  });

/**
 * Build the app's login methods, in login-dialog tab order (the first is the default):
 * Bluesky OAuth, then app password. Both are offered everywhere; in ?mock mode the
 * OAuth provider is the mock one (stubs/mockOAuth.js) and both use the fake PDS.
 * @param {{appConfig: import('../config.js').AppConfig,
 *   mockSetup: import('../mockMode.js').MockSetup,
 *   createAuthProvider: (appConfig: object) => (AuthProvider|null),
 *   onSessionExpired: () => void}} options - the config, the ?mock overrides, the OAuth
 *   factory (returning null turns OAuth off) and what to do when a session expires
 * @returns {LoginMethods} - the registry of login methods
 */
export function createLoginMethods({
  appConfig,
  mockSetup,
  createAuthProvider,
  onSessionExpired,
}) {
  const methods = [];
  const authProviderFactory =
    mockSetup.createAuthProvider ?? createAuthProvider;
  const authProvider = authProviderFactory(appConfig);
  if (authProvider)
    methods.push(new OAuthLogin({ authProvider, onSessionExpired }));
  methods.push(
    new AppPasswordLogin({
      ...appConfig.atproto,
      ...mockSetup.atproto,
      onSessionExpired,
    }),
  );
  return new LoginMethods(methods);
}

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
