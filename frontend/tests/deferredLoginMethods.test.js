import { describe, expect, it, vi } from "vitest";
import { DeferredLoginMethods } from "../src/login/deferredLoginMethods.js";
import { LoginMethod, NOTHING_TO_RESTORE } from "../src/login/loginMethod.js";
import { LoginMethods } from "../src/login/loginMethods.js";
import { isOAuthCallbackUrl } from "../src/login/loginSetup.js";

/** A fake login method that restores into the state the test gives it. */
class FakeMethod extends LoginMethod {
  /**
   * @param {string} id - the method's id
   * @param {boolean} loggedInAfterRestore - whether restore() logs it in
   */
  constructor(id, loggedInAfterRestore = false) {
    super();
    this.fakeId = id;
    this.loggedInAfterRestore = loggedInAfterRestore;
    this.isLoggedIn = false;
    this.logout = vi.fn(async () => {
      this.isLoggedIn = false;
    });
  }
  get id() {
    return this.fakeId;
  }
  get loggedIn() {
    return this.isLoggedIn;
  }
  async restore() {
    this.isLoggedIn = this.loggedInAfterRestore;
    return { ...NOTHING_TO_RESTORE, loggedIn: this.isLoggedIn };
  }
}

/**
 * A DeferredLoginMethods whose load resolves with an OAuth and a password method.
 * @param {boolean} [passwordRestoresLogin] - whether the password method logs in
 * @returns {{deferred: DeferredLoginMethods, load: Function, password: FakeMethod}} -
 *   the stand-in, its loader and the password method
 */
function setup(passwordRestoresLogin = false) {
  const password = new FakeMethod("app-password", passwordRestoresLogin);
  const load = vi.fn(
    async () => new LoginMethods([new FakeMethod("oauth"), password]),
  );
  return { deferred: new DeferredLoginMethods(load), load, password };
}

describe("DeferredLoginMethods", () => {
  it("acts logged out with no methods, without loading, until loaded", async () => {
    const { deferred, load } = setup();
    expect(deferred.isLoaded).toBe(false);
    expect(deferred.all).toEqual([]);
    expect(deferred.active).toBeNull();
    expect(deferred.byId("oauth")).toBeNull();
    await deferred.logout();
    expect(load).not.toHaveBeenCalled();
  });

  it("loads once, then forwards to the real login methods", async () => {
    const { deferred, load } = setup();
    const [first, second] = await Promise.all([
      deferred.load(),
      deferred.load(),
    ]);
    expect(first).toBe(second);
    expect(load).toHaveBeenCalledOnce();
    expect(deferred.isLoaded).toBe(true);
    expect(deferred.all.map((method) => method.id)).toEqual([
      "oauth",
      "app-password",
    ]);
    expect(deferred.byId("oauth")?.id).toBe("oauth");
  });

  it("load() restores each method once, so a method can log in afterwards", async () => {
    const { deferred } = setup();
    const oauth = (await deferred.load()).byId("oauth");
    const restore = vi.spyOn(oauth, "restore");
    await deferred.load();
    await deferred.restoreAll();
    expect(restore).not.toHaveBeenCalled(); // already restored during the first load
    expect(deferred.isLoaded).toBe(true);
  });

  it("restoreAll gives the same summary however often it is asked", async () => {
    const { deferred } = setup(true);
    const [first, second] = await Promise.all([
      deferred.restoreAll(),
      deferred.restoreAll(),
    ]);
    expect(second).toBe(first);
  });

  it("restoreAll loads the methods and restores the saved login", async () => {
    const { deferred, password } = setup(true);
    const summary = await deferred.restoreAll();
    expect(summary.loginFailures).toEqual([]);
    expect(deferred.active).toBe(password);
    await deferred.logout();
    expect(password.logout).toHaveBeenCalledOnce();
    expect(deferred.active).toBeNull();
  });

  it("rejects restoreAll when the login code cannot load, and retries later", async () => {
    const methods = new LoginMethods([new FakeMethod("oauth")]);
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(methods);
    const deferred = new DeferredLoginMethods(load);
    await expect(deferred.restoreAll()).rejects.toThrow("offline");
    expect(deferred.isLoaded).toBe(false);
    await expect(deferred.load()).resolves.toBe(methods);
  });

  it("refuses a loader that is not a function, or that gives something else", async () => {
    for (const notALoader of [undefined, null, "login.js", {}])
      expect(() => new DeferredLoginMethods(notALoader)).toThrow(TypeError);
    const deferred = new DeferredLoginMethods(async () => [{ id: "oauth" }]);
    await expect(deferred.load()).rejects.toThrow(TypeError);
    expect(deferred.all).toEqual([]);
  });
});

describe("isOAuthCallbackUrl", () => {
  it("recognizes a sign-in result in the URL fragment", () => {
    expect(isOAuthCallbackUrl({ hash: "#state=abc&code=xyz&iss=x" })).toBe(
      true,
    );
    expect(isOAuthCallbackUrl({ hash: "#state=abc&error=access_denied" })).toBe(
      true,
    );
  });

  it("does not mistake routes or partial parameters for a sign-in result", () => {
    for (const hash of [
      "",
      "#",
      "#/",
      "#/event/did:plc:abc/3kabc",
      "#/subscriptions",
      "#state=abc",
      "#code=xyz",
    ])
      expect(isOAuthCallbackUrl({ hash }), hash).toBe(false);
  });

  it("is false for a missing or odd location", () => {
    for (const location of [null, {}, { hash: 42 }])
      expect(isOAuthCallbackUrl(location)).toBe(false);
  });
});
