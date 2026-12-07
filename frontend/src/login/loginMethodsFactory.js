/**
 * Builds the app's login methods. To add a login method, create it in
 * createLoginMethods (see CONTRIBUTING.md, "Frontend architecture").
 *
 * This module brings the Bluesky login libraries (the OAuth client, JOSE, the XRPC
 * client: about 45 KB compressed), which the first screen does not need. The app
 * therefore loads it with import() while the page is already showing events (see
 * DeferredLoginMethods in deferredLoginMethods.js and runStartup in app.js).
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module login/loginMethodsFactory
 */
import { AppPasswordLogin } from "./appPasswordLogin.js";
import { LoginMethods } from "./loginMethods.js";
import { OAuthClientAdapter } from "./oauthClientAdapter.js";
import { OAuthLogin } from "./oauthLogin.js";

/**
 * Create the real OAuth provider from the app config (?mock mode uses the mock one
 * from stubs/mockOAuth.js instead). The first configured handle resolver is the one
 * the OAuth client asks.
 * @param {import('../config.js').AppConfig} appConfig - the validated frontend config
 * @returns {OAuthClientAdapter} - the OAuth client wrapper
 */
export const createDefaultOAuthProvider = (appConfig) =>
  new OAuthClientAdapter({
    handleResolver: appConfig.atproto.resolverBases[0],
    plcDirectoryUrl: appConfig.atproto.plcBase,
  });

/**
 * Build the app's login methods, in login-dialog tab order (the first is the default):
 * Bluesky OAuth, then app password. Both are offered everywhere; in ?mock mode the
 * OAuth provider is the mock one (stubs/mockOAuth.js) and both use the fake PDS
 * (mockSetup.atproto.fetchImpl reaches AppPasswordLogin).
 * @param {{appConfig: import('../config.js').AppConfig,
 *   mockSetup: import('../mockMode.js').MockSetup,
 *   createOAuthProvider?: ((appConfig: object) =>
 *     (import('./oauthLogin.js').OAuthProvider|null))|null,
 *   onSessionExpired: () => void}} options - the config, the ?mock overrides, the OAuth
 *   factory (returning null turns OAuth off; left out, the real one is used) and what
 *   to do when a session expires
 * @returns {LoginMethods} - the registry of login methods
 * @throws {TypeError} when the config has no AT Protocol services or mockSetup is missing
 */
export function createLoginMethods({
  appConfig,
  mockSetup,
  createOAuthProvider,
  onSessionExpired,
} = {}) {
  if (!appConfig?.atproto)
    throw new TypeError("createLoginMethods needs appConfig.atproto");
  if (!mockSetup)
    throw new TypeError("createLoginMethods needs mockSetup (see mockMode.js)");
  const methods = [];
  const oauthProviderFactory =
    mockSetup.createOAuthProvider ??
    createOAuthProvider ??
    createDefaultOAuthProvider;
  const authProvider = oauthProviderFactory(appConfig);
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
