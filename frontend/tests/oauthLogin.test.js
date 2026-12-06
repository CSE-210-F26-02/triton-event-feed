/**
 * OAuthLogin (src/login/oauthLogin.js): the LoginMethod for "Log in with Bluesky". Its
 * record operations are sent through the OAuth session's fetchHandler (which signs
 * requests and refreshes tokens). The OAuth provider and its session are fakes.
 */
import { describe, expect, it, vi } from "vitest";
import { saveErrorMessage } from "../src/records/eventPublisher.js";
import { recordWriterFor } from "../src/records/accountWriter.js";
import { TokenRefreshError } from "@atproto/oauth-client-browser";
import { XrpcError } from "../src/xrpc/xrpcRequests.js";
import { SUBSCRIPTION_NSID } from "../src/lexicon/subscriptionSchema.js";
import { SESSION_EXPIRED_ERROR } from "../src/login/loginMethod.js";
import { OAuthLogin } from "../src/login/oauthLogin.js";
import { EVENT_NSID } from "../src/lexicon/eventSchema.js";
import { COMPOSE_MESSAGES } from "../src/views/compose/composeStatus.js";
import { jsonResponse } from "./helpers.js";

const ACCOUNT_DID = "did:plc:alice";
const ACCOUNT_HANDLE = "alice.test";

/**
 * A fake OAuth provider whose session answers through `answer(pathname, init)`.
 * @param {{loggedIn?: boolean, answer?: (pathname: string, init: RequestInit) =>
 *   Promise<Response>, loginFailure?: unknown, returnTo?: string|null}} [options]
 * @returns {object} the fake provider; `session.fetchHandler` is a spy
 */
function fakeAuthProvider({
  loggedIn = true,
  answer = async (pathname) =>
    pathname.includes("describeRepo")
      ? jsonResponse({ handle: ACCOUNT_HANDLE })
      : jsonResponse({ uri: `at://${ACCOUNT_DID}/x/3k`, cid: "bafy" }),
  loginFailure = null,
  returnTo = null,
} = {}) {
  const session = { did: ACCOUNT_DID, fetchHandler: vi.fn(answer) };
  const provider = {
    session,
    active: loggedIn,
    lastLoginFailure: loginFailure,
    returnTo,
    get oAuthSession() {
      return this.active ? session : null;
    },
    oAuthInit: vi.fn(async () => provider.active),
    oAuthRestore: vi.fn(async () => ({
      loggedIn: provider.active,
      loginFailure: provider.lastLoginFailure,
      returnTo: provider.returnTo,
    })),
    startOAuthLogin: vi.fn(async () => {}),
    logout: vi.fn(async () => {
      provider.active = false;
    }),
    invalidateSession: vi.fn(() => {
      provider.active = false;
    }),
  };
  return provider;
}

describe("OAuthLogin", () => {
  it("needs an OAuth provider", () => {
    expect(() => new OAuthLogin({})).toThrow(TypeError);
  });

  it("needs every OAuthProvider member", () => {
    const { startOAuthLogin: _missing, ...incomplete } = fakeAuthProvider();
    expect(() => new OAuthLogin({ authProvider: incomplete })).toThrow(
      "OAuthLogin needs authProvider.startOAuthLogin()",
    );
    expect(() => new OAuthLogin()).toThrow(TypeError);
  });

  it("restore() finishes the login and looks up the account's handle", async () => {
    const authProvider = fakeAuthProvider({ returnTo: "#/subscriptions" });
    const writer = new OAuthLogin({ authProvider });
    await expect(writer.restore()).resolves.toEqual({
      loggedIn: true,
      cancelled: false,
      loginFailure: null,
      returnTo: "#/subscriptions",
    });
    expect(writer.did).toBe(ACCOUNT_DID);
    expect(writer.handle).toBe(ACCOUNT_HANDLE);
    expect(writer.loggedIn).toBe(true);
    expect(authProvider.session.fetchHandler).toHaveBeenCalledWith(
      `/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(ACCOUNT_DID)}`,
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("restore() reports a failed redirect without logging in", async () => {
    const denied = new Error("access_denied");
    const authProvider = fakeAuthProvider({
      loggedIn: false,
      loginFailure: denied,
    });
    const writer = new OAuthLogin({ authProvider });
    const result = await writer.restore();
    expect(result).toMatchObject({
      loggedIn: false,
      cancelled: false, // a plain error, not a denied consent
      loginFailure: denied,
    });
    expect(writer.handle).toBeNull();
    expect(authProvider.session.fetchHandler).not.toHaveBeenCalled();
  });

  it("saves records through the session's signed fetchHandler", async () => {
    const authProvider = fakeAuthProvider();
    const writer = new OAuthLogin({ authProvider });
    await recordWriterFor(writer).createEvent({ name: "Jam" });
    const [pathname, init] = authProvider.session.fetchHandler.mock.calls[0];
    expect(pathname).toBe("/xrpc/com.atproto.repo.createRecord");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      repo: ACCOUNT_DID,
      collection: EVENT_NSID,
      record: { name: "Jam", $type: EVENT_NSID },
    });
  });

  it("lists subscriptions through the session, following page cursors", async () => {
    const pages = [
      jsonResponse({ records: [{ uri: "a" }], cursor: "next" }),
      jsonResponse({ records: [{ uri: "b" }] }),
    ];
    const authProvider = fakeAuthProvider({
      answer: async () => pages.shift(),
    });
    const writer = new OAuthLogin({ authProvider });
    await expect(recordWriterFor(writer).listSubscriptions()).resolves.toEqual([
      { uri: "a" },
      { uri: "b" },
    ]);
    const [firstPath] = authProvider.session.fetchHandler.mock.calls[0];
    expect(firstPath).toContain("/xrpc/com.atproto.repo.listRecords?");
    expect(firstPath).toContain(`collection=${SUBSCRIPTION_NSID}`);
  });

  it("turns a refused request into an XrpcError", async () => {
    const authProvider = fakeAuthProvider({
      answer: async () =>
        jsonResponse({ error: "InvalidRecord", message: "bad" }, 400),
    });
    const writer = new OAuthLogin({ authProvider });
    await expect(
      recordWriterFor(writer).createEvent({}),
    ).rejects.toBeInstanceOf(XrpcError);
  });

  it("logs out and reports 'session expired' when the session can no longer refresh", async () => {
    const onSessionExpired = vi.fn();
    const authProvider = fakeAuthProvider({
      answer: async () => {
        throw new TokenRefreshError(ACCOUNT_DID, "refresh token expired");
      },
    });
    const writer = new OAuthLogin({ authProvider, onSessionExpired });
    const failure = await recordWriterFor(writer)
      .createEvent({})
      .catch((error) => error);
    expect(failure.error).toBe(SESSION_EXPIRED_ERROR);
    expect(saveErrorMessage(failure)).toBe(COMPOSE_MESSAGES.sessionExpired);
    expect(authProvider.invalidateSession).toHaveBeenCalledTimes(1);
    expect(onSessionExpired).toHaveBeenCalledTimes(1);
    expect(writer.loggedIn).toBe(false);
  });

  it("passes other network failures through unchanged", async () => {
    const authProvider = fakeAuthProvider({
      answer: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    const writer = new OAuthLogin({ authProvider });
    await expect(recordWriterFor(writer).createEvent({})).rejects.toThrow(
      "Failed to fetch",
    );
    expect(writer.loggedIn).toBe(true);
  });

  it("refuses writes while logged out", async () => {
    const writer = new OAuthLogin({
      authProvider: fakeAuthProvider({ loggedIn: false }),
    });
    await expect(recordWriterFor(writer).createEvent({})).rejects.toThrow(
      "Not logged in",
    );
  });

  it("login() starts the OAuth redirect; logout() ends the session", async () => {
    const authProvider = fakeAuthProvider();
    const writer = new OAuthLogin({ authProvider });
    await writer.login(
      { handle: ACCOUNT_HANDLE },
      { returnTo: "#/subscriptions" },
    );
    expect(authProvider.startOAuthLogin).toHaveBeenCalledWith(ACCOUNT_HANDLE, {
      returnTo: "#/subscriptions",
    });
    await writer.logout();
    expect(authProvider.logout).toHaveBeenCalledTimes(1);
    expect(writer.loggedIn).toBe(false);
    expect(writer.handle).toBeNull();
  });
});
