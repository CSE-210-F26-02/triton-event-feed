/**
 * The LoginMethod interface (src/login/loginMethod.js), its two implementations and the
 * LoginMethods registry.
 *
 * The "contract" suite runs the same checks against every implementation, so a new
 * login method only has to be added to IMPLEMENTATIONS to be held to the interface.
 */
import { describe, expect, it, vi } from "vitest";
import { recordWriterFor } from "../src/records/accountWriter.js";
import { AppPasswordLogin } from "../src/login/appPasswordLogin.js";
import {
  LoginMethod,
  NOTHING_TO_RESTORE,
  SESSION_EXPIRED_ERROR,
  sessionExpiredError,
} from "../src/login/loginMethod.js";
import { LoginMethods } from "../src/login/loginMethods.js";
import { OAuthLogin } from "../src/login/oauthLogin.js";
import { NOT_LOGGED_IN_MESSAGE } from "../src/login/loginMethod.js";
import { memoryStorage } from "./helpers.js";

const ABSTRACT_GETTERS = ["id", "form", "loggedIn", "did", "handle"];
const RECORD_OPERATIONS = [
  ["createEvent", [{ name: "Jam" }]],
  ["updateEvent", ["3k", { name: "Jam" }]],
  ["deleteEvent", ["3k"]],
  ["createListener", ["at://did:plc:a/app.communitymap.event/3k", "#jam"]],
  ["createSubscription", [{}]],
  ["deleteSubscription", ["3k"]],
  ["listSubscriptions", []],
];

/** A logged-out OAuth provider stand-in, enough for OAuthLogin's contract. */
const loggedOutAuthProvider = () => ({
  oAuthSession: null,
  lastLoginFailure: null,
  returnTo: null,
  oAuthInit: vi.fn(async () => false),
  oAuthRestore: vi.fn(async () => ({
    loggedIn: false,
    loginFailure: null,
    returnTo: null,
  })),
  startOAuthLogin: vi.fn(async () => {}),
  logout: vi.fn(async () => {}),
  invalidateSession: vi.fn(),
});

/** Every LoginMethod implementation, built logged out. Add new methods here. */
const IMPLEMENTATIONS = [
  [
    "AppPasswordLogin",
    () =>
      new AppPasswordLogin({
        resolverBases: ["https://resolver.test"],
        plcBase: "https://plc.test",
        fetchImpl: vi.fn(),
        storage: memoryStorage(),
      }),
  ],
  [
    "OAuthLogin",
    () => new OAuthLogin({ authProvider: loggedOutAuthProvider() }),
  ],
];

/**
 * A minimal login method that only provides a transport, to test the base class.
 * @returns {LoginMethod & {sent: object[]}}
 */
function transportOnlyMethod() {
  class TransportOnly extends LoginMethod {
    sent = [];
    get did() {
      return "did:plc:transportonly";
    }
    async postXrpc(xrpcMethod, body) {
      this.sent.push({ xrpcMethod, body });
      return { uri: "at://did:plc:transportonly/x/3k", cid: "bafy" };
    }
    async getXrpc(xrpcMethod, params) {
      this.sent.push({ xrpcMethod, params: String(params) });
      return { records: [] };
    }
  }
  return new TransportOnly();
}

describe("LoginMethod (the interface)", () => {
  it("is abstract", () => {
    expect(() => new LoginMethod()).toThrow(TypeError);
  });

  it("refuses an onSessionExpired hook that is not a function", () => {
    class Minimal extends LoginMethod {}
    expect(() => new Minimal({ onSessionExpired: "toast" })).toThrow(
      "onSessionExpired must be a function",
    );
    expect(new Minimal().onSessionExpired).toBeTypeOf("function");
  });

  it("owns the not-logged-in message the record operations throw", () => {
    expect(NOT_LOGGED_IN_MESSAGE).toBe("Not logged in");
  });

  it("names every member a subclass forgot to implement", async () => {
    class Incomplete extends LoginMethod {}
    const method = new Incomplete();
    for (const getter of ABSTRACT_GETTERS)
      expect(() => method[getter]).toThrow(
        `Incomplete must implement ${getter}`,
      );
    await expect(method.login({})).rejects.toThrow(
      "Incomplete must implement login",
    );
    await expect(method.logout()).rejects.toThrow(
      "Incomplete must implement logout",
    );
  });

  it("builds every record operation on the subclass's transport", async () => {
    const method = transportOnlyMethod();
    await recordWriterFor(method).createEvent({ name: "Jam" });
    await recordWriterFor(method).listSubscriptions();
    expect(method.sent[0]).toMatchObject({
      xrpcMethod: "com.atproto.repo.createRecord",
      body: { repo: "did:plc:transportonly" },
    });
    expect(method.sent[1].xrpcMethod).toBe("com.atproto.repo.listRecords");
  });

  it("sends authenticated reads through getXrpc unless a method overrides it", async () => {
    const method = transportOnlyMethod();
    const params = new URLSearchParams({ aud: "did:web:backend.test" });
    await expect(
      method.getAuthenticatedXrpc("com.atproto.server.getServiceAuth", params),
    ).resolves.toEqual({ records: [] });
    expect(method.sent).toEqual([
      {
        xrpcMethod: "com.atproto.server.getServiceAuth",
        params: "aud=did%3Aweb%3Abackend.test",
      },
    ]);
  });

  it("gives every method the same session-expired error", () => {
    const error = sessionExpiredError("Gone");
    expect(error.message).toBe("Gone");
    expect(error.error).toBe(SESSION_EXPIRED_ERROR);
  });
});

describe.each(IMPLEMENTATIONS)(
  "%s follows the LoginMethod contract",
  (_name, create) => {
    it("is a LoginMethod with an id", () => {
      const method = create();
      expect(method).toBeInstanceOf(LoginMethod);
      expect(typeof method.id).toBe("string");
      expect(method.id).not.toBe("");
    });

    it("describes a complete login form", () => {
      const { form } = create();
      for (const key of [
        "tabLabel",
        "submitLabel",
        "submittingMessage",
        "failurePrefix",
      ])
        expect(typeof form[key], key).toBe("string");
      expect(typeof form.leavesPage).toBe("boolean");
      expect(form.fields.length).toBeGreaterThan(0);
      for (const field of form.fields) {
        expect(typeof field.name).toBe("string");
        expect(typeof field.label).toBe("string");
      }
      const names = form.fields.map((field) => field.name);
      expect(new Set(names).size).toBe(names.length);
    });

    it("starts logged out", () => {
      const method = create();
      expect(method.loggedIn).toBe(false);
      expect(method.did).toBeNull();
      expect(method.handle).toBeNull();
    });

    it("restore() reports a RestoreResult", async () => {
      const result = await create().restore();
      expect(result).toEqual({ ...NOTHING_TO_RESTORE, loggedIn: false });
    });

    it.each(RECORD_OPERATIONS)(
      "%s refuses to run while logged out",
      async (operation, args) => {
        await expect(
          recordWriterFor(create())[operation](...args),
        ).rejects.toThrow(NOT_LOGGED_IN_MESSAGE);
      },
    );

    it("knows nothing about the app's records (they live in records/accountWriter.js)", () => {
      const method = create();
      for (const [operation] of RECORD_OPERATIONS)
        expect(method[operation], operation).toBeUndefined();
    });

    it("getAuthenticatedXrpc refuses to send while logged out", async () => {
      await expect(
        create().getAuthenticatedXrpc(
          "com.atproto.server.getServiceAuth",
          new URLSearchParams(),
        ),
      ).rejects.toThrow(NOT_LOGGED_IN_MESSAGE);
    });

    it("logout() is safe while logged out", async () => {
      await expect(create().logout()).resolves.toBeUndefined();
    });
  },
);

describe("LoginMethods (the registry)", () => {
  /** A fake method whose state and restore result are set by the test. */
  class ScriptedMethod extends LoginMethod {
    constructor(id, { loggedIn = false, restoreResult, restoreError } = {}) {
      super();
      this.scriptedId = id;
      this.isLoggedIn = loggedIn;
      this.restoreResult = restoreResult;
      this.restoreError = restoreError;
      this.logout = vi.fn(async () => {
        this.isLoggedIn = false;
      });
    }
    get id() {
      return this.scriptedId;
    }
    get loggedIn() {
      return this.isLoggedIn;
    }
    async restore() {
      if (this.restoreError) throw this.restoreError;
      return {
        ...NOTHING_TO_RESTORE,
        loggedIn: this.isLoggedIn,
        ...this.restoreResult,
      };
    }
  }

  it("only accepts a non-empty list of LoginMethods with unique ids", () => {
    expect(() => new LoginMethods([])).toThrow(TypeError);
    expect(() => new LoginMethods([{ id: "x" }])).toThrow(TypeError);
    expect(
      () =>
        new LoginMethods([new ScriptedMethod("a"), new ScriptedMethod("a")]),
    ).toThrow('share the id "a"');
  });

  it("knows which method is in use", () => {
    const oauth = new ScriptedMethod("oauth");
    const password = new ScriptedMethod("password", { loggedIn: true });
    const methods = new LoginMethods([oauth, password]);
    expect(methods.active).toBe(password);
    expect(methods.byId("oauth")).toBe(oauth);
    expect(methods.byId("missing")).toBeNull();
    expect(methods.all).toEqual([oauth, password]);
  });

  it("logout() ends only the active method", async () => {
    const oauth = new ScriptedMethod("oauth");
    const password = new ScriptedMethod("password", { loggedIn: true });
    const methods = new LoginMethods([oauth, password]);
    await methods.logout();
    expect(password.logout).toHaveBeenCalledTimes(1);
    expect(oauth.logout).not.toHaveBeenCalled();
    expect(methods.active).toBeNull();
  });

  it("restoreAll() summarises cancellations, failures, unavailable methods and returnTo", async () => {
    const offline = new TypeError("offline");
    const failure = new Error("server_error");
    const methods = new LoginMethods([
      new ScriptedMethod("cancelled", {
        restoreResult: {
          cancelled: true,
          loginFailure: new Error("access_denied"),
        },
      }),
      new ScriptedMethod("failed", {
        restoreResult: { loginFailure: failure, returnTo: "#/subscriptions" },
      }),
      new ScriptedMethod("unavailable", { restoreError: offline }),
    ]);
    await expect(methods.restoreAll()).resolves.toEqual({
      cancelled: true,
      loginFailures: [failure],
      unavailable: [{ methodId: "unavailable", error: offline }],
      returnTo: "#/subscriptions",
    });
  });

  it("takes a third login method without any other change", async () => {
    // e.g. a future "invite code" login: only the class and this list are new.
    class InviteCodeLogin extends ScriptedMethod {
      get form() {
        return {
          tabLabel: "Invite code",
          fields: [{ name: "code", label: "Invite code" }],
          submitLabel: "Join",
          submittingMessage: "Checking…",
          failurePrefix: "Could not join",
          leavesPage: false,
        };
      }
    }
    const invite = new InviteCodeLogin("invite", { loggedIn: true });
    const methods = new LoginMethods([new ScriptedMethod("oauth"), invite]);
    expect(methods.active).toBe(invite);
    expect((await methods.restoreAll()).loginFailures).toEqual([]);
  });
});
