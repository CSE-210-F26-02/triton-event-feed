import { describe, expect, it, vi } from "vitest";
import {
  MOCK_HANDLE_REQUIRED_MESSAGE,
  MOCK_OAUTH_PENDING_KEY,
  MOCK_OAUTH_SESSION_KEY,
  createMockOAuthProvider,
} from "../src/stubs/mockOAuth.js";
import { createMockPdsFetch, mockDidForHandle } from "../src/stubs/mockPds.js";
import { OAuthLogin } from "../src/login/oauthLogin.js";
import { recordWriterFor } from "../src/records/accountWriter.js";
import { memoryStorage } from "./helpers.js";

const TOKENS = { accessTokenPrefix: "acc-", refreshTokenPrefix: "ref-" };
const HANDLE = "student.test";

/**
 * A mock provider over a fresh fake PDS, with storages that survive a "reload".
 * @param {object} [overrides] - replace any dependency
 * @returns {{provider: object, reload: Function, storages: object, pdsFetch: Function}}
 */
function setup(overrides = {}) {
  const storages = {
    storage: memoryStorage(),
    pendingStorage: memoryStorage(),
    pdsStorage: memoryStorage(),
  };
  const pdsFetch = createMockPdsFetch({
    tokens: TOKENS,
    storage: storages.pdsStorage,
  });
  const reload = vi.fn();
  const create = () =>
    createMockOAuthProvider({
      pdsFetch,
      storage: storages.storage,
      pendingStorage: storages.pendingStorage,
      reload,
      ...overrides,
    });
  return { provider: create(), create, reload, storages, pdsFetch };
}

describe("stubs/mockOAuth", () => {
  it("starts logged out with nothing to restore", async () => {
    const { provider } = setup();
    expect(provider.oAuthSession).toBeNull();
    await expect(provider.oAuthRestore()).resolves.toEqual({
      loggedIn: false,
      loginFailure: null,
      returnTo: null,
    });
  });

  it("a login 'leaves the page' and is finished on the way back", async () => {
    const { provider, create, reload, storages } = setup();
    await provider.startOAuthLogin(` @${HANDLE} `, { returnTo: "#/x" });
    expect(reload).toHaveBeenCalledOnce();
    expect(storages.pendingStorage.getItem(MOCK_OAUTH_PENDING_KEY)).toContain(
      HANDLE,
    );

    const afterReload = create();
    await expect(afterReload.oAuthRestore()).resolves.toEqual({
      loggedIn: true,
      loginFailure: null,
      returnTo: "#/x",
    });
    expect(afterReload.oAuthSession.did).toBe(mockDidForHandle(HANDLE));
    // The in-flight login is used once.
    expect(storages.pendingStorage.getItem(MOCK_OAUTH_PENDING_KEY)).toBeNull();
    // The session itself survives another reload.
    const later = create();
    expect((await later.oAuthRestore()).loggedIn).toBe(true);
  });

  it("refuses an empty handle without leaving the page", async () => {
    const { provider, reload } = setup();
    await expect(provider.startOAuthLogin("  ")).rejects.toThrow(
      MOCK_HANDLE_REQUIRED_MESSAGE,
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it("logout and invalidateSession forget the session", async () => {
    const { provider, create } = setup();
    await provider.startOAuthLogin(HANDLE);
    const loggedIn = create();
    await loggedIn.oAuthRestore();
    await loggedIn.logout();
    expect(loggedIn.oAuthSession).toBeNull();
    expect((await create().oAuthRestore()).loggedIn).toBe(false);
  });

  it("works behind OAuthLogin: handle, and records saved on the fake PDS", async () => {
    const { provider, create } = setup();
    await provider.startOAuthLogin(HANDLE);
    const method = new OAuthLogin({ authProvider: create() });
    const restored = await method.restore();
    expect(restored.loggedIn).toBe(true);
    expect(method.handle).toBe(HANDLE);
    const saved = await recordWriterFor(method).createSubscription({
      subject: { uri: "at://did:plc:h/app.communitymap.event/1", cid: "c" },
      createdAt: "2026-11-11T00:00:00Z",
    });
    expect(saved.uri).toContain(mockDidForHandle(HANDLE));
    expect(await recordWriterFor(method).listSubscriptions()).toHaveLength(1);
  });

  it("signs in with a fresh, non-empty throwaway password each time", async () => {
    const recordingPdsFetch = vi.fn(
      createMockPdsFetch({ tokens: TOKENS, storage: memoryStorage() }),
    );
    const { create } = setup({ pdsFetch: recordingPdsFetch });
    const numberOfSignIns = 2;
    for (let signInCount = 0; signInCount < numberOfSignIns; signInCount += 1) {
      await create().startOAuthLogin(HANDLE);
      expect((await create().oAuthRestore()).loggedIn).toBe(true);
    }
    const sentPasswords = recordingPdsFetch.mock.calls
      .map(([, requestInit]) => JSON.parse(requestInit?.body ?? "{}"))
      .filter((requestBody) => "password" in requestBody)
      .map((requestBody) => requestBody.password);
    expect(sentPasswords).toHaveLength(numberOfSignIns);
    expect(sentPasswords.every((password) => password.length > 0)).toBe(true);
    expect(sentPasswords[0]).not.toBe(sentPasswords[1]);
  });

  it("needs the fake PDS", () => {
    expect(() => createMockOAuthProvider({})).toThrow(TypeError);
  });
});

describe("stubs/mockOAuth keeps its session out of localStorage", () => {
  it("saves the (fake) tokens in sessionStorage by default, never localStorage", async () => {
    const local = memoryStorage();
    const session = memoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("sessionStorage", session);
    try {
      const pdsFetch = createMockPdsFetch({
        tokens: TOKENS,
        storage: memoryStorage(),
      });
      const reload = vi.fn();
      await createMockOAuthProvider({ pdsFetch, reload }).startOAuthLogin(
        HANDLE,
      );
      const restored = createMockOAuthProvider({ pdsFetch, reload });
      await restored.oAuthRestore();
      expect(restored.oAuthSession).not.toBeNull();
      expect(local.length).toBe(0);
      expect(session.getItem(MOCK_OAUTH_SESSION_KEY)).toContain(
        TOKENS.accessTokenPrefix,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
