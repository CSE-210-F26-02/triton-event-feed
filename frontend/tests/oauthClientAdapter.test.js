/**
 * OAuthClientAdapter (src/login/oauthClientAdapter.js): "Log in with Bluesky" on
 * @atproto/oauth-client-browser, with the OAuth client replaced by a fake (no network,
 * no IndexedDB).
 */
import { describe, expect, it, vi } from "vitest";
import {
  OAuthCallbackError,
  OAuthResolverError,
} from "@atproto/oauth-client-browser";
import {
  OAUTH_CLIENT_METADATA_PATH,
  OAUTH_SCOPE,
  OAuthClientAdapter,
  assertOAuthReachable,
  buildClientId,
  isLocal,
  isLoginCancelled,
} from "../src/login/oauthClientAdapter.js";

const LOCAL_PAGE = new URL("http://127.0.0.1:5173/");
const PRODUCTION_PAGE = new URL("https://events.example.edu/");
const ACCOUNT_DID = "did:plc:alice";

/**
 * A stand-in for an OAuthSession.
 * @returns {{did: string, signOut: import('vitest').Mock}} - the fake session
 */
function fakeOAuthSession() {
  return { did: ACCOUNT_DID, signOut: vi.fn(async () => {}) };
}

/**
 * Build an OAuthClientAdapter whose OAuth client is a fake.
 * @param {{initResult?: object|null, initError?: Error, location?: URL}} [options] -
 *   what the fake client's init() returns or throws, and the page location
 * @returns {{adapter: OAuthClientAdapter, oAuthClient: object,
 *   loadOAuthClient: import('vitest').Mock}} - the adapter and its fakes
 */
function setup({ initResult = null, initError, location = LOCAL_PAGE } = {}) {
  const oAuthClient = {
    init: vi.fn(async () => {
      if (initError) throw initError;
      return initResult;
    }),
    signIn: vi.fn(async () => {}),
  };
  const loadOAuthClient = vi.fn(async () => oAuthClient);
  const adapter = new OAuthClientAdapter({
    location,
    handleResolver: "https://resolver.test",
    plcDirectoryUrl: "https://plc.test",
    loadOAuthClient,
  });
  return { adapter, oAuthClient, loadOAuthClient };
}

/** The OAuth error the PDS sends back when the user denies consent. */
const deniedConsent = () =>
  new OAuthCallbackError(
    new URLSearchParams({ error: "access_denied" }),
    "The user denied access",
  );

describe("auth client id and scope", () => {
  it("asks only for login, this app's four record types, and notification proofs", () => {
    expect(OAUTH_SCOPE.split(" ").sort()).toEqual([
      "atproto",
      "repo:app.communitymap.event",
      "repo:app.communitymap.group",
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
    expect(isLocal(undefined)).toBe(false);
  });
});

describe("OAuthClientAdapter setup", () => {
  it.each([
    ["no page location", { location: null }],
    ["an empty handle resolver", { handleResolver: "" }],
    ["a loader that is not a function", { loadOAuthClient: "load" }],
  ])("refuses to start with %s", (_label, override) => {
    expect(
      () =>
        new OAuthClientAdapter({
          location: LOCAL_PAGE,
          loadOAuthClient: vi.fn(),
          ...override,
        }),
    ).toThrow(TypeError);
  });

  it("starts logged out and loads nothing until oAuthRestore()", () => {
    const { adapter, loadOAuthClient } = setup();
    expect(adapter.oAuthSession).toBeNull();
    expect(loadOAuthClient).not.toHaveBeenCalled();
  });
});

describe("OAuthClientAdapter.oAuthRestore", () => {
  it("finishes an OAuth redirect and gives back where to return to", async () => {
    const session = fakeOAuthSession();
    const { adapter, loadOAuthClient } = setup({
      initResult: { session, state: "#/event/did:plc:host/3kabc" },
    });
    await expect(adapter.oAuthRestore()).resolves.toEqual({
      loggedIn: true,
      loginFailure: null,
      returnTo: "#/event/did:plc:host/3kabc",
    });
    expect(loadOAuthClient).toHaveBeenCalledWith(
      expect.objectContaining({
        handleResolver: "https://resolver.test",
        plcDirectoryUrl: "https://plc.test",
      }),
    );
    expect(adapter.oAuthSession).toBe(session);
  });

  it("reports nothing to restore when the client has no session", async () => {
    const { adapter } = setup({ initResult: null });
    await expect(adapter.oAuthRestore()).resolves.toEqual({
      loggedIn: false,
      loginFailure: null,
      returnTo: null,
    });
  });

  it("leaves the PLC directory to the library when none is configured", async () => {
    const loadOAuthClient = vi.fn(async () => ({ init: async () => null }));
    const adapter = new OAuthClientAdapter({
      location: LOCAL_PAGE,
      loadOAuthClient,
    });
    await adapter.oAuthRestore();
    expect(loadOAuthClient.mock.calls[0][0]).not.toHaveProperty(
      "plcDirectoryUrl",
    );
  });

  it("reports a denied consent as the login failure, and a cancelled login", async () => {
    const denied = deniedConsent();
    const { adapter } = setup({ initError: denied });
    const result = await adapter.oAuthRestore();
    expect(result).toEqual({
      loggedIn: false,
      loginFailure: denied,
      returnTo: null,
    });
    expect(isLoginCancelled(result.loginFailure)).toBe(true);
    expect(adapter.oAuthSession).toBeNull();
  });

  it("does not call other callback errors a cancellation", () => {
    const serverError = new OAuthCallbackError(
      new URLSearchParams({ error: "server_error" }),
    );
    expect(isLoginCancelled(serverError)).toBe(false);
    expect(isLoginCancelled(new Error("boom"))).toBe(false);
    expect(isLoginCancelled(null)).toBe(false);
  });

  it("rethrows errors that are not about the login redirect", async () => {
    const { adapter } = setup({ initError: new TypeError("offline") });
    await expect(adapter.oAuthRestore()).rejects.toThrow("offline");
  });
});

describe("OAuthClientAdapter login and logout", () => {
  it("sends the user to the PDS sign-in page with the trimmed handle", async () => {
    const { adapter, oAuthClient } = setup();
    await adapter.oAuthRestore();
    await adapter.startOAuthLogin(" @alice.test ", {
      returnTo: "#/subscriptions",
    });
    expect(oAuthClient.signIn).toHaveBeenCalledWith("alice.test", {
      state: "#/subscriptions",
      prompt: "login",
      ui_locales: "en",
    });
  });

  it("lets the PDS decide whether to prompt in production", async () => {
    const { adapter, oAuthClient } = setup({ location: PRODUCTION_PAGE });
    await adapter.oAuthRestore();
    await adapter.startOAuthLogin("alice.test");
    expect(oAuthClient.signIn.mock.calls[0][1]).toEqual({ ui_locales: "en" });
  });

  it("explains that local OAuth needs 127.0.0.1, not localhost", async () => {
    const { adapter, oAuthClient } = setup({
      location: new URL("http://localhost:8100/#/subscriptions"),
    });
    await adapter.oAuthRestore();
    await expect(adapter.startOAuthLogin("alice.test")).rejects.toThrow(
      "http://127.0.0.1:8100",
    );
    expect(oAuthClient.signIn).not.toHaveBeenCalled();
    expect(() => assertOAuthReachable(LOCAL_PAGE)).not.toThrow();
    expect(() => assertOAuthReachable(PRODUCTION_PAGE)).not.toThrow();
  });

  it("refuses to start a login before oAuthRestore()", async () => {
    const { adapter } = setup();
    await expect(adapter.startOAuthLogin("alice.test")).rejects.toThrow(
      /oAuthRestore\(\)/,
    );
  });

  it("lets an unknown handle's error reach the login form", async () => {
    const { adapter, oAuthClient } = setup();
    await adapter.oAuthRestore();
    const unknownHandle = new OAuthResolverError("Unable to resolve handle");
    oAuthClient.signIn.mockRejectedValueOnce(unknownHandle);
    await expect(adapter.startOAuthLogin("nobody.test")).rejects.toBe(
      unknownHandle,
    );
  });

  it("logging out of an OAuth session revokes it", async () => {
    const session = fakeOAuthSession();
    const { adapter } = setup({ initResult: { session } });
    await adapter.oAuthRestore();
    await adapter.logout();
    expect(session.signOut).toHaveBeenCalledTimes(1);
    expect(adapter.oAuthSession).toBeNull();
  });

  it("logout is safe while logged out, and invalidateSession forgets without revoking", async () => {
    const session = fakeOAuthSession();
    const { adapter } = setup({ initResult: { session } });
    await expect(adapter.logout()).resolves.toBeUndefined();
    await adapter.oAuthRestore();
    adapter.invalidateSession();
    expect(adapter.oAuthSession).toBeNull();
    expect(session.signOut).not.toHaveBeenCalled();
  });
});
