/**
 * serviceAuth.js: asking the user's own PDS for a service auth token, through the login
 * method's authenticated read. The last suite runs a real AppPasswordLogin against the
 * ?mock fake PDS (stubs/mockPds.js), which, like a real PDS, refuses getServiceAuth
 * without the session's access token.
 */
import { describe, expect, it, vi } from "vitest";
import { AppPasswordLogin } from "../src/login/appPasswordLogin.js";
import {
  GET_SERVICE_AUTH_METHOD,
  notificationsTarget,
  requestServiceAuthToken,
} from "../src/serviceAuth.js";
import { createMockPdsFetch, mockDidForHandle } from "../src/stubs/mockPds.js";
import { memoryStorage, testMockConfig } from "./helpers.js";

const TARGET = Object.freeze({
  audience: "did:web:events.ucsd.edu#triton_notifications",
  method: "app.communitymap.getNotifications",
});

/** Fake token prefixes, from the shared test env (frontend/.env in the app). */
const MOCK_TOKEN_PREFIXES = (await testMockConfig()).tokenPrefixes;

/** The handle the app-password user logs in with on the mock PDS. */
const APP_PASSWORD_HANDLE = "larry.test";

/**
 * A logged-in account whose PDS answers getServiceAuth.
 * @param {object} [reply] - what the PDS answers
 * @returns {object} - the account (did + both read transports, as fakes)
 */
const accountAnswering = (reply = { token: "signed.jwt.token" }) => ({
  did: "did:plc:student",
  getXrpc: vi.fn(async () => reply),
  getAuthenticatedXrpc: vi.fn(async () => reply),
});

/**
 * A real AppPasswordLogin, logged in on the ?mock fake PDS.
 * @returns {Promise<{login: AppPasswordLogin, pdsFetch: import('vitest').Mock}>} - the
 *   logged-in method, and the spied fake network it talks to
 */
async function appPasswordUserOnMockPds() {
  const pdsFetch = vi.fn(
    createMockPdsFetch({
      tokens: MOCK_TOKEN_PREFIXES,
      storage: memoryStorage(),
    }),
  );
  const login = new AppPasswordLogin({
    plcBase: "https://plc.directory",
    resolverBases: ["https://public.api.bsky.app"],
    fetchImpl: pdsFetch,
    storage: memoryStorage(),
  });
  await login.login({ handle: APP_PASSWORD_HANDLE, password: "app-password" });
  return { login, pdsFetch };
}

describe("serviceAuth", () => {
  it("asks the account's PDS for a token for our backend and method", async () => {
    const account = accountAnswering();
    expect(await requestServiceAuthToken(account, TARGET)).toBe(
      "signed.jwt.token",
    );
    const [method, params] = account.getAuthenticatedXrpc.mock.calls[0];
    expect(method).toBe(GET_SERVICE_AUTH_METHOD);
    expect(params.get("aud")).toBe(TARGET.audience);
    expect(params.get("lxm")).toBe(TARGET.method);
  });

  it("asks through the authenticated read, never the public one", async () => {
    const account = accountAnswering();
    await requestServiceAuthToken(account, TARGET);
    expect(account.getAuthenticatedXrpc).toHaveBeenCalledTimes(1);
    expect(account.getXrpc).not.toHaveBeenCalled();
    const publicReadsOnly = { did: "did:plc:student", getXrpc: vi.fn() };
    expect(await requestServiceAuthToken(publicReadsOnly, TARGET)).toBeNull();
    expect(publicReadsOnly.getXrpc).not.toHaveBeenCalled();
  });

  it("gives no token while logged out or before the backend said where", async () => {
    expect(await requestServiceAuthToken(null, TARGET)).toBeNull();
    expect(
      await requestServiceAuthToken(
        { did: null, getAuthenticatedXrpc: vi.fn() },
        TARGET,
      ),
    ).toBeNull();
    const account = accountAnswering();
    expect(await requestServiceAuthToken(account, null)).toBeNull();
    expect(account.getAuthenticatedXrpc).not.toHaveBeenCalled();
  });

  it("refuses a PDS answer without a token", async () => {
    await expect(
      requestServiceAuthToken(accountAnswering({}), TARGET),
    ).rejects.toThrow("service auth token");
  });

  it("reads the target from the backend's config", () => {
    expect(
      notificationsTarget({
        notificationsAudience: TARGET.audience,
        notificationsMethod: TARGET.method,
      }),
    ).toEqual(TARGET);
    expect(notificationsTarget(null)).toBeNull();
    expect(notificationsTarget({ devMode: true })).toBeNull();
  });
});

describe("serviceAuth with an app-password login (the live-notifications fix)", () => {
  it("gets a token: the request carries the session's access token", async () => {
    const { login } = await appPasswordUserOnMockPds();
    const token = await requestServiceAuthToken(login, TARGET);
    // The mock PDS only issues a token to a request with the access token, and
    // names that token in the one it issues.
    expect(token).toBe(
      `mock-service-auth:${TARGET.method}:` +
        `${MOCK_TOKEN_PREFIXES.accessTokenPrefix}${mockDidForHandle(APP_PASSWORD_HANDLE)}`,
    );
  });

  it("would be refused through the public read (the bug it fixes)", async () => {
    const { login } = await appPasswordUserOnMockPds();
    const params = new URLSearchParams({
      aud: TARGET.audience,
      lxm: TARGET.method,
    });
    await expect(
      login.getXrpc(GET_SERVICE_AUTH_METHOD, params),
    ).rejects.toThrow("Log in first");
  });

  it("gives no token once the user logged out", async () => {
    const { login } = await appPasswordUserOnMockPds();
    await login.logout();
    expect(await requestServiceAuthToken(login, TARGET)).toBeNull();
  });
});
