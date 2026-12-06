/**
 * src/login/loginDialogOpener.js: the login dialog is built on first open (loading the
 * login code and the dialog's view), a saved login found by that load is shown instead
 * of the dialog, and a failed load is reported and tried again next time.
 */
import { describe, expect, it, vi } from "vitest";
import { createLoginDialogOpener } from "../src/login/loginDialogOpener.js";

/**
 * Fakes for the opener: login methods nobody is logged in to, and a dialog view.
 * @param {{activeAfterLoad?: object|null}} [options] - the account the login code
 *   finds when it loads (a saved login), or null
 * @returns {object} - the fakes and the opener's options
 */
function fakes({ activeAfterLoad = null } = {}) {
  const loginView = { open: vi.fn() };
  const loginMethods = {
    active: null,
    all: ["oauth", "app-password"],
    load: vi.fn(async () => {
      loginMethods.active = activeAfterLoad;
    }),
  };
  const createLoginView = vi.fn(() => loginView);
  const options = {
    loginMethods,
    onLoggedIn: vi.fn(async () => {}),
    onLoadFailed: vi.fn(),
    importLoginView: vi.fn(async () => ({ createLoginView })),
  };
  return { loginView, loginMethods, createLoginView, options };
}

describe("createLoginDialogOpener", () => {
  it("loads the login code and the dialog on first open, once", async () => {
    const { loginView, loginMethods, createLoginView, options } = fakes();
    const opener = createLoginDialogOpener(options);
    expect(options.importLoginView).not.toHaveBeenCalled();
    await opener.open({ reason: "Log in to subscribe." });
    await opener.open();
    expect(loginMethods.load).toHaveBeenCalledOnce();
    expect(options.importLoginView).toHaveBeenCalledOnce();
    expect(createLoginView).toHaveBeenCalledWith({
      methods: loginMethods.all,
      onLoggedIn: options.onLoggedIn,
    });
    expect(loginView.open.mock.calls).toEqual([
      [{ reason: "Log in to subscribe." }],
      [undefined],
    ]);
    expect(options.onLoggedIn).not.toHaveBeenCalled();
  });

  it("shows a saved login found by that load instead of asking again", async () => {
    const { loginView, options } = fakes({
      activeAfterLoad: { did: "did:plc:me" },
    });
    await createLoginDialogOpener(options).open();
    expect(options.onLoggedIn).toHaveBeenCalledOnce();
    expect(loginView.open).not.toHaveBeenCalled();
  });

  it("still runs the request's own onLoggedIn after a saved login is found", async () => {
    const { loginView, options } = fakes({
      activeAfterLoad: { did: "did:plc:me" },
    });
    const calls = [];
    options.onLoggedIn.mockImplementation(async () => calls.push("global"));
    await createLoginDialogOpener(options).open({
      reason: "Log in to create an event.",
      onLoggedIn: async () => calls.push("request"),
    });
    expect(calls).toEqual(["global", "request"]);
    expect(loginView.open).not.toHaveBeenCalled();
  });

  it("reports a dialog that cannot load, and tries again on the next open", async () => {
    const { loginView, options } = fakes();
    const offline = new Error("offline");
    const { importLoginView } = options;
    options.importLoginView = vi
      .fn()
      .mockRejectedValueOnce(offline)
      .mockImplementation(importLoginView);
    const opener = createLoginDialogOpener(options);
    await opener.open();
    expect(options.onLoadFailed).toHaveBeenCalledWith(offline);
    expect(loginView.open).not.toHaveBeenCalled();
    await opener.open();
    expect(loginView.open).toHaveBeenCalledOnce();
  });

  it("refuses missing or wrong options", () => {
    const { options } = fakes();
    expect(() =>
      createLoginDialogOpener({ ...options, loginMethods: {} }),
    ).toThrow("needs the login methods");
    for (const name of ["onLoggedIn", "onLoadFailed", "importLoginView"])
      expect(() =>
        createLoginDialogOpener({ ...options, [name]: "not a function" }),
      ).toThrow(`needs an ${name} function`);
  });

  it("loads the real dialog view (views/loginView.js) by default", async () => {
    const { options, loginMethods } = fakes();
    loginMethods.all = [];
    const { importLoginView: _unusedImport, ...defaultOptions } = options;
    await createLoginDialogOpener(defaultOptions).open();
    // The real view's own check ran, so the real module was imported.
    expect(options.onLoadFailed).toHaveBeenCalledOnce();
    expect(options.onLoadFailed.mock.calls[0][0].message).toBe(
      "createLoginView needs at least one login method",
    );
  });
});
