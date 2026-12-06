import { describe, expect, it, vi } from "vitest";
import { SORT_OPTIONS, createFilterBar } from "../src/views/filterBar.js";
import {
  MAP_LOADING_MESSAGE,
  MAP_ON_SCREEN_ROOT_MARGIN,
  MAP_WAITING_MESSAGE,
  createMapView,
  whenOnScreen,
} from "../src/views/map/mapView.js";
import {
  assertMapConfig,
  loadLeaflet,
} from "../src/views/map/leafletLoader.js";
import {
  buildMarkers,
  clusterIcon,
  createMarkerLayer,
} from "../src/views/map/mapMarkers.js";
import { createPinMap } from "../src/views/map/pinMap.js";
import { createGeo } from "../src/geo.js";
import { sampleEvent, testConfig } from "./helpers.js";

/** Map settings from the shared test env (what frontend/.env provides in the app). */
const TEST_MAP_CONFIG = (await testConfig()).map;

describe("mapView.buildMarkers", () => {
  it("keeps only events with valid coordinates", () => {
    const delayMs = buildMarkers(
      [sampleEvent(), sampleEvent({ uri: "x", location: { name: "No pin" } })],
      { timeZone: "UTC", locale: "en-US" },
    );
    expect(delayMs).toEqual([
      {
        uri: sampleEvent().uri,
        lat: 32.8797,
        lng: -117.2362,
        title: "Taco Tuesday",
        subtitle: "7:00 PM – 9:00 PM · Price Center",
      },
    ]);
  });

  it("tile provider is configurable", async () => {
    const leaflet = fakeLeaflet();
    globalThis.L = leaflet;
    const root = document.createElement("div");
    const view = createMapView(root, {
      config: {
        ...TEST_MAP_CONFIG,
        tileUrl: "https://tiles.example/{z}/{x}/{y}.pbf",
      },
      load: async () => leaflet,
    });
    await view.show([sampleEvent()]);
    expect(leaflet.tileLayer).toHaveBeenCalledWith(
      "https://tiles.example/{z}/{x}/{y}.pbf",
      expect.objectContaining({
        maxZoom: TEST_MAP_CONFIG.maxZoom,
        attribution: TEST_MAP_CONFIG.attribution,
        detectRetina: true, // sharp tiles on phones
      }),
    );
    expect(leaflet.marker).toHaveBeenCalledTimes(1);
    delete globalThis.L;
  });

  it("shows an error when Leaflet fails to load", async () => {
    const root = document.createElement("div");
    await createMapView(root, {
      config: TEST_MAP_CONFIG,
      load: async () => {
        throw new Error("x");
      },
    }).show([]);
    expect(root.querySelector("[role=alert]")).not.toBeNull();
  });

  it("initializes once and uses the latest events while the map loads", async () => {
    const leaflet = fakeLeaflet();
    let finishLoading;
    const load = vi.fn(
      () =>
        new Promise((resolve) => {
          finishLoading = resolve;
        }),
    );
    const view = createMapView(document.createElement("div"), {
      config: TEST_MAP_CONFIG,
      load,
    });
    const firstShow = view.show([sampleEvent()]);
    const latest = view.show([
      sampleEvent({
        name: "Updated event",
        location: { lat: 32.88, lng: -117.23 },
      }),
    ]);
    // Leaflet starts loading once the map is on screen (at once here: no observer).
    await vi.waitFor(() => expect(load).toHaveBeenCalled());
    finishLoading(leaflet);
    await Promise.all([firstShow, latest]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(leaflet.map).toHaveBeenCalledTimes(1);
    expect(leaflet.marker).toHaveBeenCalledTimes(1);
    expect(leaflet.marker).toHaveBeenCalledWith(
      [32.88, -117.23],
      expect.objectContaining({
        title: "Updated event",
        // Screen readers hear the event, not "Marker".
        alt: expect.stringMatching(/^Map pin: Updated event, /),
        icon: expect.objectContaining({ className: "event-map-pin" }),
      }),
    );
  });
});

describe("mapView marker clustering (no overlapping pins)", () => {
  /** A fake Leaflet that also has the clustering plugin's markerClusterGroup. */
  function leafletWithClustering() {
    const leaflet = fakeLeaflet();
    const clusterLayer = leaflet.layerGroup();
    leaflet.layerGroup.mockClear();
    leaflet.markerClusterGroup = vi.fn(() => clusterLayer);
    leaflet.divIcon = vi.fn((options) => options);
    leaflet.point = vi.fn((width, height) => ({ width, height }));
    return leaflet;
  }

  it("puts the main map's pins in a clustering layer when the plugin is there", async () => {
    const leaflet = leafletWithClustering();
    const loadClustering = vi.fn();
    await createMapView(document.createElement("div"), {
      config: TEST_MAP_CONFIG,
      load: async () => leaflet,
      loadClustering,
    }).show([sampleEvent()]);
    expect(loadClustering).not.toHaveBeenCalled(); // already loaded
    expect(leaflet.markerClusterGroup).toHaveBeenCalledWith(
      expect.objectContaining({
        maxClusterRadius: expect.any(Number),
        showCoverageOnHover: false,
      }),
    );
    expect(leaflet.layerGroup).not.toHaveBeenCalled();
  });

  it("loads the plugin after Leaflet, and falls back to plain pins if it fails", async () => {
    const leaflet = fakeLeaflet();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const loadClustering = vi.fn(async () => {
      throw new Error("offline");
    });
    await createMapView(document.createElement("div"), {
      config: TEST_MAP_CONFIG,
      load: async () => leaflet,
      loadClustering,
    }).show([sampleEvent()]);
    expect(loadClustering).toHaveBeenCalledOnce();
    expect(leaflet.layerGroup).toHaveBeenCalledOnce();
    expect(leaflet.marker).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("rebuilds pins only when they change, but always re-measures the map", async () => {
    const leaflet = leafletWithClustering();
    const clusterLayer = leaflet.markerClusterGroup();
    clusterLayer.addLayers = vi.fn();
    clusterLayer.clearLayers = vi.fn();
    const invalidateSize = vi.fn();
    leaflet.map = vi.fn(() => ({
      setView() {
        return this;
      },
      invalidateSize,
      getSize: () => ({ x: 800, y: 600 }),
      fitBounds() {},
    }));
    const view = createMapView(document.createElement("div"), {
      config: TEST_MAP_CONFIG,
      load: async () => leaflet,
      loadClustering: vi.fn(),
    });
    await view.show([sampleEvent()]);
    await view.show([sampleEvent()]); // the same events: nothing to redraw
    expect(clusterLayer.addLayers).toHaveBeenCalledOnce();
    expect(clusterLayer.addLayers.mock.calls[0][0]).toHaveLength(1); // in bulk
    expect(invalidateSize).toHaveBeenCalledTimes(2);
    await view.show([sampleEvent({ name: "Renamed" })]);
    expect(clusterLayer.clearLayers).toHaveBeenCalledTimes(2);
    expect(clusterLayer.addLayers).toHaveBeenCalledTimes(2);
  });

  it("flies to an open event's red pin, and back to all the pins, keeping it red (#13)", async () => {
    const leaflet = fakeLeaflet();
    const icons = new Map();
    leaflet.marker = vi.fn((position, options) => {
      const pin = {
        on: () => pin,
        getLatLng: () => position,
        getElement: () => null,
        setIcon: (icon) => icons.set(pin, icon.className),
        setZIndexOffset: vi.fn(),
        options,
      };
      icons.set(pin, options.icon.className);
      return pin;
    });
    const map = {
      setView: vi.fn(() => map),
      invalidateSize: vi.fn(),
      getSize: () => ({ x: 800, y: 600 }),
      fitBounds: vi.fn(),
      flyTo: vi.fn(),
      flyToBounds: vi.fn(),
      getZoom: () => 15,
    };
    leaflet.map = vi.fn(() => map);
    const view = createMapView(document.createElement("div"), {
      config: TEST_MAP_CONFIG,
      load: async () => leaflet,
      loadClustering: vi.fn().mockResolvedValue(),
    });
    const event = sampleEvent();
    // Opened before the map loaded (a shared link): it flies there once loaded.
    view.focusEvent(event.uri);
    await view.show([event]);
    expect([...icons.values()]).toEqual([
      "event-map-pin event-map-pin--selected",
    ]);
    expect(map.fitBounds).not.toHaveBeenCalled();
    expect(map.flyTo).toHaveBeenCalledWith(
      [32.8797, -117.2362],
      Math.min(18, TEST_MAP_CONFIG.maxZoom),
      expect.any(Object),
    );
    view.restoreOverview();
    // The pin stays red after Back, marking the event just looked at.
    expect([...icons.values()]).toEqual([
      "event-map-pin event-map-pin--selected",
    ]);
    expect(map.flyToBounds).toHaveBeenCalledWith(
      [[32.8797, -117.2362]],
      expect.objectContaining({
        paddingTopLeft: [37, 54],
        paddingBottomRight: [37, 26],
      }),
    );
  });

  it("zooms in, then fans out the cluster, to show the open event's pin once the flight lands", async () => {
    const leaflet = leafletWithClustering();
    const clusterLayer = leaflet.markerClusterGroup();
    clusterLayer.addLayers = vi.fn();
    const cluster = { spiderfy: vi.fn() };
    clusterLayer.getVisibleParent = vi.fn(() => cluster);
    let moveEnds = [];
    let zoom = 15;
    const map = {
      setView: vi.fn(() => map),
      invalidateSize: vi.fn(),
      getSize: () => ({ x: 800, y: 600 }),
      fitBounds: vi.fn(),
      flyTo: vi.fn(),
      once: vi.fn((_name, handler) => moveEnds.push(handler)),
      getZoom: () => zoom,
      getMaxZoom: () => 19,
    };
    const endMove = () => {
      const handlers = moveEnds;
      moveEnds = [];
      for (const handler of handlers) handler();
    };
    leaflet.map = vi.fn(() => map);
    const view = createMapView(document.createElement("div"), {
      config: { ...TEST_MAP_CONFIG, maxZoom: 19 },
      load: async () => leaflet,
      loadClustering: vi.fn(),
    });
    const first = sampleEvent();
    const second = sampleEvent({ uri: `${first.uri}2`, name: "Second" });
    await view.show([first, second]);
    view.focusEvent(first.uri);
    view.focusEvent(second.uri); // another event opened during the first flight
    endMove(); // a move that ended before the flights landed
    expect(clusterLayer.getVisibleParent).not.toHaveBeenCalled();
    zoom = map.flyTo.mock.lastCall[1];
    expect(zoom).toBe(18);
    endMove(); // the flight landed, but the pin is still in a cluster
    const secondPin = leaflet.marker.mock.results[1].value;
    expect(clusterLayer.getVisibleParent).toHaveBeenCalledWith(secondPin);
    expect(map.flyTo).toHaveBeenLastCalledWith(
      secondPin.getLatLng(),
      19,
      expect.any(Object),
    );
    expect(cluster.spiderfy).not.toHaveBeenCalled();
    zoom = 19;
    endMove(); // at the closest zoom: the cluster fans out
    expect(cluster.spiderfy).toHaveBeenCalledOnce();
  });

  it("jumps instead of flying when the user asks for less motion", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const leaflet = fakeLeaflet();
    const map = {
      setView: vi.fn(() => map),
      invalidateSize: vi.fn(),
      getSize: () => ({ x: 800, y: 600 }),
      fitBounds: vi.fn(),
      flyTo: vi.fn(),
      flyToBounds: vi.fn(),
      getZoom: () => 15,
    };
    leaflet.map = vi.fn(() => map);
    const view = createMapView(document.createElement("div"), {
      config: TEST_MAP_CONFIG,
      load: async () => leaflet,
      loadClustering: vi.fn().mockResolvedValue(),
    });
    await view.show([sampleEvent()]);
    view.focusEvent(sampleEvent().uri);
    view.restoreOverview();
    expect(map.flyTo).not.toHaveBeenCalled();
    expect(map.flyToBounds).not.toHaveBeenCalled();
    expect(map.setView).toHaveBeenLastCalledWith([0, 0], expect.any(Number), {
      animate: false,
    });
    expect(map.fitBounds).toHaveBeenLastCalledWith(
      [[0, 0]],
      expect.objectContaining({ animate: false }),
    );
    vi.unstubAllGlobals();
  });

  it("waits while the map is hidden, then goes to the open event's pin", async () => {
    let onResize = null;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback) {
          onResize = callback;
        }

        observe() {}
      },
    );
    const leaflet = fakeLeaflet();
    let size = { x: 800, y: 600 };
    const map = {
      setView: vi.fn(() => map),
      invalidateSize: vi.fn(),
      getSize: () => size,
      fitBounds: vi.fn(),
      flyTo: vi.fn(),
      flyToBounds: vi.fn(),
      getZoom: () => 15,
    };
    leaflet.map = vi.fn(() => map);
    const view = createMapView(document.createElement("div"), {
      config: TEST_MAP_CONFIG,
      load: async () => leaflet,
      loadClustering: vi.fn().mockResolvedValue(),
    });
    await view.show([sampleEvent()]);
    size = { x: 0, y: 0 }; // My subscriptions took the map's place
    onResize();
    view.focusEvent(sampleEvent().uri); // Leaflet would throw flying a 0×0 map
    expect(map.flyTo).not.toHaveBeenCalled();
    size = { x: 800, y: 600 }; // the map shows again
    onResize();
    expect(map.flyTo).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("uses a plain layer without the plugin", () => {
    const leaflet = fakeLeaflet();
    createMarkerLayer(leaflet);
    expect(leaflet.layerGroup).toHaveBeenCalledOnce();
  });

  it("cluster pins say how many events they hold, for screen readers too", () => {
    const leaflet = leafletWithClustering();
    for (const [count, size] of [
      [3, "small"],
      [10, "medium"],
      [150, "large"],
    ]) {
      const icon = clusterIcon(leaflet, { getChildCount: () => count });
      expect(icon.className).toBe(`marker-cluster marker-cluster-${size}`);
      expect(icon.html).toBeInstanceOf(HTMLElement);
      expect(icon.html.textContent).toContain(
        `${count} events here, zoom in to see them`,
      );
      expect(icon.html.querySelector(".visually-hidden")).not.toBeNull();
    }
  });
});

describe("mapView config (from frontend/.env)", () => {
  it("accepts a complete config and returns it", () => {
    expect(assertMapConfig(TEST_MAP_CONFIG)).toBe(TEST_MAP_CONFIG);
  });

  it("names every missing field", () => {
    const { tileUrl: _tileUrl, zoom: _zoom, ...partial } = TEST_MAP_CONFIG;
    expect(() => assertMapConfig(partial)).toThrow(
      "Map config is missing: tileUrl, zoom",
    );
    expect(() => assertMapConfig(undefined)).toThrow(TypeError);
  });

  it("refuses to build maps without a config", () => {
    const root = document.createElement("div");
    expect(() => createMapView(root, {})).toThrow(TypeError);
    expect(() => createPinMap(root, {})).toThrow(TypeError);
  });

  it("starts the main map at the configured center and zoom", async () => {
    const leaflet = fakeLeaflet();
    const setView = vi.fn().mockReturnThis();
    leaflet.map = vi.fn(() => ({
      setView,
      invalidateSize() {},
      getSize() {
        return { x: 800, y: 600 };
      },
      fitBounds() {},
    }));
    const root = document.createElement("div");
    await createMapView(root, {
      config: { ...TEST_MAP_CONFIG, center: [1, 2], zoom: 7 },
      load: async () => leaflet,
    }).show([]);
    expect(setView).toHaveBeenCalledWith([1, 2], 7);
  });
});

describe("mapView.createPinMap", () => {
  it("centers a single marker on the event", async () => {
    const leaflet = fakeLeaflet();
    const root = document.createElement("div");
    await createPinMap(root, {
      config: TEST_MAP_CONFIG,
      load: async () => leaflet,
    }).show(sampleEvent());
    expect(root.querySelector(".map")).not.toBeNull();
    expect(leaflet.marker).toHaveBeenCalledWith([32.8797, -117.2362], {
      title: "Taco Tuesday",
      alt: "Map pin: Taco Tuesday",
    });
    expect(leaflet.tileLayer).toHaveBeenCalledWith(
      TEST_MAP_CONFIG.tileUrl,
      expect.objectContaining({ detectRetina: true }),
    );
  });

  it("explains when the event has no coordinates", async () => {
    const load = vi.fn();
    const root = document.createElement("div");
    await createPinMap(root, { config: TEST_MAP_CONFIG, load }).show(
      sampleEvent({ location: { name: "TBD" } }),
    );
    expect(load).not.toHaveBeenCalled();
    expect(root.textContent).toContain("No map pin");
  });

  it("shows an error when Leaflet fails, and does nothing once destroyed", async () => {
    const failing = document.createElement("div");
    await createPinMap(failing, {
      config: TEST_MAP_CONFIG,
      load: async () => {
        throw new Error("offline");
      },
    }).show(sampleEvent());
    expect(failing.querySelector("[role=alert]")).not.toBeNull();

    const leaflet = fakeLeaflet();
    const root = document.createElement("div");
    const pinMap = createPinMap(root, {
      config: TEST_MAP_CONFIG,
      load: async () => leaflet,
    });
    const pending = pinMap.show(sampleEvent());
    pinMap.destroy();
    await pending;
    expect(leaflet.map).not.toHaveBeenCalled();
  });
});

function fakeLeaflet() {
  const fakeLayer = () => ({
    addTo() {
      return this;
    },
    on() {
      return this;
    },
    getLatLng() {
      return [0, 0];
    },
    getZoom() {
      return 15;
    },
    setIcon() {},
    setZIndexOffset() {},
    getElement() {},
    flyTo() {},
    flyToBounds() {},
    setView() {
      return this;
    },
    clearLayers() {},
    addLayer() {},
    invalidateSize() {},
    getSize() {
      return { x: 800, y: 600 };
    },
    fitBounds() {},
  });
  return {
    map: vi.fn(fakeLayer),
    tileLayer: vi.fn(fakeLayer),
    layerGroup: vi.fn(fakeLayer),
    marker: vi.fn(fakeLayer),
    divIcon: vi.fn((options) => options),
  };
}

describe("filterBar", () => {
  it("renders tags/groups and emits changes; search is debounced", async () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const filterBar = createFilterBar(root, { onChange, debounceMs: 300 });
    filterBar.render(
      { tags: ["food"], group: "", searchText: "", nearMe: false },
      {
        tags: [
          { value: "food", count: 2 },
          { value: "music", count: 1 },
        ],
        groups: [{ value: "ACM", count: 4 }],
      },
    );
    const chips = root.querySelectorAll(".chip");
    expect(chips[0].getAttribute("aria-pressed")).toBe("true");
    chips[1].click();
    expect(onChange).toHaveBeenLastCalledWith({ tags: ["food", "music"] });
    const select = root.querySelector("select");
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "All groups",
      "ACM (4)",
    ]);
    select.value = "ACM";
    select.dispatchEvent(new Event("change"));
    expect(onChange).toHaveBeenLastCalledWith({ group: "ACM" });
    const input = root.querySelector("input[type=search]");
    input.value = "ta";
    input.dispatchEvent(new Event("input"));
    input.value = "tacos";
    input.dispatchEvent(new Event("input"));
    expect(onChange).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(300);
    expect(onChange).toHaveBeenLastCalledWith({ searchText: "tacos" });
    root.querySelector("button.button").click();
    expect(onChange).toHaveBeenLastCalledWith({ nearMe: true });
    vi.useRealTimers();
  });

  it("renders a labelled sort select that reflects and emits the sort order", () => {
    const onChange = vi.fn();
    const root = document.createElement("div");
    document.body.replaceChildren(root);
    const filterBar = createFilterBar(root, { onChange });
    const baseState = { tags: [], group: "", searchText: "", nearMe: false };
    filterBar.render({ ...baseState, sort: "newest" });
    const sort = root.querySelector("#filter-sort");
    expect(root.querySelector("label[for=filter-sort]").textContent).toBe(
      "Sort events",
    );
    expect([...sort.options].map((option) => option.textContent)).toEqual(
      SORT_OPTIONS.map((sortOption) => sortOption.label),
    );
    expect(sort.value).toBe("newest");
    sort.value = "soonest";
    sort.dispatchEvent(new Event("change"));
    expect(onChange).toHaveBeenLastCalledWith({ sort: "soonest" });
  });

  it("shows the default sort order when the state has none or an unknown one", () => {
    const root = document.createElement("div");
    const filterBar = createFilterBar(root, { onChange: vi.fn() });
    const baseState = { tags: [], group: "", searchText: "", nearMe: false };
    filterBar.render(baseState);
    expect(root.querySelector("#filter-sort").value).toBe("soonest");
    filterBar.render({ ...baseState, sort: "bogus" });
    expect(root.querySelector("#filter-sort").value).toBe("soonest");
  });
});

describe("geo", () => {
  it("keeps the position in memory only and can clear it", async () => {
    const geolocation = {
      getCurrentPosition: (onSuccess) =>
        onSuccess({ coords: { latitude: 32.88, longitude: -117.23 } }),
    };
    const geo = createGeo({ geolocation });
    expect(geo.position).toBeNull();
    expect(await geo.request()).toEqual({ lat: 32.88, lng: -117.23 });
    expect(geo.position).toEqual({ lat: 32.88, lng: -117.23 });
    geo.clear();
    expect(geo.position).toBeNull();
    await expect(createGeo({ geolocation: null }).request()).rejects.toThrow();
  });
});

/**
 * A fake IntersectionObserver the test drives by hand.
 * @returns {{Impl: Function, observers: object[]}} - the class, and every instance
 */
function fakeIntersectionObserver() {
  const observers = [];
  class FakeObserver {
    constructor(callback, options) {
      this.callback = callback;
      this.options = options;
      this.observed = [];
      this.disconnect = vi.fn();
      observers.push(this);
    }
    observe(element) {
      this.observed.push(element);
    }
    report(isIntersecting) {
      this.callback([{ isIntersecting, target: this.observed[0] }]);
    }
  }
  return { Impl: FakeObserver, observers };
}

describe("map loads once it is on screen", () => {
  it("whenOnScreen waits for the element to scroll onto the screen", async () => {
    const { Impl, observers } = fakeIntersectionObserver();
    const element = document.createElement("div");
    let resolved = false;
    const onScreen = whenOnScreen(element, {
      IntersectionObserverImpl: Impl,
    }).then(() => (resolved = true));
    const [observer] = observers;
    expect(observer.observed).toEqual([element]);
    expect(observer.options.rootMargin).toBe(MAP_ON_SCREEN_ROOT_MARGIN);
    observer.report(false);
    await Promise.resolve();
    expect(resolved).toBe(false);
    observer.report(true);
    await onScreen;
    expect(resolved).toBe(true);
    expect(observer.disconnect).toHaveBeenCalledOnce();
  });

  it("whenOnScreen resolves at once without IntersectionObserver or element", async () => {
    await expect(
      whenOnScreen(document.createElement("div"), {
        IntersectionObserverImpl: undefined,
      }),
    ).resolves.toBeUndefined();
    await expect(whenOnScreen(null)).resolves.toBeUndefined();
  });

  it("shows a placeholder, and loads Leaflet only once the map is on screen", async () => {
    let comeOnScreen;
    const waitUntilOnScreen = vi.fn(
      () => new Promise((resolve) => (comeOnScreen = resolve)),
    );
    const load = vi.fn(async () => fakeLeaflet());
    const root = document.createElement("div");
    const view = createMapView(root, {
      config: TEST_MAP_CONFIG,
      load,
      waitUntilOnScreen,
    });
    const shown = view.show([sampleEvent()]);
    await Promise.resolve();
    expect(waitUntilOnScreen).toHaveBeenCalledWith(root);
    expect(load).not.toHaveBeenCalled();
    const placeholder = root.querySelector(".map-placeholder");
    expect(placeholder.textContent).toBe(MAP_WAITING_MESSAGE);
    expect(placeholder.hasAttribute("role")).toBe(false);
    comeOnScreen();
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
    await shown;
    expect(root.querySelector(".map-placeholder")).toBeNull();
  });

  it("says it is loading (to screen readers too) while Leaflet downloads", async () => {
    let finishLoading;
    const root = document.createElement("div");
    const view = createMapView(root, {
      config: TEST_MAP_CONFIG,
      load: () => new Promise((resolve) => (finishLoading = resolve)),
      waitUntilOnScreen: async () => {},
    });
    const shown = view.show([]);
    await vi.waitFor(() => expect(finishLoading).toBeTypeOf("function"));
    const placeholder = root.querySelector(".map-placeholder");
    expect(placeholder.textContent).toBe(MAP_LOADING_MESSAGE);
    expect(placeholder.getAttribute("role")).toBe("status");
    finishLoading(fakeLeaflet());
    await shown;
  });

  it("asks for the screen only once, even when the first load fails", async () => {
    const waitUntilOnScreen = vi.fn(async () => {});
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(fakeLeaflet());
    const root = document.createElement("div");
    const view = createMapView(root, {
      config: TEST_MAP_CONFIG,
      load,
      waitUntilOnScreen,
    });
    await view.show([]);
    expect(root.querySelector("[role=alert]")).not.toBeNull();
    await view.show([]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(waitUntilOnScreen).toHaveBeenCalledOnce();
  });
});

describe("loadLeaflet checks the CDN files' integrity", () => {
  it("adds Leaflet's stylesheet and script with their SRI hashes, fetched with CORS", async () => {
    vi.stubGlobal("L", undefined);
    try {
      const loading = loadLeaflet(TEST_MAP_CONFIG);
      const stylesheet = document.head.querySelector(
        `link[href="${TEST_MAP_CONFIG.leafletCss}"]`,
      );
      const script = document.head.querySelector(
        `script[src="${TEST_MAP_CONFIG.leafletJs}"]`,
      );
      expect(stylesheet.getAttribute("integrity")).toBe(
        TEST_MAP_CONFIG.leafletCssIntegrity,
      );
      expect(script.getAttribute("integrity")).toBe(
        TEST_MAP_CONFIG.leafletJsIntegrity,
      );
      for (const element of [stylesheet, script])
        expect(element.getAttribute("crossorigin")).toBe("anonymous");
      const leaflet = fakeLeaflet();
      vi.stubGlobal("L", leaflet);
      script.onload();
      await expect(loading).resolves.toBe(leaflet);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
