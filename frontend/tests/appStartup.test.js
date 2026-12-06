/**
 * src/appStartup.js: the startup sequence's three paths (no saved login, a saved-login
 * trace, the return from the Bluesky sign-in page) and its steps, driven with a fake
 * app. The whole app booting through these paths is in app.test.js.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOGIN_CODE_MAX_WAIT_MS,
  SERVICE_WORKER_URL,
  detectStartupConditions,
  followLoginReturnRoute,
  loadServerConfig,
  registerServiceWorker,
  restoreLogins,
  runStartup,
} from "../src/appStartup.js";
import { LOGIN_FAILED_MESSAGE } from "../src/login/loginSetup.js";
import { memoryStorage } from "./helpers.js";

/** The route a restored login started from, in the fakes below. */
const RETURN_ROUTE = "#/subscriptions";

const flush = () => new Promise((resolveFlush) => setTimeout(resolveFlush, 0));

/** A restoreAll summary with nothing to report. */
const quietRestoreSummary = (returnTo = null) => ({
  cancelled: false,
  loginFailures: [],
  unavailable: [],
  returnTo,
});

/**
 * A promise with its resolve function, to finish a fake request when the test says so.
 * @returns {{promise: Promise<void>, resolve: () => void}} - the promise and its resolve
 */
function controlledPromise() {
  let resolve;
  const promise = new Promise((resolvePromise) => (resolve = resolvePromise));
  return { promise, resolve };
}

/**
 * A fake app as buildApp returns it, recording what startup does, in order.
 * @param {{firstEventsLoad?: Promise<void>, returnTo?: string|null}} [options] - the
 *   events load to hand out, and the route the restored login started from
 * @returns {{app: object, steps: string[]}} - the app and the steps it saw
 */
function fakeApp({
  firstEventsLoad = Promise.resolve(),
  returnTo = null,
} = {}) {
  const steps = [];
  const record = (step, result) => () => {
    steps.push(step);
    return result;
  };
  const app = {
    services: {
      api: { config: vi.fn(async () => ({ data: { devMode: false } })) },
      store: { set: vi.fn() },
      writers: { enableDemoMode: vi.fn() },
      toast: vi.fn(),
      router: { start: vi.fn(record("router started")) },
      events: {
        loadFacets: vi.fn(async () => {}),
        loadEvents: vi.fn(record("events loading", firstEventsLoad)),
      },
      loginMethods: {
        restoreAll: vi.fn(
          record(
            "logins restored",
            Promise.resolve(quietRestoreSummary(returnTo)),
          ),
        ),
      },
    },
    subscriptionServices: { subscribing: { reload: vi.fn(async () => {}) } },
    header: { render: vi.fn(record("header drawn")) },
    render: vi.fn(record("page drawn")),
    routeLayout: { apply: vi.fn() },
    detail: { preload: vi.fn(async () => {}) },
  };
  return { app, steps };
}

beforeEach(() => {
  history.replaceState(null, "", "/");
  vi.stubGlobal("navigator", {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

describe("runStartup without a saved login", () => {
  it("draws the page, starts the router and never loads the login code", async () => {
    const { app, steps } = fakeApp();
    await runStartup(app, {
      routerWaitsForLogin: false,
      restoreAtStartup: false,
    });
    expect(steps.slice(0, 3)).toEqual([
      "page drawn",
      "router started",
      "events loading",
    ]);
    expect(app.services.loginMethods.restoreAll).not.toHaveBeenCalled();
    expect(app.services.api.config).toHaveBeenCalledOnce();
    expect(app.header.render).toHaveBeenCalledOnce();
    expect(app.services.router.start).toHaveBeenCalledOnce();
    expect(app.services.router.start).toHaveBeenCalledWith(
      app.routeLayout.apply,
    );
    expect(app.subscriptionServices.subscribing.reload).toHaveBeenCalledOnce();
    expect(app.detail.preload).toHaveBeenCalledOnce();
  });

  it("reads the server config without waiting for the first events", async () => {
    const firstEvents = controlledPromise();
    const { app } = fakeApp({ firstEventsLoad: firstEvents.promise });
    const startup = runStartup(app, {
      routerWaitsForLogin: false,
      restoreAtStartup: false,
    });
    await flush();
    expect(app.services.api.config).toHaveBeenCalledOnce();
    await startup;
  });
});

describe("runStartup with a saved-login trace", () => {
  it("restores the login only once the first events have loaded", async () => {
    const firstEvents = controlledPromise();
    const { app, steps } = fakeApp({ firstEventsLoad: firstEvents.promise });
    const startup = runStartup(app, {
      routerWaitsForLogin: false,
      restoreAtStartup: true,
    });
    await flush();
    expect(app.services.loginMethods.restoreAll).not.toHaveBeenCalled();
    firstEvents.resolve();
    await startup;
    expect(steps).toEqual([
      "page drawn",
      "router started",
      "events loading",
      "logins restored",
      "header drawn",
      "page drawn",
    ]);
  });

  it(`starts restoring after ${LOGIN_CODE_MAX_WAIT_MS} ms when the events are slow`, async () => {
    vi.useFakeTimers();
    const neverLoadingEvents = new Promise(() => {});
    const { app } = fakeApp({ firstEventsLoad: neverLoadingEvents });
    const startup = runStartup(app, {
      routerWaitsForLogin: false,
      restoreAtStartup: true,
    });
    await vi.advanceTimersByTimeAsync(LOGIN_CODE_MAX_WAIT_MS - 1);
    expect(app.services.loginMethods.restoreAll).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await startup;
    expect(app.services.loginMethods.restoreAll).toHaveBeenCalledOnce();
  });

  it("shows the route the restored login started from, the router already running", async () => {
    const { app } = fakeApp({ returnTo: RETURN_ROUTE });
    await runStartup(app, {
      routerWaitsForLogin: false,
      restoreAtStartup: true,
    });
    expect(location.hash).toBe(RETURN_ROUTE);
    expect(app.routeLayout.apply).toHaveBeenCalledWith({
      view: "subscriptions",
    });
  });
});

describe("runStartup back from the Bluesky sign-in page", () => {
  it("restores the login at once and starts the router only afterwards", async () => {
    const firstEvents = controlledPromise();
    const { app, steps } = fakeApp({
      firstEventsLoad: firstEvents.promise,
      returnTo: RETURN_ROUTE,
    });
    await runStartup(app, {
      routerWaitsForLogin: true,
      restoreAtStartup: true,
    });
    expect(steps).toEqual([
      "page drawn",
      "events loading",
      "logins restored",
      "header drawn",
      "page drawn",
      "router started",
    ]);
    // The router reads the rewritten URL itself when it starts.
    expect(location.hash).toBe(RETURN_ROUTE);
    expect(app.routeLayout.apply).not.toHaveBeenCalled();
    firstEvents.resolve();
  });
});

describe("detectStartupConditions", () => {
  it("finds neither a sign-in return nor a saved login on a plain first visit", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    expect(detectStartupConditions()).toEqual({
      routerWaitsForLogin: false,
      restoreAtStartup: false,
    });
  });

  it("recognises the return from the Bluesky sign-in page", () => {
    history.replaceState(null, "", "/#state=from-login&code=abc");
    expect(detectStartupConditions()).toEqual({
      routerWaitsForLogin: true,
      restoreAtStartup: true,
    });
  });
});

describe("loadServerConfig", () => {
  it("stores the server config and turns demo posting on in dev mode", async () => {
    const services = {
      api: {
        config: vi.fn(async () => ({ data: { devMode: true } })),
        postDevRecord: vi.fn(async () => ({ ok: true })),
      },
      store: { set: vi.fn() },
      writers: { enableDemoMode: vi.fn() },
    };
    vi.stubGlobal("localStorage", memoryStorage());
    await loadServerConfig(services);
    expect(services.store.set).toHaveBeenCalledWith({
      config: { devMode: true },
    });
    expect(services.writers.enableDemoMode).toHaveBeenCalledOnce();
    expect(services.writers.enableDemoMode.mock.calls[0][0]).toHaveProperty(
      "createEvent",
    );
  });

  it("keeps the app read-only outside dev mode, or when the config is empty", async () => {
    for (const data of [{ devMode: false }, null]) {
      const services = {
        api: { config: vi.fn(async () => ({ data })) },
        store: { set: vi.fn() },
        writers: { enableDemoMode: vi.fn() },
      };
      await loadServerConfig(services);
      expect(services.store.set).toHaveBeenCalledWith({ config: data });
      expect(services.writers.enableDemoMode).not.toHaveBeenCalled();
    }
  });

  it("stays read-only, without throwing, when the config cannot be read", async () => {
    const services = {
      api: { config: vi.fn(async () => Promise.reject(new Error("offline"))) },
      store: { set: vi.fn() },
      writers: { enableDemoMode: vi.fn() },
    };
    await expect(loadServerConfig(services)).resolves.toBeUndefined();
    expect(services.store.set).not.toHaveBeenCalled();
  });
});

describe("restoreLogins", () => {
  it("reports failed logins and returns the route the login started from", async () => {
    const toast = vi.fn();
    const loginMethods = {
      restoreAll: async () => ({
        ...quietRestoreSummary(RETURN_ROUTE),
        loginFailures: [{ methodId: "oauth", error: new Error("refused") }],
      }),
    };
    await expect(restoreLogins({ loginMethods, toast })).resolves.toBe(
      RETURN_ROUTE,
    );
    expect(toast).toHaveBeenCalledWith(LOGIN_FAILED_MESSAGE, { kind: "error" });
  });

  it("leaves the user logged out when the login code cannot load", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const loginMethods = {
      restoreAll: async () => Promise.reject(new Error("offline")),
    };
    await expect(
      restoreLogins({ loginMethods, toast: vi.fn() }),
    ).resolves.toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe("followLoginReturnRoute", () => {
  it("only rewrites the URL while the router has not started", () => {
    const routeLayout = { apply: vi.fn() };
    followLoginReturnRoute(RETURN_ROUTE, { routerStarted: false, routeLayout });
    expect(location.hash).toBe(RETURN_ROUTE);
    expect(routeLayout.apply).not.toHaveBeenCalled();
  });

  it("shows the new route once the router runs", () => {
    const routeLayout = { apply: vi.fn() };
    followLoginReturnRoute(RETURN_ROUTE, { routerStarted: true, routeLayout });
    expect(routeLayout.apply).toHaveBeenCalledWith({ view: "subscriptions" });
  });

  it("does nothing without a route, or when the route is already shown", () => {
    const routeLayout = { apply: vi.fn() };
    followLoginReturnRoute(null, { routerStarted: true, routeLayout });
    history.replaceState(null, "", `/${RETURN_ROUTE}`);
    followLoginReturnRoute(RETURN_ROUTE, { routerStarted: true, routeLayout });
    expect(routeLayout.apply).not.toHaveBeenCalled();
  });
});

describe("registerServiceWorker", () => {
  it("registers the worker without HTTP caching and asks it to update", async () => {
    const registration = { update: vi.fn() };
    const serviceWorkerContainer = {
      register: vi.fn(async () => registration),
    };
    registerServiceWorker(serviceWorkerContainer);
    await flush();
    expect(serviceWorkerContainer.register).toHaveBeenCalledWith(
      SERVICE_WORKER_URL,
      { updateViaCache: "none" },
    );
    expect(registration.update).toHaveBeenCalledOnce();
  });

  it("ignores a failed registration, and browsers without service workers", async () => {
    const serviceWorkerContainer = {
      register: vi.fn(async () => Promise.reject(new Error("blocked"))),
    };
    expect(() => registerServiceWorker(serviceWorkerContainer)).not.toThrow();
    await flush();
    expect(() => registerServiceWorker(undefined)).not.toThrow();
  });

  it("settles without rejecting when registration or the update fails", async () => {
    const blocked = {
      register: vi.fn(async () => Promise.reject(new Error("blocked"))),
    };
    await expect(registerServiceWorker(blocked)).resolves.toBeUndefined();
    const failingUpdate = {
      register: vi.fn(async () => ({
        update: vi.fn(async () => Promise.reject(new Error("offline"))),
      })),
    };
    await expect(registerServiceWorker(failingUpdate)).resolves.toBeUndefined();
    await expect(registerServiceWorker(undefined)).resolves.toBeUndefined();
  });
});
