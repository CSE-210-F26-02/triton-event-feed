/**
 * Map workspace displayed alongside the event list. Leaflet (views/map/leafletLoader.js)
 * loads once the map comes onto the screen; the pins, popups and clustering are drawn by
 * views/map/mapMarkers.js.
 * @module views/map/mapView
 */
import { createElementTree } from "../../dom.js";
import {
  addTileLayer,
  assertMapConfig,
  loadLeaflet,
  loadMarkerClustering,
} from "./leafletLoader.js";
import {
  buildMarkers,
  createMarkerLayer,
  drawPins,
  markersFingerprint,
} from "./mapMarkers.js";

/**
 * How far the map must come onto the screen before it loads. The bottom 10% of the
 * screen does not count, so a map edge peeking in under the list (a phone's first
 * screen) does not load it; scrolling to it does. On wide screens the map is fully
 * visible from the start and loads right away.
 */
export const MAP_ON_SCREEN_ROOT_MARGIN = "0px 0px -10% 0px";

/** Placeholder text while the map waits to come onto the screen. */
export const MAP_WAITING_MESSAGE = "The map loads when you scroll to it.";

/** Placeholder text while Leaflet and the first tiles load. */
export const MAP_LOADING_MESSAGE = "Loading map…";

/** Shown in place of the map when Leaflet cannot load. */
const MAP_LOAD_FAILED_MESSAGE =
  "The map could not load (poor connection?). The list view still works.";

/** How the map frames its pins: never closer than street level, with a margin. */
const FIT_PINS_MAX_ZOOM = 17;
const FIT_PINS_PADDING_PX = 24;

/**
 * Resolve once an element is on the screen (see MAP_ON_SCREEN_ROOT_MARGIN). Browsers
 * without IntersectionObserver resolve at once, so the map still loads there.
 * @param {Element} element - the element to watch
 * @param {{IntersectionObserverImpl?: typeof IntersectionObserver, rootMargin?: string}}
 *   [options] - injected for tests
 * @returns {Promise<void>} - resolves the first time the element is on screen
 */
export function whenOnScreen(
  element,
  {
    IntersectionObserverImpl = globalThis.IntersectionObserver,
    rootMargin = MAP_ON_SCREEN_ROOT_MARGIN,
  } = {},
) {
  if (typeof IntersectionObserverImpl !== "function" || !element)
    return Promise.resolve();
  return new Promise((resolve) => {
    const observer = new IntersectionObserverImpl(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        resolve();
      },
      { rootMargin },
    );
    observer.observe(element);
  });
}

/**
 * The box that holds the map's place until it has loaded (same size as the map, so
 * nothing moves when the map replaces it).
 * @param {string} message - what the box says
 * @param {{isStatus?: boolean}} [options] - announce the message to screen readers
 *   (for "Loading map…"; the waiting text is not news)
 * @returns {HTMLElement} - the placeholder
 */
export const renderMapPlaceholder = (message, { isStatus = false } = {}) =>
  createElementTree(
    "div",
    { class: "map-placeholder", ...(isStatus ? { role: "status" } : {}) },
    message,
  );

/**
 * Put the main map's container in the page, with a note for screen readers that the
 * list holds the same events.
 * @param {HTMLElement} root - the map's place in the page
 * @returns {HTMLElement} - the container Leaflet draws in
 */
function showMapContainer(root) {
  const mapContainer = createElementTree("div", {
    class: "map",
    role: "region",
    "aria-label": "Event map",
  });
  root.replaceChildren(
    mapContainer,
    createElementTree(
      "p",
      { class: "visually-hidden" },
      "All events are also available in the adjacent event list.",
    ),
  );
  return mapContainer;
}

/**
 * @typedef {object} MainMap
 * @property {HTMLElement} root - the element the map is drawn in
 * @property {import('./leafletLoader.js').MapConfig} mapConfig - the validated settings
 * @property {{onOpen?: (uri: string) => void, load: Function, loadClustering: Function,
 *   waitUntilOnScreen: Function}} services - what Details does, and the loaders
 * @property {any} leaflet - the Leaflet library, once loaded
 * @property {any} map - the Leaflet map, once created
 * @property {any} layer - the layer the pins go on
 * @property {Promise<any>|null} initializing - the first load, while it runs
 * @property {Promise<void>|null} onScreen - resolves once the map is on the screen
 * @property {number} renderSequence - bumped per show(), so only the latest one draws
 * @property {string|null} shownFingerprint - the pins on the map now; the app redraws
 *   on every state change, but rebuilding identical pins (and re-fitting the view each
 *   time) makes the map jump
 */

/**
 * Load Leaflet and, when it is missing, its clustering plugin (the map works without it).
 * @param {MainMap} mainMap - the map view
 * @returns {Promise<any>} - the Leaflet library
 */
async function loadMapLibraries(mainMap) {
  const leaflet = await mainMap.services.load(mainMap.mapConfig);
  if (typeof leaflet.markerClusterGroup !== "function")
    await mainMap.services
      .loadClustering()
      .catch((error) => console.warn("Map pins will not be grouped:", error));
  return leaflet;
}

/**
 * Wait until the map is on screen, then load Leaflet and create the map and its layers.
 * @param {MainMap} mainMap - the map view
 * @returns {Promise<any>} - the Leaflet map
 */
async function initializeMap(mainMap) {
  const { root, mapConfig, services } = mainMap;
  await (mainMap.onScreen ??= services.waitUntilOnScreen(root));
  root.replaceChildren(
    renderMapPlaceholder(MAP_LOADING_MESSAGE, { isStatus: true }),
  );
  const leaflet = await loadMapLibraries(mainMap);
  mainMap.leaflet = leaflet;
  const map = leaflet
    .map(showMapContainer(root))
    .setView(mapConfig.center, mapConfig.zoom);
  mainMap.map = map;
  addTileLayer(leaflet, map, mapConfig);
  mainMap.layer = createMarkerLayer(leaflet).addTo(map);
  return map;
}

/**
 * The map, created on the first call (later calls share that load; a failed load is
 * forgotten so the next call tries again).
 * @param {MainMap} mainMap - the map view
 * @returns {Promise<any>} - the Leaflet map
 */
function ensureMap(mainMap) {
  if (mainMap.map) return Promise.resolve(mainMap.map);
  if (!mainMap.initializing) {
    mainMap.root.replaceChildren(renderMapPlaceholder(MAP_WAITING_MESSAGE));
    mainMap.initializing = initializeMap(mainMap).catch((error) => {
      mainMap.initializing = null;
      throw error;
    });
  }
  return mainMap.initializing;
}

/**
 * Replace the map with an error notice.
 * @param {HTMLElement} root - the map's place in the page
 * @returns {void}
 */
const showMapError = (root) =>
  root.replaceChildren(
    createElementTree(
      "p",
      { class: "notice notice--error", role: "alert" },
      MAP_LOAD_FAILED_MESSAGE,
    ),
  );

/**
 * Pin the events on the loaded map, unless the same pins are already shown, and frame
 * them.
 * @param {MainMap} mainMap - the map view (its map is loaded)
 * @param {object[]} events - the EventViews to pin
 * @returns {void}
 */
function drawEvents(mainMap, events) {
  // Always re-measure: the map may have been hidden while another pane was open.
  mainMap.map.invalidateSize();
  const markers = buildMarkers(events);
  const fingerprint = markersFingerprint(markers);
  if (fingerprint === mainMap.shownFingerprint) return;
  mainMap.shownFingerprint = fingerprint;
  const { leaflet, layer } = mainMap;
  drawPins({ leaflet, layer, markers, onOpen: mainMap.services.onOpen });
  if (markers.length)
    mainMap.map.fitBounds(
      markers.map((markerInfo) => [markerInfo.lat, markerInfo.lng]),
      {
        maxZoom: FIT_PINS_MAX_ZOOM,
        padding: [FIT_PINS_PADDING_PX, FIT_PINS_PADDING_PX],
      },
    );
}

/**
 * Pin the events, loading the map first when needed (an error notice if it cannot).
 * Only the latest call draws.
 * @param {MainMap} mainMap - the map view
 * @param {object[]} events - the EventViews to pin
 * @returns {Promise<void>} - resolves once the pins are drawn
 */
async function showEvents(mainMap, events) {
  const sequence = ++mainMap.renderSequence;
  try {
    await ensureMap(mainMap);
  } catch {
    if (sequence === mainMap.renderSequence) showMapError(mainMap.root);
    return;
  }
  if (sequence === mainMap.renderSequence) drawEvents(mainMap, events);
}

/**
 * Create the map view. The map (Leaflet and its tiles) loads only once it comes onto
 * the screen: right away on wide screens, after scrolling down on phones, where it is
 * below the list. A placeholder holds its place meanwhile.
 * @param {HTMLElement} root - the element the map is drawn in (its children are replaced)
 * @param {{config: import('./leafletLoader.js').MapConfig, onOpen?: (uri: string) => void,
 *   load?: (mapConfig: import('./leafletLoader.js').MapConfig) => Promise<any>,
 *   loadClustering?: () => Promise<void>,
 *   waitUntilOnScreen?: (element: Element) => Promise<void>}} options - `load` loads
 *   Leaflet, `loadClustering` its clustering plugin, and `waitUntilOnScreen` waits for
 *   the map to be scrolled to (all injected for tests)
 * @returns {{show(events: object[]): Promise<void>}} - the view; show pins the events
 * @throws {TypeError} when the map config is incomplete
 */
export function createMapView(
  root,
  {
    onOpen,
    config,
    load = loadLeaflet,
    loadClustering = loadMarkerClustering,
    waitUntilOnScreen = whenOnScreen,
  },
) {
  /** @type {MainMap} */
  const mainMap = {
    root,
    mapConfig: assertMapConfig(config),
    services: { onOpen, load, loadClustering, waitUntilOnScreen },
    leaflet: null,
    map: null,
    layer: null,
    initializing: null,
    onScreen: null,
    renderSequence: 0,
    shownFingerprint: null,
  };
  return { show: (events) => showEvents(mainMap, events) };
}
