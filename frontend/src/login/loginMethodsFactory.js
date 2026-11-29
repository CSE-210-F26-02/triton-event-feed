/**
 * Builds the app's login methods. To add a login method, create it in
 * createLoginMethods (see README "Adding a login method").
 *
 * This module brings the Bluesky login libraries (the OAuth client, JOSE, the XRPC
 * client: about 45 KB compressed), which the first screen does not need. The app
 * therefore loads it with import() while the page is already showing events (see
 * DeferredLoginMethods in deferredLoginMethods.js and runStartup in app.js).
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module login/loginMethodsFactory
 */
import { AuthProvider } from "../../auth/auth.js";
import { AppPasswordLogin } from "./appPasswordLogin.js";
import { LoginMethods } from "./loginMethods.js";
import { OAuthLogin } from "./oauthLogin.js";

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
 *   createAuthProvider?: ((appConfig: object) => (AuthProvider|null))|null,
 *   onSessionExpired: () => void}} options - the config, the ?mock overrides, the OAuth
 *   factory (returning null turns OAuth off; left out, the real one is used) and what
 *   to do when a session expires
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
    mockSetup.createAuthProvider ??
    createAuthProvider ??
    createDefaultAuthProvider;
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
