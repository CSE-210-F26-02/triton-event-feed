import { describe, expect, it, vi } from "vitest";
import { PIN_MAP_MESSAGES, createPinMap } from "../src/views/map/pinMap.js";
import { markerOptions } from "../src/views/map/mapMarkers.js";
import { sampleEvent, testConfig } from "./helpers.js";

const TEST_MAP_CONFIG = (await testConfig()).map;

/**
 * A minimal Leaflet stand-in that records the map it draws.
 * @returns {object} - the fake library, with `drawnMap` set once a map is made
 */
function fakeLeaflet() {
  const leaflet = {
    drawnMap: null,
    map: vi.fn((element) => {
      leaflet.drawnMap = {
        element,
        setView: vi.fn(() => leaflet.drawnMap),
        invalidateSize: vi.fn(),
        remove: vi.fn(),
      };
      return leaflet.drawnMap;
    }),
    tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
    marker: vi.fn(() => ({ addTo: vi.fn() })),
  };
  return leaflet;
}

/**
 * A promise and the functions that settle it (to control when Leaflet "loads").
 * @returns {{promise: Promise<any>, resolve: Function, reject: Function}} - the parts
 */
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("createPinMap", () => {
  it("rejects an incomplete map config", () => {
    expect(() =>
      createPinMap(document.createElement("div"), { config: {} }),
    ).toThrow(TypeError);
  });

  it("says so when the event has no map position, without loading Leaflet", async () => {
    const root = document.createElement("div");
    const load = vi.fn();
    await createPinMap(root, { config: TEST_MAP_CONFIG, load }).show(
      sampleEvent({ location: { name: "Somewhere" } }),
    );
    expect(root.textContent).toBe(PIN_MAP_MESSAGES.noPin.text);
    expect(load).not.toHaveBeenCalled();
  });

  it("shows a loading status, then the labelled map with the event's pin", async () => {
    const root = document.createElement("div");
    const leaflet = fakeLeaflet();
    const loading = deferred();
    const pinMap = createPinMap(root, {
      config: TEST_MAP_CONFIG,
      load: () => loading.promise,
    });
    const event = sampleEvent();
    const showing = pinMap.show(event);
    expect(root.querySelector("[role=status]").textContent).toBe(
      PIN_MAP_MESSAGES.loading.text,
    );
    loading.resolve(leaflet);
    await showing;
    const mapElement = root.querySelector(".map");
    expect(mapElement.getAttribute("aria-label")).toBe(
      "Map showing Price Center",
    );
    expect(leaflet.marker).toHaveBeenCalledWith(
      [32.8797, -117.2362],
      markerOptions(event.name),
    );
    pinMap.destroy();
    expect(leaflet.drawnMap.remove).toHaveBeenCalledOnce();
  });

  it("names an unnamed place generically", async () => {
    const root = document.createElement("div");
    const leaflet = fakeLeaflet();
    await createPinMap(root, {
      config: TEST_MAP_CONFIG,
      load: async () => leaflet,
    }).show(sampleEvent({ location: { lat: "32.88", lng: "-117.23" } }));
    expect(root.querySelector(".map").getAttribute("aria-label")).toBe(
      "Map showing the event location",
    );
  });

  it("alerts when Leaflet cannot load", async () => {
    const root = document.createElement("div");
    await createPinMap(root, {
      config: TEST_MAP_CONFIG,
      load: async () => {
        throw new Error("offline");
      },
    }).show(sampleEvent());
    expect(root.querySelector("[role=alert]").textContent).toBe(
      PIN_MAP_MESSAGES.loadFailed.text,
    );
  });

  it("draws nothing and shows no error once destroyed while loading", async () => {
    const root = document.createElement("div");
    const leaflet = fakeLeaflet();
    const succeeding = deferred();
    const succeedingMap = createPinMap(root, {
      config: TEST_MAP_CONFIG,
      load: () => succeeding.promise,
    });
    const showing = succeedingMap.show(sampleEvent());
    succeedingMap.destroy();
    succeeding.resolve(leaflet);
    await showing;
    expect(leaflet.map).not.toHaveBeenCalled();

    const failing = deferred();
    const failingMap = createPinMap(root, {
      config: TEST_MAP_CONFIG,
      load: () => failing.promise,
    });
    const failingShow = failingMap.show(sampleEvent());
    failingMap.destroy();
    failing.reject(new Error("offline"));
    await failingShow;
    expect(root.querySelector("[role=alert]")).toBeNull();
  });

  it("can be destroyed before anything was drawn", () => {
    const pinMap = createPinMap(document.createElement("div"), {
      config: TEST_MAP_CONFIG,
      load: "not a function",
    });
    expect(() => pinMap.destroy()).not.toThrow();
  });
});
