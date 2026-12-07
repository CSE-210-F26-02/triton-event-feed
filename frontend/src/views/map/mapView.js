/**
 * Map workspace displayed alongside the event list. Leaflet (views/map/leafletLoader.js)
 * loads once the map comes onto the screen; the pins and clustering are drawn by
 * views/map/mapMarkers.js. When an event opens the map flies to its pin, which turns
 * red, and back to all the pins when it closes (#13).
 * @module views/map/mapView
 */
import { createElementTree } from "../../dom.js";
import {
  addTileLayer,
  assertMapConfig,
  loadLeaflet,
  loadMarkerClustering,
} from "./leafletLoader.js";
// The clustering plugin's styles are bundled into the main stylesheet: they are tiny
// (under 2 KB), and as their own files, fetched only once the map's scripts had run,
// they added a step to the chain of requests on every page load. The pin code itself
// (views/map/mapMarkers.js) loads with Leaflet, as only a loaded map needs it.
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";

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
 *   waitUntilOnScreen: Function}} services - what pressing a pin does, and the loaders
 * @property {any} leaflet - the Leaflet library, once loaded
 * @property {typeof import('./mapMarkers.js')|null} pinCode - the pin code
 *   (views/map/mapMarkers.js), loaded with Leaflet
 * @property {typeof import('./mapCamera.js')|null} camera - the camera code
 *   (views/map/mapCamera.js), loaded with Leaflet
 * @property {any} map - the Leaflet map, once created
 * @property {any} layer - the layer the pins go on
 * @property {Promise<any>|null} initializing - the first load, while it runs
 * @property {Promise<void>|null} onScreen - resolves once the map is on the screen
 * @property {number} renderSequence - bumped per show(), so only the latest one draws
 * @property {string|null} shownFingerprint - the pins on the map now; the app redraws
 *   on every state change, but rebuilding identical pins (and re-fitting the view each
 *   time) makes the map jump
 * @property {Map<string, any>} pins - the pins on the map, by event URI
 * @property {string|null} selectedUri - the open event, whose pin is red
 * @property {boolean} showingOverview - whether the map frames all the pins (no event
 *   is open), so it frames them again when they or the map's size change
 * @property {boolean} cameraNeedsSync - true when the camera changed while the map
 *   was hidden and should re-frame once visible again
 */

/**
 * Make one event's pin the selected (red) one, and the previous one plain again.
 * @param {MainMap} mainMap - the map view
 * @param {string|null} uri - the event to select, or null for none
 * @returns {void}
 */
function selectPin(mainMap, uri) {
  const { leaflet, pins, pinCode } = mainMap;
  if (pinCode && uri !== mainMap.selectedUri) {
    pinCode.markPin(leaflet, pins.get(mainMap.selectedUri), false);
    pinCode.markPin(leaflet, pins.get(uri), true);
  }
  mainMap.selectedUri = uri;
}

/**
 * Whether the map pane is hidden by the main-map toggle or another pane. Checks
 * attributes rather than layout dimensions so jsdom unit tests stay unaffected.
 * @param {HTMLElement} root - the map's container element
 * @returns {boolean} - true when the map is not visible
 */
const isMapHidden = (root) =>
  Boolean(root.closest('[hidden], [data-map-disabled="true"]'));

/**
 * Frame all pins, or zoom to the selected event's pin when one is open.
 * @param {MainMap} mainMap - the map view (its map is loaded)
 * @param {{animate?: boolean}} [options] - animate: smoothly fly back to overview
 * @returns {void} - nothing
 */
function syncCamera(mainMap, { animate = false } = {}) {
  if (mainMap.showingOverview || !mainMap.pins.has(mainMap.selectedUri))
    mainMap.camera.fitPins(mainMap, animate ? { animate: true } : undefined);
  else mainMap.camera.zoomToSelected(mainMap);
}

/**
 * An event opened: mark its pin and fly to it (once the map has loaded, if not yet).
 * @param {MainMap} mainMap - the map view
 * @param {string} uri - the open event
 * @returns {void} - nothing
 */
function focusEvent(mainMap, uri) {
  selectPin(mainMap, uri);
  mainMap.showingOverview = false;
  if (!mainMap.map) return;
  if (isMapHidden(mainMap.root)) mainMap.cameraNeedsSync = true;
  else mainMap.camera.zoomToSelected(mainMap);
}

/**
 * The event closed: fly back to all the pins. Its pin stays red, so the user can still
 * see which event they just looked at.
 * @param {MainMap} mainMap - the map view
 * @returns {void} - nothing
 */
function restoreOverview(mainMap) {
  mainMap.showingOverview = true;
  if (!mainMap.map) return;
  if (isMapHidden(mainMap.root)) mainMap.cameraNeedsSync = true;
  else mainMap.camera.fitPins(mainMap, { animate: true });
}

/**
 * Load Leaflet and, when it is missing, its clustering plugin (the map works without it).
 * @param {MainMap} mainMap - the map view
 * @returns {Promise<any>} - the Leaflet library
 */
async function loadMapLibraries(mainMap) {
  const [leaflet, pinCode, camera] = await Promise.all([
    mainMap.services.load(mainMap.mapConfig),
    import("./mapMarkers.js"),
    import("./mapCamera.js"),
  ]);
  Object.assign(mainMap, { pinCode, camera });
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
  mainMap.layer = mainMap.pinCode.createMarkerLayer(leaflet).addTo(map);
  mainMap.camera.followMapSize(mainMap);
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
  if (isMapHidden(mainMap.root)) {
    mainMap.cameraNeedsSync = true;
    return;
  }
  // Always re-measure: the map may have been hidden while another pane was open.
  mainMap.map.invalidateSize();
  const { pinCode } = mainMap;
  const markers = pinCode.buildMarkers(events);
  const fingerprint = pinCode.markersFingerprint(markers);
  if (fingerprint === mainMap.shownFingerprint) {
    if (mainMap.cameraNeedsSync) {
      mainMap.cameraNeedsSync = false;
      syncCamera(mainMap);
    }
    return;
  }
  mainMap.shownFingerprint = fingerprint;
  mainMap.cameraNeedsSync = false;
  const { leaflet, layer, selectedUri } = mainMap;
  mainMap.pins = pinCode.drawPins({
    leaflet,
    layer,
    markers,
    onOpen: mainMap.services.onOpen,
    selectedUri,
  });
  syncCamera(mainMap);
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
 * @returns {{show(events: object[]): Promise<void>, focusEvent(uri: string): void,
 *   restoreOverview(): void}} - the view: show pins the events, focusEvent marks an
 *   open event's pin and flies to it, restoreOverview flies back to all the pins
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
    showingOverview: True,
    cameraNeedsSync: False,
  },
) {
  /** @type {MainMap} */
  const mainMap = {
    root,
    mapConfig: assertMapConfig(config),
    services: { onOpen, load, loadClustering, waitUntilOnScreen },
    leaflet: null,
    pinCode: null,
    camera: null,
    map: null,
    layer: null,
    initializing: null,
    onScreen: null,
    renderSequence: 0,
    shownFingerprint: null,
    pins: new Map(),
    selectedUri: null,
    showingOverview: true,
  };
  return {
    show: (events) => showEvents(mainMap, events),
    focusEvent: (uri) => focusEvent(mainMap, uri),
    restoreOverview: () => restoreOverview(mainMap),
  };
}
