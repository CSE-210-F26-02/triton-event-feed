/**
 * auth/demo/loginDemoPage.js: the login demo page, driven through LoginMethods. The
 * page is the real login.html (loaded into jsdom); the login methods are fakes.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OAuthResolverError } from "@atproto/oauth-client-browser";
import {
  DEMO_CONTROL_IDS,
  DEMO_HEADER_IDS,
  DEMO_METHOD_IDS,
  connectDemoButtons,
  isInvalidUserInfoError,
  logInAndReport,
  logOutAndReport,
  logSessionState,
  readTypedCredentials,
  reportRestoreSummary,
  runLoginDemo,
  showOnlyHeader,
} from "../auth/demo/loginDemoPage.js";
import {
  APP_PASSWORD_CREDENTIALS_REQUIRED_MESSAGE,
  AppPasswordLogin,
} from "../src/login/appPasswordLogin.js";
import { OAuthLogin } from "../src/login/oauthLogin.js";
import { memoryStorage } from "./helpers.js";

const DEMO_PAGE_PATH = resolve(__dirname, "../auth/demo/login.html");
const ACCOUNT_DID = "did:plc:demo";

/** An empty restore summary (nothing happened while the page was closed). */
const NOTHING_RESTORED = Object.freeze({
  cancelled: false,
  loginFailures: [],
  unavailable: [],
  returnTo: null,
});

/**
 * A fake login method whose login() is scripted by the test.
 * @param {string} id - the method's id
 * @param {(credentials: object) => Promise<void>} [login] - what login() does
 * @returns {object} - the fake method
 */
function fakeMethod(id, login = async () => {}) {
  const method = {
    id,
    loggedIn: false,
    did: null,
    login: vi.fn(async (credentials) => {
      await login(credentials);
      method.loggedIn = true;
      method.did = ACCOUNT_DID;
    }),
  };
  return method;
}

/**
 * A fake LoginMethods over fake methods.
 * @param {object[]} methods - the fake methods
 * @param {object} [summary] - what restoreAll() resolves to
 * @returns {object} - the fake LoginMethods
 */
function fakeLoginMethods(methods, summary = NOTHING_RESTORED) {
  return {
    get active() {
      return methods.find((method) => method.loggedIn) ?? null;
    },
    byId: (id) => methods.find((method) => method.id === id) ?? null,
    restoreAll: vi.fn(async () => summary),
    logout: vi.fn(async () => {
      for (const method of methods) method.loggedIn = false;
    }),
  };
}

/** The id of the one outcome header shown, or null when none is. */
const shownHeaderId = () =>
  Object.values(DEMO_HEADER_IDS).find(
    (headerId) => document.getElementById(headerId).style.display !== "none",
  ) ?? null;

beforeEach(() => {
  const page = new DOMParser().parseFromString(
    readFileSync(DEMO_PAGE_PATH, "utf8"),
    "text/html",
  );
  document.body.replaceChildren(...page.body.childNodes);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe("the demo page and its script agree", () => {
  it("has every header and control the script uses", () => {
    for (const elementId of [
      ...Object.values(DEMO_HEADER_IDS),
      ...Object.values(DEMO_CONTROL_IDS),
    ])
      expect(document.getElementById(elementId), elementId).not.toBeNull();
  });

  it("names the app's real login methods", () => {
    const appPassword = new AppPasswordLogin({
      resolverBases: ["https://resolver.test"],
      plcBase: "https://plc.test",
      fetchImpl: vi.fn(),
      storage: memoryStorage(),
    });
    const oAuth = new OAuthLogin({
      authProvider: {
        oAuthSession: null,
        oAuthRestore: vi.fn(),
        startOAuthLogin: vi.fn(),
        logout: vi.fn(),
        invalidateSession: vi.fn(),
      },
    });
    expect(DEMO_METHOD_IDS).toEqual({
      oAuth: oAuth.id,
      appPassword: appPassword.id,
    });
  });
});

describe("showOnlyHeader", () => {
  it("shows one outcome header and hides the others", () => {
    showOnlyHeader(document, DEMO_HEADER_IDS.failure);
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.failure);
    showOnlyHeader(document, DEMO_HEADER_IDS.success);
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.success);
  });

  it("skips headers missing from the page", () => {
    document.getElementById(DEMO_HEADER_IDS.logout).remove();
    expect(() =>
      showOnlyHeader(document, DEMO_HEADER_IDS.logout),
    ).not.toThrow();
  });
});

describe("isInvalidUserInfoError", () => {
  it("recognises an unknown handle, a wrong password and an empty field", () => {
    expect(isInvalidUserInfoError(new OAuthResolverError("unknown"))).toBe(
      true,
    );
    expect(isInvalidUserInfoError({ status: 401 })).toBe(true);
    expect(
      isInvalidUserInfoError(
        new TypeError(APP_PASSWORD_CREDENTIALS_REQUIRED_MESSAGE),
      ),
    ).toBe(true);
  });

  it("treats anything else as a failed login", () => {
    expect(isInvalidUserInfoError(new TypeError("offline"))).toBe(false);
    expect(isInvalidUserInfoError({ status: 500 })).toBe(false);
    expect(isInvalidUserInfoError(null)).toBe(false);
  });
});

describe("reportRestoreSummary", () => {
  it("shows a failed or cancelled login from the sign-in page", () => {
    const loginMethods = fakeLoginMethods([]);
    reportRestoreSummary(
      document,
      { ...NOTHING_RESTORED, cancelled: true },
      loginMethods,
    );
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.failure);
    showOnlyHeader(document, null);
    reportRestoreSummary(
      document,
      { ...NOTHING_RESTORED, loginFailures: [new Error("server_error")] },
      loginMethods,
    );
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.failure);
  });

  it("shows a restored session, and logs methods that could not start", () => {
    const method = fakeMethod("oauth");
    method.loggedIn = true;
    const offline = new TypeError("offline");
    reportRestoreSummary(
      document,
      {
        ...NOTHING_RESTORED,
        unavailable: [{ methodId: "app-password", error: offline }],
      },
      fakeLoginMethods([method]),
    );
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.success);
    expect(console.warn).toHaveBeenCalledWith(
      'Login method "app-password" is unavailable:',
      offline,
    );
  });

  it("shows nothing when nothing was restored", () => {
    reportRestoreSummary(document, NOTHING_RESTORED, fakeLoginMethods([]));
    expect(shownHeaderId()).toBeNull();
  });
});

describe("logInAndReport", () => {
  it("logs in with the chosen method and shows success", async () => {
    const appPassword = fakeMethod("app-password");
    const loginMethods = fakeLoginMethods([fakeMethod("oauth"), appPassword]);
    const credentials = { handle: "demo.test", password: "pw" };
    await logInAndReport({
      pageDocument: document,
      loginMethods,
      methodId: "app-password",
      credentials,
    });
    expect(appPassword.login).toHaveBeenCalledWith(credentials);
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.success);
  });

  it("does nothing while someone is already logged in", async () => {
    const oAuth = fakeMethod("oauth");
    oAuth.loggedIn = true;
    const appPassword = fakeMethod("app-password");
    await logInAndReport({
      pageDocument: document,
      loginMethods: fakeLoginMethods([oAuth, appPassword]),
      methodId: "app-password",
      credentials: {},
    });
    expect(appPassword.login).not.toHaveBeenCalled();
  });

  it("shows invalid user info for a wrong password, and a failure otherwise", async () => {
    const wrongPassword = fakeMethod("app-password", async () => {
      throw Object.assign(new Error("Invalid password"), { status: 401 });
    });
    await logInAndReport({
      pageDocument: document,
      loginMethods: fakeLoginMethods([wrongPassword]),
      methodId: "app-password",
      credentials: {},
    });
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.invalidUser);
    const offline = fakeMethod("oauth", async () => {
      throw new TypeError("offline");
    });
    await logInAndReport({
      pageDocument: document,
      loginMethods: fakeLoginMethods([offline]),
      methodId: "oauth",
      credentials: {},
    });
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.failure);
    expect(console.error).toHaveBeenCalledTimes(2);
  });

  it("shows nothing while an OAuth login leaves the page", async () => {
    const oAuth = fakeMethod("oauth");
    oAuth.login = vi.fn(async () => {});
    await logInAndReport({
      pageDocument: document,
      loginMethods: fakeLoginMethods([oAuth]),
      methodId: "oauth",
      credentials: { handle: "demo.test" },
    });
    expect(shownHeaderId()).toBeNull();
  });

  it("refuses an unknown method", async () => {
    await expect(
      logInAndReport({
        pageDocument: document,
        loginMethods: fakeLoginMethods([]),
        methodId: "invite",
        credentials: {},
      }),
    ).rejects.toThrow('Unknown login method "invite"');
  });
});

describe("logOutAndReport and logSessionState", () => {
  it("logs out and shows the logged-out header", async () => {
    const method = fakeMethod("oauth");
    method.loggedIn = true;
    const loginMethods = fakeLoginMethods([method]);
    await logOutAndReport(document, loginMethods);
    expect(loginMethods.logout).toHaveBeenCalledTimes(1);
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.logout);
  });

  it("logs whether someone is logged in, and as whom", () => {
    const method = fakeMethod("oauth");
    logSessionState(fakeLoginMethods([method]));
    expect(console.log).toHaveBeenLastCalledWith("Session valid: false");
    method.loggedIn = true;
    method.did = ACCOUNT_DID;
    logSessionState(fakeLoginMethods([method]));
    expect(console.log).toHaveBeenLastCalledWith(`Session: ${ACCOUNT_DID}`);
  });
});

describe("readTypedCredentials and connectDemoButtons", () => {
  /** Type into one of the demo's inputs. */
  const type = (inputId, value) => {
    document.getElementById(inputId).value = value;
  };

  it("reads the handle and the app password", () => {
    type(DEMO_CONTROL_IDS.handleInput, "demo.test");
    type(DEMO_CONTROL_IDS.passwordInput, "pw");
    expect(readTypedCredentials(document)).toEqual({
      handle: "demo.test",
      password: "pw",
    });
    document.getElementById(DEMO_CONTROL_IDS.passwordInput).remove();
    expect(readTypedCredentials(document).password).toBe("");
  });

  it("logs in by OAuth with the handle only, by app password with both, and out", async () => {
    const oAuth = fakeMethod("oauth");
    const appPassword = fakeMethod("app-password");
    const loginMethods = fakeLoginMethods([oAuth, appPassword]);
    connectDemoButtons(document, loginMethods);
    type(DEMO_CONTROL_IDS.handleInput, "demo.test");
    type(DEMO_CONTROL_IDS.passwordInput, "pw");

    await document.getElementById(DEMO_CONTROL_IDS.oAuthButton).onclick();
    expect(oAuth.login).toHaveBeenCalledWith({ handle: "demo.test" });
    await document.getElementById(DEMO_CONTROL_IDS.logoutButton).onclick();
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.logout);
    await document.getElementById(DEMO_CONTROL_IDS.passwordButton).onclick();
    expect(appPassword.login).toHaveBeenCalledWith({
      handle: "demo.test",
      password: "pw",
    });
    expect(console.log).toHaveBeenLastCalledWith(`Session: ${ACCOUNT_DID}`);
  });
});

describe("runLoginDemo", () => {
  it("restores, reports and connects the buttons", async () => {
    const method = fakeMethod("oauth");
    method.loggedIn = true;
    const loginMethods = fakeLoginMethods([method]);
    await runLoginDemo({ pageDocument: document, loginMethods });
    expect(loginMethods.restoreAll).toHaveBeenCalledTimes(1);
    expect(shownHeaderId()).toBe(DEMO_HEADER_IDS.success);
    expect(
      document.getElementById(DEMO_CONTROL_IDS.logoutButton).onclick,
    ).toBeTypeOf("function");
  });

  it("refuses to start without the page or the login methods", async () => {
    await expect(runLoginDemo()).rejects.toThrow(TypeError);
    await expect(
      runLoginDemo({ pageDocument: document, loginMethods: {} }),
    ).rejects.toThrow(TypeError);
  });
});
