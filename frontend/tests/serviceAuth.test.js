import { describe, expect, it, vi } from "vitest";
import {
  GET_SERVICE_AUTH_METHOD,
  notificationsTarget,
  requestServiceAuthToken,
} from "../src/serviceAuth.js";

const TARGET = Object.freeze({
  audience: "did:web:events.ucsd.edu#triton_notifications",
  method: "app.communitymap.getNotifications",
});

/**
 * A logged-in account whose PDS answers getServiceAuth.
 * @param {object} [reply] - what the PDS answers
 * @returns {object} - the account (did + getXrpc)
 */
const accountAnswering = (reply = { token: "signed.jwt.token" }) => ({
  did: "did:plc:student",
  getXrpc: vi.fn(async () => reply),
});

describe("serviceAuth", () => {
  it("asks the account's PDS for a token for our backend and method", async () => {
    const account = accountAnswering();
    expect(await requestServiceAuthToken(account, TARGET)).toBe(
      "signed.jwt.token",
    );
    const [method, params] = account.getXrpc.mock.calls[0];
    expect(method).toBe(GET_SERVICE_AUTH_METHOD);
    expect(params.get("aud")).toBe(TARGET.audience);
    expect(params.get("lxm")).toBe(TARGET.method);
  });

  it("gives no token while logged out or before the backend said where", async () => {
    expect(await requestServiceAuthToken(null, TARGET)).toBeNull();
    expect(
      await requestServiceAuthToken({ did: null, getXrpc: vi.fn() }, TARGET),
    ).toBeNull();
    const account = accountAnswering();
    expect(await requestServiceAuthToken(account, null)).toBeNull();
    expect(account.getXrpc).not.toHaveBeenCalled();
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
