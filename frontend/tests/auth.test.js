/**
 * AuthProvider (frontend/auth/auth.js): OAuth and app-password login, with the OAuth
 * client and the password-session library replaced by fakes (no network, no IndexedDB).
 */
import { describe, expect, it, vi } from "vitest";
import {
  OAuthCallbackError,
  OAuthResolverError,
  OAuthSession,
} from "@atproto/oauth-client-browser";
import {
  AuthProvider,
  OAUTH_CLIENT_METADATA_PATH,
  OAUTH_SCOPE,
  buildClientId,
  assertOAuthReachable,
  isLocal,
  isLoginCancelled,
} from "../auth/auth.js";
import { memoryStorage } from "./helpers.js";

const LOCAL_PAGE = new URL("http://127.0.0.1:5173/");
const PRODUCTION_PAGE = new URL("https://events.example.edu/");
const ACCOUNT_DID = "did:plc:alice";

/**
 * A stand-in for an OAuthSession (instanceof OAuthSession, like the real one).
 * @returns {OAuthSession & {signOut: import('vitest').Mock}}
 */
function fakeOAuthSession() {
  const session = Object.create(OAuthSession.prototype);
  Object.defineProperty(session, "did", { value: ACCOUNT_DID });
  session.signOut = vi.fn(async () => {});
  return session;
}

/**
 * Build an AuthProvider whose OAuth client and password library are fakes.
 * @param {{initResult?: object|null, initError?: Error, location?: URL,
 *   storage?: Storage}} [options]
 * @returns {{provider: AuthProvider, oAuthClient: object, passwordSessionApi: object,
 *   loadOAuthClient: import('vitest').Mock, storage: Storage}}
 */
function setup({
  initResult = null,
  initError,
  location = LOCAL_PAGE,
  storage = memoryStorage(),
} = {}) {
  const oAuthClient = {
    init: vi.fn(async () => {
      if (initError) throw initError;
      return initResult;
    }),
    signIn: vi.fn(async () => {}),
  };
  const passwordSessionApi = {
    login: vi.fn(async () => ({ logout: vi.fn(async () => {}) })),
    resume: vi.fn(async () => ({ logout: vi.fn(async () => {}) })),
  };
  const loadOAuthClient = vi.fn(async () => oAuthClient);
  const provider = new AuthProvider({
    location,
    storage,
    handleResolver: "https://resolver.test",
    plcDirectoryUrl: "https://plc.test",
    loadOAuthClient,
    passwordSessionApi,
    createClient: (session) => ({ session }),
  });
  // Silence the default hooks' console logging.
  provider.onSuccessfulLogin = vi.fn();
  provider.onFailedLogin = vi.fn();
  provider.onInvalidUserInfo = vi.fn();
  provider.onLogout = vi.fn();
  return {
    provider,
    oAuthClient,
    passwordSessionApi,
    loadOAuthClient,
    storage,
  };
}

describe("auth client id and scope", () => {
  it("asks only for login, this app's three record types, and notification proofs", () => {
    expect(OAUTH_SCOPE.split(" ").sort()).toEqual([
      "atproto",
      "repo:app.communitymap.event",
      "repo:app.communitymap.listener",
      "repo:app.communitymap.subscription",
      "rpc:app.communitymap.getNotifications?aud=*",
    ]);
  });

  it("uses a loopback client id locally, redirecting to 127.0.0.1", () => {
    const clientId = new URL(
      buildClientId(new URL("http://localhost:8100/app/")),
    );
    expect(clientId.origin).toBe("http://localhost");
    expect(clientId.searchParams.get("scope")).toBe(OAUTH_SCOPE);
    expect(clientId.searchParams.get("redirect_uri")).toBe(
      "http://127.0.0.1:8100/app/",
    );
  });

  it("points at the published metadata document in production", () => {
    expect(buildClientId(PRODUCTION_PAGE)).toBe(
      `https://events.example.edu${OAUTH_CLIENT_METADATA_PATH}`,
    );
  });

  it("recognises local development hosts", () => {
    expect(isLocal(LOCAL_PAGE)).toBe(true);
    expect(isLocal(new URL("http://localhost:5173/"))).toBe(true);
    expect(isLocal(PRODUCTION_PAGE)).toBe(false);
  });
});

describe("AuthProvider.init", () => {
  it("finishes an OAuth redirect and remembers where to return to", async () => {
    const session = fakeOAuthSession();
    const { provider, loadOAuthClient } = setup({
      initResult: { session, state: "#/event/did:plc:host/3kabc" },
    });
    await expect(provider.init()).resolves.toBe(true);
    expect(loadOAuthClient).toHaveBeenCalledWith(
      expect.objectContaining({
        handleResolver: "https://resolver.test",
        plcDirectoryUrl: "https://plc.test",
      }),
    );
    expect(provider.isSessionValid()).toBe(true);
    expect(provider.oAuthSession).toBe(session);
    expect(provider.returnTo).toBe("#/event/did:plc:host/3kabc");
    expect(provider.onSuccessfulLogin).toHaveBeenCalledTimes(1);
  });

  it("oAuthRestore returns the redirect's outcome as one result", async () => {
    const session = fakeOAuthSession();
    const { provider } = setup({
      initResult: { session, state: "#/event/did:plc:host/3kabc" },
    });
    await expect(provider.oAuthRestore()).resolves.toEqual({
      loggedIn: true,
      loginFailure: null,
      returnTo: "#/event/did:plc:host/3kabc",
    });
  });

  it("oAuthRestore reports a denied consent as the login failure", async () => {
    const denied = new OAuthCallbackError(
      new URLSearchParams({ error: "access_denied" }),
      "The user denied access",
    );
    const { provider } = setup({ initError: denied });
    const result = await provider.oAuthRestore();
    expect(result.loggedIn).toBe(false);
    expect(result.loginFailure).toBe(denied);
  });

  it("reports a denied consent as a cancelled login", async () => {
    const denied = new OAuthCallbackError(
      new URLSearchParams({ error: "access_denied" }),
      "The user denied access",
    );
    const { provider } = setup({ initError: denied });
    await expect(provider.init()).resolves.toBe(false);
    expect(provider.lastLoginFailure).toBe(denied);
    expect(isLoginCancelled(provider.lastLoginFailure)).toBe(true);
    expect(provider.onFailedLogin).toHaveBeenCalledWith(denied);
    expect(provider.isSessionValid()).toBe(false);
  });

  it("does not call other callback errors a cancellation", () => {
    const serverError = new OAuthCallbackError(
      new URLSearchParams({ error: "server_error" }),
    );
    expect(isLoginCancelled(serverError)).toBe(false);
    expect(isLoginCancelled(new Error("boom"))).toBe(false);
  });

  it("rethrows errors that are not about the login redirect", async () => {
    const { provider } = setup({ initError: new TypeError("offline") });
    await expect(provider.init()).rejects.toThrow("offline");
  });

  it("falls back to a saved app-password session", async () => {
    const storage = memoryStorage();
    storage.setItem("session", JSON.stringify({ did: ACCOUNT_DID }));
    const { provider, passwordSessionApi } = setup({ storage });
    await expect(provider.init()).resolves.toBe(true);
    expect(passwordSessionApi.resume).toHaveBeenCalledWith(
      { did: ACCOUNT_DID },
      expect.objectContaining({ onUpdated: expect.any(Function) }),
    );
    expect(provider.isSessionValid()).toBe(true);
    expect(provider.oAuthSession).toBeNull();
  });

  it("clears a saved app-password session that can no longer be resumed", async () => {
    const storage = memoryStorage();
    storage.setItem("session", JSON.stringify({ did: ACCOUNT_DID }));
    const { provider, passwordSessionApi } = setup({ storage });
    passwordSessionApi.resume.mockRejectedValueOnce(new Error("expired"));
    await expect(provider.init()).resolves.toBe(false);
    expect(storage.getItem("session")).toBeNull();
    expect(provider.isSessionValid()).toBe(false);
  });
});

describe("AuthProvider login and logout", () => {
  it("sends the user to the PDS sign-in page with the trimmed handle", async () => {
    const { provider, oAuthClient } = setup();
    await provider.init();
    await provider.startOAuthLogin(" @alice.test ", {
      returnTo: "#/subscriptions",
    });
    expect(oAuthClient.signIn).toHaveBeenCalledWith("alice.test", {
      state: "#/subscriptions",
      prompt: "login",
      ui_locales: "en",
    });
  });

  it("lets the PDS decide whether to prompt in production", async () => {
    const { provider, oAuthClient } = setup({ location: PRODUCTION_PAGE });
    await provider.init();
    await provider.startOAuthLogin("alice.test");
    expect(oAuthClient.signIn.mock.calls[0][1]).not.toHaveProperty("prompt");
  });

  it("explains that local OAuth needs 127.0.0.1, not localhost", async () => {
    const { provider, oAuthClient } = setup({
      location: new URL("http://localhost:8100/#/subscriptions"),
    });
    await provider.init();
    await expect(provider.startOAuthLogin("alice.test")).rejects.toThrow(
      "http://127.0.0.1:8100",
    );
    expect(oAuthClient.signIn).not.toHaveBeenCalled();
    expect(() => assertOAuthReachable(LOCAL_PAGE)).not.toThrow();
    expect(() => assertOAuthReachable(PRODUCTION_PAGE)).not.toThrow();
  });

  it("refuses to start a login before init()", async () => {
    const { provider } = setup();
    await expect(provider.startOAuthLogin("alice.test")).rejects.toThrow(
      /init\(\)/,
    );
  });

  it("loginOAuth reports an unknown handle through onInvalidUserInfo", async () => {
    const { provider, oAuthClient } = setup();
    await provider.init();
    const unknownHandle = new OAuthResolverError("Unable to resolve handle");
    oAuthClient.signIn.mockRejectedValueOnce(unknownHandle);
    await provider.loginOAuth("nobody.test");
    expect(provider.onInvalidUserInfo).toHaveBeenCalledWith(unknownHandle);
    expect(provider.lastLoginFailure).toBe(unknownHandle);
  });

  it("login() uses the password when given one, and is a no-op once logged in", async () => {
    const { provider, passwordSessionApi, oAuthClient } = setup();
    await provider.init();
    await provider.login("alice.test", "app-pass-word");
    expect(passwordSessionApi.login).toHaveBeenCalledWith(
      expect.objectContaining({
        identifier: "alice.test",
        password: "app-pass-word",
      }),
    );
    await provider.login("alice.test");
    expect(oAuthClient.signIn).not.toHaveBeenCalled();
  });

  it("logging out of an OAuth session revokes it", async () => {
    const session = fakeOAuthSession();
    const { provider } = setup({ initResult: { session } });
    await provider.init();
    await provider.logout();
    expect(session.signOut).toHaveBeenCalledTimes(1);
    expect(provider.isSessionValid()).toBe(false);
    expect(provider.onLogout).toHaveBeenCalledTimes(1);
  });
});

describe("AuthProvider keeps app-password tokens out of localStorage", () => {
  it("deletes a session an earlier version saved in localStorage", () => {
    const local = memoryStorage();
    local.setItem("session", '{"accessJwt":"old","refreshJwt":"old"}');
    local.setItem("cm:demo-did", "did:plc:demo");
    vi.stubGlobal("localStorage", local);
    try {
      setup();
      expect(local.getItem("session")).toBeNull();
      expect(local.getItem("cm:demo-did")).toBe("did:plc:demo");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("saves a new password session in sessionStorage by default, never localStorage", async () => {
    const session = memoryStorage();
    const local = memoryStorage();
    vi.stubGlobal("sessionStorage", session);
    vi.stubGlobal("localStorage", local);
    try {
      const passwordSessionApi = {
        // The library reports each new token pair through onUpdated.
        login: vi.fn(async ({ onUpdated }) => {
          onUpdated({ accessJwt: "new-access", refreshJwt: "new-refresh" });
          return { logout: vi.fn(async () => {}) };
        }),
      };
      const provider = new AuthProvider({
        location: LOCAL_PAGE,
        passwordSessionApi,
        createClient: (passwordSession) => ({ passwordSession }),
      });
      provider.onSuccessfulLogin = vi.fn();
      await provider.loginPassword("student.test", "app-password");
      expect(session.getItem("session")).toContain("new-refresh");
      expect(local.length).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
