/**
 * Loads the map library (Leaflet) and its clustering plugin, and checks the map settings.
 * Everything deployment-specific (Leaflet URLs, tile provider, default view) comes from
 * the app config (src/config.js, read from frontend/.env), so it can be swapped
 * (e.g. Overture/Protomaps) without code changes. Shared by the main map and the
 * detail pane's pin map, so Leaflet (and the browser's tile cache) loads once.
 * @module views/map/leafletLoader
 */
import { createElementTree } from "../../dom.js";
import { INTEGRITY_CROSS_ORIGIN_MODE } from "../../subresourceIntegrity.js";

/**
 * @typedef {import('../../config.js').MapConfig} MapConfig
 */

/** Fields every map config must have (see MapConfig). */
const MAP_CONFIG_FIELDS = Object.freeze([
  "leafletJs",
  "leafletCss",
  "leafletJsIntegrity",
  "leafletCssIntegrity",
  "tileUrl",
  "attribution",
  "maxZoom",
  "center",
  "zoom",
]);

/** Error message when the Leaflet script cannot be fetched. */
const LEAFLET_LOAD_FAILED_MESSAGE = "Map library failed to load";

/**
 * Check a map config has every field, so a missing setting fails loudly at startup
 * instead of as a blank map.
 * @param {unknown} config - the map settings from the app config (untrusted)
 * @returns {MapConfig} - the same config, typed
 * @throws {TypeError} naming the missing fields
 */
export function assertMapConfig(config) {
  const missing = MAP_CONFIG_FIELDS.filter(
    (fieldName) => config?.[fieldName] == null,
  );
  if (missing.length)
    throw new TypeError(
      `Map config is missing: ${missing.join(", ")} (see src/config.js)`,
    );
  return /** @type {MapConfig} */ (config);
}

/**
 * How tiles are requested: as anonymous CORS images (no cookies). Only then can the
 * service worker read a tile and keep it for offline use (#30); a plain image request
 * gets an unreadable ("opaque") answer. The tile server must therefore send CORS headers
 * (OpenStreetMap's does: Access-Control-Allow-Origin: *).
 */
export const TILE_CROSS_ORIGIN_MODE = "anonymous";

/**
 * Options for the map's tile layer. detectRetina asks for sharper tiles on high-density
 * screens (phones), instead of stretching normal tiles until they look blurry.
 * crossOrigin makes tiles CORS requests (see TILE_CROSS_ORIGIN_MODE).
 * @param {MapConfig} mapConfig - the validated map config
 * @returns {{maxZoom: number, attribution: string, detectRetina: boolean,
 *   crossOrigin: string}} - options for leaflet.tileLayer
 */
export const tileLayerOptions = (mapConfig) => ({
  maxZoom: mapConfig.maxZoom,
  attribution: mapConfig.attribution,
  detectRetina: true,
  crossOrigin: TILE_CROSS_ORIGIN_MODE,
});

/**
 * Add the map's tile layer to a Leaflet map.
 * @param {any} leaflet - the Leaflet library
 * @param {any} map - the Leaflet map
 * @param {MapConfig} mapConfig - the validated map config (tile URL and options)
 * @returns {void}
 */
export function addTileLayer(leaflet, map, mapConfig) {
  leaflet.tileLayer(mapConfig.tileUrl, tileLayerOptions(mapConfig)).addTo(map);
}

/**
 * Load the clustering plugin's script. It attaches itself to the global Leaflet (`L`),
 * so it must load after Leaflet; it is bundled from npm (leaflet.markercluster 1.5.x).
 * Its styles are imported by views/map/mapView.js.
 * @returns {Promise<void>} - resolves once `L.markerClusterGroup` exists
 */
export async function loadMarkerClustering() {
  await import("leaflet.markercluster");
}

let leafletPromise = null;

/**
 * The Leaflet stylesheet link. `integrity`: the browser refuses a CDN copy whose
 * contents differ from the expected hash (a tampered file never runs); it requires a
 * CORS fetch.
 * @param {MapConfig} config - where to load Leaflet from
 * @returns {HTMLLinkElement} - the link element
 */
const leafletStylesheet = (config) =>
  createElementTree("link", {
    rel: "stylesheet",
    href: config.leafletCss,
    integrity: config.leafletCssIntegrity,
    crossorigin: INTEGRITY_CROSS_ORIGIN_MODE,
  });

/**
 * The Leaflet script element, checked against its integrity hash like the stylesheet.
 * @param {MapConfig} config - where to load Leaflet from
 * @returns {HTMLScriptElement} - the script element
 */
const leafletScript = (config) =>
  createElementTree("script", {
    src: config.leafletJs,
    async: true,
    integrity: config.leafletJsIntegrity,
    crossorigin: INTEGRITY_CROSS_ORIGIN_MODE,
  });

/**
 * Inject Leaflet's CSS + script once and resolve with the library (Leaflet defines
 * itself as the global `window.L`; that name is the library's, not ours). A failed load
 * is forgotten, so the next call tries again.
 * @param {MapConfig} config - where to load Leaflet from (URLs and integrity hashes)
 * @returns {Promise<any>} - the Leaflet library (`window.L`)
 */
export function loadLeaflet(config) {
  if (globalThis.L) return Promise.resolve(globalThis.L);
  leafletPromise ??= new Promise((resolve, reject) => {
    document.head.append(leafletStylesheet(config));
    const script = leafletScript(config);
    script.onload = () => resolve(globalThis.L);
    script.onerror = () => {
      leafletPromise = null;
      script.remove();
      reject(new Error(LEAFLET_LOAD_FAILED_MESSAGE));
    };
    document.head.append(script);
  });
  return leafletPromise;
}
