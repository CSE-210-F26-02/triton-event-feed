/**
 * src/login/loginMethodsFactory.js: building the app's login methods from the config,
 * the ?mock overrides and the OAuth provider factory. No network is used.
 */
import { describe, expect, it, vi } from "vitest";
import { AppPasswordLogin } from "../src/login/appPasswordLogin.js";
import {
  createDefaultOAuthProvider,
  createLoginMethods,
} from "../src/login/loginMethodsFactory.js";
import { OAuthClientAdapter } from "../src/login/oauthClientAdapter.js";
import { OAuthLogin } from "../src/login/oauthLogin.js";
import { REAL_SERVICES } from "../src/mockMode.js";

/** The AT Protocol part of the app config (see TEST_ENV). */
const APP_CONFIG = Object.freeze({
  atproto: {
    plcBase: "https://plc.directory",
    resolverBases: ["https://public.api.bsky.app", "https://bsky.social"],
  },
});

/**
 * A stand-in OAuth provider (see OAuthProvider in oauthLogin.js).
 * @returns {object} - a logged-out provider
 */
const fakeOAuthProvider = () => ({
  oAuthSession: null,
  oAuthRestore: vi.fn(async () => ({
    loggedIn: false,
    loginFailure: null,
    returnTo: null,
  })),
  startOAuthLogin: vi.fn(),
  logout: vi.fn(),
  invalidateSession: vi.fn(),
});

describe("createLoginMethods", () => {
  it("offers Bluesky OAuth first, then app password", () => {
    const createOAuthProvider = vi.fn(fakeOAuthProvider);
    const loginMethods = createLoginMethods({
      appConfig: APP_CONFIG,
      mockSetup: REAL_SERVICES,
      createOAuthProvider,
    });
    const [oAuth, appPassword] = loginMethods.all;
    expect(oAuth).toBeInstanceOf(OAuthLogin);
    expect(appPassword).toBeInstanceOf(AppPasswordLogin);
    expect(createOAuthProvider).toHaveBeenCalledWith(APP_CONFIG);
  });

  it("drops OAuth when the provider factory returns null", () => {
    const loginMethods = createLoginMethods({
      appConfig: APP_CONFIG,
      mockSetup: REAL_SERVICES,
      createOAuthProvider: () => null,
    });
    expect(loginMethods.all.map((method) => method.id)).toEqual([
      "app-password",
    ]);
  });

  it("prefers the ?mock provider and sends app-password requests to the fake PDS", async () => {
    const pdsFetch = vi.fn(async () => new Response("{}", { status: 404 }));
    const mockProvider = fakeOAuthProvider();
    const loginMethods = createLoginMethods({
      appConfig: APP_CONFIG,
      mockSetup: {
        ...REAL_SERVICES,
        atproto: { fetchImpl: pdsFetch },
        createOAuthProvider: () => mockProvider,
      },
      createOAuthProvider: () => {
        throw new Error("the ?mock provider must win");
      },
    });
    await loginMethods.byId("oauth").restore();
    expect(mockProvider.oAuthRestore).toHaveBeenCalledTimes(1);
    await expect(
      loginMethods
        .byId("app-password")
        .login({ handle: "demo.test", password: "pw" }),
    ).rejects.toBeTruthy();
    expect(pdsFetch).toHaveBeenCalled();
  });

  it("refuses to build without the AT Protocol config or the mock setup", () => {
    expect(() => createLoginMethods()).toThrow(TypeError);
    expect(() =>
      createLoginMethods({ appConfig: {}, mockSetup: REAL_SERVICES }),
    ).toThrow("appConfig.atproto");
    expect(() => createLoginMethods({ appConfig: APP_CONFIG })).toThrow(
      "mockSetup",
    );
  });
});

describe("createDefaultOAuthProvider", () => {
  it("builds the real OAuth client adapter from the config", () => {
    expect(createDefaultOAuthProvider(APP_CONFIG)).toBeInstanceOf(
      OAuthClientAdapter,
    );
  });
});
