/**
 * Small single-pin map used inside the event detail pane. Shares the Leaflet loader
 * (and therefore the browser's tile cache) with the main map.
 * @module views/map/pinMap
 */
import { createElementTree } from "../../dom.js";
import { coordsOf } from "../../events/eventDistance.js";
import { addTileLayer, assertMapConfig, loadLeaflet } from "./leafletLoader.js";
import { markerOptions } from "./mapMarkers.js";

/** Zoom of the pin map: close enough to see the building. */
const PIN_MAP_ZOOM = 17;

/** Fallback place name in the map's accessible label. */
const UNNAMED_PLACE = "the event location";

/** What the pin map says instead of a map, and how each message is styled/announced. */
export const PIN_MAP_MESSAGES = Object.freeze({
  noPin: {
    text: "No map pin for this location.",
    attributes: { class: "muted detail__map-note" },
  },
  loading: { text: "Loading map…", attributes: { role: "status" } },
  loadFailed: {
    text: "The map could not load.",
    attributes: { class: "notice notice--error", role: "alert" },
  },
});

/**
 * A one-line paragraph that replaces the map: a note, a status or an error.
 * @param {HTMLElement} root - the pin map's container
 * @param {{text: string, attributes: object}} message - one of PIN_MAP_MESSAGES
 * @returns {void}
 */
function showPinMapMessage(root, { text, attributes }) {
  root.replaceChildren(createElementTree("p", attributes, text));
}

/**
 * Draw the Leaflet map with the event's pin in the container.
 * @param {{root: HTMLElement, leaflet: any, mapConfig: import('./leafletLoader.js').MapConfig}}
 *   drawing - the container, the Leaflet library and the map settings
 * @param {object} event - the EventView to pin
 * @param {{lat: number, lng: number}} coordinates - its position
 * @returns {any} - the Leaflet map
 */
function drawPinMap({ root, leaflet, mapConfig }, event, coordinates) {
  const mapElement = createElementTree("div", {
    class: "map",
    role: "img",
    "aria-label": `Map showing ${event.location?.name ?? UNNAMED_PLACE}`,
  });
  root.replaceChildren(mapElement);
  const position = [coordinates.lat, coordinates.lng];
  const leafletMap = leaflet.map(mapElement).setView(position, PIN_MAP_ZOOM);
  addTileLayer(leaflet, leafletMap, mapConfig);
  leaflet.marker(position, markerOptions(event.name)).addTo(leafletMap);
  leafletMap.invalidateSize();
  return leafletMap;
}

/**
 * The pin map's container, settings, Leaflet loader and the state shared by show() and
 * destroy().
 * @typedef {object} PinMapContext
 * @property {HTMLElement} root - the container
 * @property {import('./leafletLoader.js').MapConfig} mapConfig - the map settings
 * @property {(mapConfig: import('./leafletLoader.js').MapConfig) => Promise<any>} load
 *   - loads Leaflet
 * @property {{leafletMap: any, destroyed: boolean}} pinMapState - the drawn map, and
 *   whether the pin map was destroyed (a late load must not draw into it)
 */

/**
 * Load Leaflet for the pin map, showing "Loading map…" meanwhile and an error when it
 * fails (unless the pin map was destroyed while it loaded).
 * @param {PinMapContext} pinMapContext - the pin map
 * @returns {Promise<any|null>} - the Leaflet library, or null when it could not load
 */
async function loadLeafletForPin({ root, mapConfig, load, pinMapState }) {
  showPinMapMessage(root, PIN_MAP_MESSAGES.loading);
  try {
    return await load(mapConfig);
  } catch {
    if (!pinMapState.destroyed)
      showPinMapMessage(root, PIN_MAP_MESSAGES.loadFailed);
    return null;
  }
}

/**
 * Render the pin for `event` (or a notice when it has no coordinates).
 * @param {PinMapContext} pinMapContext - the pin map
 * @param {object} event - the EventView to pin
 * @returns {Promise<void>} - resolves once the pin is drawn (or a notice shown)
 */
async function showEventPin(pinMapContext, event) {
  const { root, mapConfig, pinMapState } = pinMapContext;
  const coordinates = coordsOf(event);
  if (!coordinates) return showPinMapMessage(root, PIN_MAP_MESSAGES.noPin);
  const leaflet = await loadLeafletForPin(pinMapContext);
  if (!leaflet || pinMapState.destroyed) return;
  pinMapState.leafletMap = drawPinMap(
    { root, leaflet, mapConfig },
    event,
    coordinates,
  );
}

/**
 * Release the Leaflet instance (call before discarding the container).
 * @param {{leafletMap: any, destroyed: boolean}} pinMapState - the pin map's state
 * @returns {void}
 */
function destroyPinMap(pinMapState) {
  pinMapState.destroyed = true;
  pinMapState.leafletMap?.remove?.();
  pinMapState.leafletMap = null;
}

/**
 * Create the pin map.
 * @param {HTMLElement} root - the container; must be in the document before show()
 *   resolves
 * @param {{config: import('./leafletLoader.js').MapConfig,
 *   load?: (mapConfig: import('./leafletLoader.js').MapConfig) => Promise<any>}} options
 *   - the map settings, and the Leaflet loader (injected for tests)
 * @returns {{show(event: object): Promise<void>, destroy(): void}} - the pin map
 * @throws {TypeError} when the map config is incomplete
 */
export function createPinMap(root, { config, load = loadLeaflet }) {
  const pinMapContext = {
    root,
    mapConfig: assertMapConfig(config),
    load: typeof load === "function" ? load : loadLeaflet,
    pinMapState: { leafletMap: null, destroyed: false },
  };
  return {
    show: (event) => showEventPin(pinMapContext, event),
    destroy: () => destroyPinMap(pinMapContext.pinMapState),
  };
}
