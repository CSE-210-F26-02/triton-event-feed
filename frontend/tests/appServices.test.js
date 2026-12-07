/**
 * src/appServices.js and src/appState.js: the services every view depends on, and the
 * state the store starts with. Booting the whole app on them is in app.test.js.
 */
import { describe, expect, it, vi } from "vitest";
import { createAppSignals, createServices } from "../src/appServices.js";
import { createInitialAppState } from "../src/appState.js";
import { EMPTY_FILTERS } from "../src/events/eventQuery.js";
import { REAL_SERVICES } from "../src/mockMode.js";
import { testConfig } from "./helpers.js";

describe("createInitialAppState", () => {
  it("starts with nothing loaded and every filter at its default", () => {
    const state = createInitialAppState();
    expect(state).toEqual({
      config: null,
      filters: { ...EMPTY_FILTERS },
      events: [],
      cursor: null,
      loading: false,
      stale: false,
      savedAt: null,
      savedListIncomplete: false,
      error: null,
      tags: [],
      groups: [],
      subscribed: new Set(),
      locating: false,
      dateFilter: null,
      online: true,
      mainMapEnabled: true,
    });
  });

  it("starts offline when the browser reports no connection (#30)", () => {
    expect(createInitialAppState({ online: false }).online).toBe(false);
    expect(createInitialAppState({ online: true }).online).toBe(true);
    expect(createInitialAppState({}).online).toBe(true);
  });

  it("returns fresh objects each time, so no two stores share them", () => {
    const first = createInitialAppState();
    const second = createInitialAppState();
    expect(first.filters).not.toBe(second.filters);
    expect(first.events).not.toBe(second.events);
    expect(first.subscribed).not.toBe(second.subscribed);
  });
});

describe("createAppSignals", () => {
  it("creates one separate signal per kind of action", async () => {
    const signals = createAppSignals();
    expect(Object.keys(signals)).toEqual([
      "session",
      "notificationReceived",
      "eventSaved",
      "eventDeleted",
      "groupCreated",
    ]);
    const onSession = vi.fn();
    signals.session.subscribe(onSession);
    await signals.eventSaved.emit({ uri: "at://x" });
    expect(onSession).not.toHaveBeenCalled();
  });
});

describe("createServices", () => {
  it("builds every service, the store holding the initial state", async () => {
    document.body.innerHTML = '<div id="toasts"></div>';
    const services = createServices({
      appConfig: await testConfig(),
      mockSetup: REAL_SERVICES,
    });
    expect(Object.keys(services).sort()).toEqual([
      "api",
      "appConfig",
      "atproto",
      "connectionGuard",
      "events",
      "geo",
      "loginMethods",
      "router",
      "signals",
      "store",
      "toast",
      "writers",
    ]);
    expect(services.store.get()).toEqual(createInitialAppState());
    expect(services.loginMethods.active).toBeNull();
  });

  it("starts the store offline when the browser has no connection (#30)", async () => {
    document.body.innerHTML = '<div id="toasts"></div>';
    const services = createServices({
      appConfig: await testConfig(),
      mockSetup: REAL_SERVICES,
      pageNavigator: { onLine: false },
    });
    expect(services.store.get().online).toBe(false);
    expect(services.connectionGuard.allows("postEvent")).toBe(false);
    expect(document.querySelector("#toasts").textContent).toMatch(
      /needs a connection/,
    );
    // Public account lookups (the header's avatar) use the configured services.
    expect(services.atproto.resolverBases).toEqual(
      services.appConfig.atproto.resolverBases,
    );
    expect(services.atproto.plcBase).toBe(services.appConfig.atproto.plcBase);
    expect(services.atproto.fetchImpl).toBeTypeOf("function");
  });

  it("refuses to build without the config or the ?mock setup", async () => {
    const appConfig = await testConfig();
    expect(() => createServices({ mockSetup: REAL_SERVICES })).toThrow(
      "createServices needs appConfig and mockSetup",
    );
    expect(() => createServices({ appConfig })).toThrow(
      "createServices needs appConfig and mockSetup",
    );
  });
});
