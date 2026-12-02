import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  APP_PASSWORD_SESSION_KEY,
  MOCK_OAUTH_PENDING_KEY,
  MOCK_OAUTH_SESSION_KEY,
  OAUTH_CLIENT_SESSION_KEY,
  LEGACY_LOCAL_STORAGE_TOKEN_KEYS,
  SAVED_LOGIN_TRACES,
  forgetLegacyLoginTokens,
  mightHaveSavedLogin,
} from "../src/login/savedLoginHints.js";
import { memoryStorage } from "./helpers.js";

/** The installed OAuth library's browser client, whose storage key we rely on. */
const OAUTH_LIBRARY_SOURCE = resolve(
  __dirname,
  "../node_modules/@atproto/oauth-client-browser/dist/browser-oauth-client.js",
);

/**
 * Browser storage for mightHaveSavedLogin, empty unless the test fills it.
 * @returns {{storages: Record<string, Storage>, getStorageByName: Function}} - the
 *   storages, and the lookup to inject
 */
function emptyBrowserStorage() {
  const storages = {
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
  };
  return { storages, getStorageByName: (name) => storages[name] ?? null };
}

describe("mightHaveSavedLogin", () => {
  it("is false for a first visit: no traces, no sign-in result", () => {
    const { getStorageByName } = emptyBrowserStorage();
    expect(
      mightHaveSavedLogin({ location: { hash: "" }, getStorageByName }),
    ).toBe(false);
    expect(
      mightHaveSavedLogin({
        location: { hash: "#/event/did:plc:abc/3kabc" },
        getStorageByName,
      }),
    ).toBe(false);
  });

  it.each(SAVED_LOGIN_TRACES)(
    "is true when $storageName holds $key",
    ({ storageName, key }) => {
      const { storages, getStorageByName } = emptyBrowserStorage();
      storages[storageName].setItem(key, "saved");
      expect(
        mightHaveSavedLogin({ location: { hash: "" }, getStorageByName }),
      ).toBe(true);
    },
  );

  it("covers every login method's key", () => {
    expect(SAVED_LOGIN_TRACES.map((trace) => trace.key)).toEqual([
      OAUTH_CLIENT_SESSION_KEY,
      APP_PASSWORD_SESSION_KEY,
      MOCK_OAUTH_SESSION_KEY,
      MOCK_OAUTH_PENDING_KEY,
    ]);
  });

  it("is true when coming back from the Bluesky sign-in page", () => {
    const { getStorageByName } = emptyBrowserStorage();
    expect(
      mightHaveSavedLogin({
        location: { hash: "#state=abc&code=xyz" },
        getStorageByName,
      }),
    ).toBe(true);
  });

  it("treats missing or unreadable storage as holding no login", () => {
    const blocked = {
      getItem() {
        throw new Error("SecurityError");
      },
    };
    expect(
      mightHaveSavedLogin({
        location: { hash: "" },
        getStorageByName: () => null,
      }),
    ).toBe(false);
    expect(
      mightHaveSavedLogin({
        location: { hash: "" },
        getStorageByName: () => blocked,
      }),
    ).toBe(false);
  });
});

describe("the OAuth library still keeps its session where we look", () => {
  // OAUTH_CLIENT_SESSION_KEY is the library's own, unexported key. If an upgrade
  // renames it, this fails: update the key (and this test) before releasing, or
  // returning Bluesky users would look logged out.
  const source = readFileSync(OAUTH_LIBRARY_SOURCE, "utf8");

  it("names its namespace as we expect", () => {
    const namespace = /const NAMESPACE = `([^`]+)`;/.exec(source)?.[1];
    expect(`${namespace}(sub)`).toBe(OAUTH_CLIENT_SESSION_KEY);
  });

  it("saves the logged-in account under that key and reads it back on restore", () => {
    expect(source).toContain("localStorage.setItem(`${NAMESPACE}(sub)`");
    expect(source).toContain("localStorage.getItem(`${NAMESPACE}(sub)`)");
  });
});

describe("forgetLegacyLoginTokens", () => {
  it("deletes tokens earlier versions kept in localStorage, and nothing else", () => {
    const local = memoryStorage();
    for (const key of LEGACY_LOCAL_STORAGE_TOKEN_KEYS)
      local.setItem(key, '{"accessJwt":"old"}');
    local.setItem(OAUTH_CLIENT_SESSION_KEY, "did:plc:keep");
    local.setItem("cm:demo-did", "did:plc:demo");
    forgetLegacyLoginTokens(local);
    for (const key of LEGACY_LOCAL_STORAGE_TOKEN_KEYS)
      expect(local.getItem(key)).toBeNull();
    expect(local.getItem(OAUTH_CLIENT_SESSION_KEY)).toBe("did:plc:keep");
    expect(local.getItem("cm:demo-did")).toBe("did:plc:demo");
  });

  it("copes with missing or blocked storage", () => {
    expect(() => forgetLegacyLoginTokens(null)).not.toThrow();
    expect(() =>
      forgetLegacyLoginTokens({
        removeItem() {
          throw new Error("SecurityError");
        },
      }),
    ).not.toThrow();
  });
});

describe("the app's own login storage keys", () => {
  it("stay byte-identical to the keys saved before they used the shared prefix", () => {
    expect(APP_PASSWORD_SESSION_KEY).toBe("cm:atproto-session");
    expect(MOCK_OAUTH_PENDING_KEY).toBe("cm:mock-oauth-pending");
    expect(MOCK_OAUTH_SESSION_KEY).toBe("cm:mock-oauth-session");
  });
});
