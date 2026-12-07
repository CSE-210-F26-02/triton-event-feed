import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addTileLayer,
  assertMapConfig,
  loadLeaflet,
  TILE_CROSS_ORIGIN_MODE,
  tileLayerOptions,
} from "../src/views/map/leafletLoader.js";
import { testConfig } from "./helpers.js";

const TEST_MAP_CONFIG = (await testConfig()).map;

afterEach(() => {
  vi.unstubAllGlobals();
  document.head.replaceChildren();
});

/**
 * The Leaflet script element loadLeaflet added to the page.
 * @returns {HTMLScriptElement|null} - the script, or null
 */
const findLeafletScript = () =>
  document.head.querySelector(`script[src="${TEST_MAP_CONFIG.leafletJs}"]`);

describe("assertMapConfig", () => {
  it("names every missing field", () => {
    expect(() => assertMapConfig({})).toThrow(/leafletJs, leafletCss/);
    expect(() => assertMapConfig(null)).toThrow(TypeError);
    expect(assertMapConfig(TEST_MAP_CONFIG)).toBe(TEST_MAP_CONFIG);
  });
});

describe("tileLayerOptions and addTileLayer", () => {
  it("adds the configured tiles, sharp on high-density screens", () => {
    expect(tileLayerOptions(TEST_MAP_CONFIG)).toEqual({
      maxZoom: TEST_MAP_CONFIG.maxZoom,
      attribution: TEST_MAP_CONFIG.attribution,
      detectRetina: true,
      crossOrigin: TILE_CROSS_ORIGIN_MODE,
    });
    const tileLayer = { addTo: vi.fn() };
    const leaflet = { tileLayer: vi.fn(() => tileLayer) };
    const leafletMap = {};
    addTileLayer(leaflet, leafletMap, TEST_MAP_CONFIG);
    expect(leaflet.tileLayer).toHaveBeenCalledWith(
      TEST_MAP_CONFIG.tileUrl,
      tileLayerOptions(TEST_MAP_CONFIG),
    );
    expect(tileLayer.addTo).toHaveBeenCalledWith(leafletMap);
  });

  it("requests tiles as anonymous CORS images, so the service worker can keep them", () => {
    // A plain image request gets an unreadable (opaque) answer the worker never stores.
    expect(TILE_CROSS_ORIGIN_MODE).toBe("anonymous");
    expect(tileLayerOptions(TEST_MAP_CONFIG).crossOrigin).toBe("anonymous");
  });
});

describe("loadLeaflet", () => {
  it("resolves at once when Leaflet is already loaded", async () => {
    const leaflet = { version: "test" };
    vi.stubGlobal("L", leaflet);
    await expect(loadLeaflet(TEST_MAP_CONFIG)).resolves.toBe(leaflet);
    expect(findLeafletScript()).toBeNull();
  });

  it("forgets a failed load, so the next call adds the script again", async () => {
    vi.stubGlobal("L", undefined);
    const failedLoad = loadLeaflet(TEST_MAP_CONFIG);
    expect(loadLeaflet(TEST_MAP_CONFIG)).toBe(failedLoad);
    findLeafletScript().onerror();
    await expect(failedLoad).rejects.toThrow("Map library failed to load");
    expect(findLeafletScript()).toBeNull();
    const retriedLoad = loadLeaflet(TEST_MAP_CONFIG);
    expect(retriedLoad).not.toBe(failedLoad);
    const leaflet = { version: "test" };
    vi.stubGlobal("L", leaflet);
    findLeafletScript().onload();
    await expect(retriedLoad).resolves.toBe(leaflet);
  });
});
