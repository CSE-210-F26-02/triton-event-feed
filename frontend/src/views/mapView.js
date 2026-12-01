/**
 * Map workspace displayed alongside the event list. Leaflet loads once on first render.
 * Everything deployment-specific (Leaflet URLs, tile provider, default view) comes from
 * the app config (src/config.js, read from frontend/.env), so it can be swapped
 * (e.g. Overture/Protomaps) without code changes.
 *
 * Nearby pins are merged into one numbered pin (Leaflet.markercluster), so pins never
 * overlap: each one stays a touch target big enough to tap (WCAG 2.5.8, at least 24px).
 * @module views/mapView
 */
// The clustering plugin's styles are bundled into the main stylesheet: they are tiny
// (under 2 KB), and as their own files, fetched only once this script had run, they
// added a step to the chain of requests on every page load. Only the plugin's script
// waits (see loadMarkerClustering), because it needs Leaflet to be loaded first.
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
import { createElementTree } from "../dom.js";
import { INTEGRITY_CROSS_ORIGIN_MODE } from "../subresourceIntegrity.js";
import { coordsOf } from "../events/eventDistance.js";
import { formatTimeWindow } from "../events/eventFormat.js";

/**
 * @typedef {import('../config.js').MapConfig} MapConfig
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

/**
 * Check a map config has every field, so a missing setting fails loudly at startup
 * instead of as a blank map.
 * @param {unknown} config - the map settings from the app config (untrusted)
 * @returns {MapConfig} - the same config, typed
 * @throws {TypeError} naming the missing fields
 */
export function assertMapConfig(config) {
  const missing = MAP_CONFIG_FIELDS.filter((field) => config?.[field] == null);
  if (missing.length)
    throw new TypeError(
      `Map config is missing: ${missing.join(", ")} (see src/config.js)`,
    );
  return /** @type {MapConfig} */ (config);
}

/**
 * Pure: events → marker descriptors (only events with valid coordinates).
 * @param {object[]} events - the EventViews to pin
 * @param {{locale?: string, timeZone?: string}} [options] - how to format each
 *   marker's time window
 * @returns {{uri: string, lat: number, lng: number, title: string, subtitle: string}[]}
 *   - one marker per event with a valid position
 */
export function buildMarkers(events, options = {}) {
  return (events || []).flatMap((event) => {
    const coordinates = coordsOf(event);
    if (!coordinates) return [];
    const when = formatTimeWindow(event.startsAt, event.endsAt, options);
    return [
      {
        uri: event.uri,
        lat: coordinates.lat,
        lng: coordinates.lng,
        title: event.name,
        subtitle: `${when} · ${event.location?.name ?? ""}`,
      },
    ];
  });
}

/**
 * Options for the map's tile layer. detectRetina asks for sharper tiles on high-density
 * screens (phones), instead of stretching normal tiles until they look blurry.
 * @param {MapConfig} mapConfig - the validated map config
 * @returns {{maxZoom: number, attribution: string, detectRetina: boolean}} - options
 *   for leaflet.tileLayer
 */
export const tileLayerOptions = (mapConfig) => ({
  maxZoom: mapConfig.maxZoom,
  attribution: mapConfig.attribution,
  detectRetina: true,
});

/** Starts every marker's accessible name, so a pin is not mistaken for the list entry. */
export const MARKER_LABEL_PREFIX = "Map pin: ";

/**
 * Options for an event's marker. Leaflet names every marker image "Marker" unless
 * given an `alt`, so screen readers would announce each pin the same way; the event
 * name tells them apart, and the prefix tells a pin from the event's card in the list
 * (`title` is the hover tooltip).
 * @param {string} eventName - the event shown by the marker
 * @returns {{title: string, alt: string}} - options for leaflet.marker
 */
export const markerOptions = (eventName) => ({
  title: eventName,
  alt: `${MARKER_LABEL_PREFIX}${eventName}`,
});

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

/** Pins closer than this (in screen pixels) are merged into one cluster pin. */
const CLUSTER_RADIUS_PX = 60;
/** Cluster pin sizes, by how many events they hold (the plugin's own size classes). */
const CLUSTER_ICON_SIZE_PX = 40;
const MEDIUM_CLUSTER_MIN_EVENTS = 10;
const LARGE_CLUSTER_MIN_EVENTS = 100;

/**
 * Load the clustering plugin's script. It attaches itself to the global Leaflet (`L`),
 * so it must load after Leaflet; it is bundled from npm (leaflet.markercluster 1.5.x).
 * Its styles are imported at the top of this module.
 * @returns {Promise<void>} - resolves once `L.markerClusterGroup` exists
 */
export async function loadMarkerClustering() {
  await import("leaflet.markercluster");
}

/**
 * The size class of a cluster pin (small, medium or large), as the plugin styles it.
 * @param {number} eventCount - how many events the cluster holds
 * @returns {string} - "small", "medium" or "large"
 */
const clusterSize = (eventCount) => {
  if (eventCount >= LARGE_CLUSTER_MIN_EVENTS) return "large";
  if (eventCount >= MEDIUM_CLUSTER_MIN_EVENTS) return "medium";
  return "small";
};

/**
 * The pin of a cluster: its event count, plus text for screen readers saying what it
 * is and what pressing it does (it zooms in). Built as an element, not an HTML string.
 * @param {any} leaflet - the Leaflet library
 * @param {{getChildCount(): number}} cluster - the plugin's cluster
 * @returns {any} - a Leaflet divIcon
 */
export function clusterIcon(leaflet, cluster) {
  const eventCount = cluster.getChildCount();
  const content = createElementTree(
    "div",
    null,
    createElementTree("span", { "aria-hidden": "true" }, String(eventCount)),
    createElementTree(
      "span",
      { class: "visually-hidden" },
      `${eventCount} events here, zoom in to see them`,
    ),
  );
  return leaflet.divIcon({
    html: content,
    className: `marker-cluster marker-cluster-${clusterSize(eventCount)}`,
    iconSize: leaflet.point(CLUSTER_ICON_SIZE_PX, CLUSTER_ICON_SIZE_PX),
  });
}

/**
 * The layer the main map's pins go on: a clustering layer when the plugin is
 * available, otherwise a plain one (the map still works, pins may overlap).
 * @param {any} leaflet - the Leaflet library
 * @returns {any} - a Leaflet layer with addLayer / clearLayers
 */
export function createMarkerLayer(leaflet) {
  if (typeof leaflet.markerClusterGroup !== "function")
    return leaflet.layerGroup();
  return leaflet.markerClusterGroup({
    maxClusterRadius: CLUSTER_RADIUS_PX,
    showCoverageOnHover: false,
    iconCreateFunction: (cluster) => clusterIcon(leaflet, cluster),
  });
}

let leafletPromise = null;

/**
 * Inject Leaflet's CSS + script once and resolve with the library (Leaflet defines
 * itself as the global `window.L`; that name is the library's, not ours).
 * @param {MapConfig} config - where to load Leaflet from (URLs and integrity hashes)
 * @returns {Promise<any>} - the Leaflet library (`window.L`)
 */
export function loadLeaflet(config) {
  if (globalThis.L) return Promise.resolve(globalThis.L);
  leafletPromise ??= new Promise((resolve, reject) => {
    // `integrity`: the browser refuses a CDN copy whose contents differ from the
    // expected hash (a tampered file never runs); it requires a CORS fetch.
    document.head.append(
      createElementTree("link", {
        rel: "stylesheet",
        href: config.leafletCss,
        integrity: config.leafletCssIntegrity,
        crossorigin: INTEGRITY_CROSS_ORIGIN_MODE,
      }),
    );
    const script = createElementTree("script", {
      src: config.leafletJs,
      async: true,
      integrity: config.leafletJsIntegrity,
      crossorigin: INTEGRITY_CROSS_ORIGIN_MODE,
    });
    script.onload = () => resolve(globalThis.L);
    script.onerror = () => {
      leafletPromise = null;
      script.remove();
      reject(new Error("Map library failed to load"));
    };
    document.head.append(script);
  });
  return leafletPromise;
}

/**
 * A fingerprint of a set of pins: equal fingerprints mean the map would not change.
 * @param {{uri: string, lat: number, lng: number, title: string, subtitle: string}[]}
 *   markers - from buildMarkers
 * @returns {string} - the fingerprint
 */
export const markersFingerprint = (markers) =>
  JSON.stringify(
    markers.map(({ uri, lat, lng, title, subtitle }) => [
      uri,
      lat,
      lng,
      title,
      subtitle,
    ]),
  );

/**
 * Replace every pin on a layer at once. The clustering layer's bulk addLayers is the
 * plugin's documented way to refill it; a plain layer adds them one by one.
 * @param {any} layer - from createMarkerLayer
 * @param {any[]} pins - Leaflet markers
 * @returns {void}
 */
function replacePins(layer, pins) {
  layer.clearLayers();
  if (typeof layer.addLayers === "function") layer.addLayers(pins);
  else for (const pin of pins) layer.addLayer(pin);
}

/**
 * Draw one pin per marker on the layer, each with its popup.
 * @param {{leaflet: any, layer: any,
 *   markers: {uri: string, lat: number, lng: number, title: string, subtitle: string}[],
 *   onOpen: ((uri: string) => void)|undefined}} drawing - the Leaflet library, the
 *   layer from createMarkerLayer, the markers from buildMarkers, and what Details does
 * @returns {void}
 */
function drawPins({ leaflet, layer, markers, onOpen }) {
  replacePins(
    layer,
    markers.map((markerInfo) =>
      leaflet
        .marker(
          [markerInfo.lat, markerInfo.lng],
          markerOptions(markerInfo.title),
        )
        .bindPopup(markerPopup(markerInfo, onOpen)),
    ),
  );
}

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
 * The popup of an event's pin: its name, time and place, and a Details button.
 * @param {{uri: string, title: string, subtitle: string}} markerInfo - from buildMarkers
 * @param {((uri: string) => void)|undefined} onOpen - opens the event's detail pane
 * @returns {HTMLElement} - the popup content
 */
function markerPopup(markerInfo, onOpen) {
  return createElementTree(
    "div",
    null,
    createElementTree("strong", null, markerInfo.title),
    createElementTree("br"),
    createElementTree("span", null, markerInfo.subtitle),
    createElementTree("br"),
    createElementTree(
      "button",
      {
        type: "button",
        class: "btn",
        onclick: () => onOpen?.(markerInfo.uri),
      },
      "Details",
    ),
  );
}

/**
 * Create the map view. The map (Leaflet and its tiles) loads only once it comes onto
 * the screen: right away on wide screens, after scrolling down on phones, where it is
 * below the list. A placeholder holds its place meanwhile.
 * @param {HTMLElement} root - the element the map is drawn in (its children are replaced)
 * @param {{config: MapConfig, onOpen?: (uri: string) => void,
 *   load?: (mapConfig: MapConfig) => Promise<any>,
 *   loadClustering?: () => Promise<void>,
 *   waitUntilOnScreen?: (element: Element) => Promise<void>}} opts - `load` loads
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
  const mapConfig = assertMapConfig(config);
  let map = null;
  let layer = null;
  let leaflet = null;
  let initializing = null;
  let onScreen = null; // resolves once the map has come onto the screen
  let renderSequence = 0;
  // The pins on the map now; the app redraws on every state change, but rebuilding
  // identical pins (and re-fitting the view each time) makes the map jump.
  let shownFingerprint = null;

  /**
   * Load Leaflet and create the map once it is on screen (only the first call does).
   * @returns {Promise<object>} - the Leaflet map
   */
  async function ensureMap() {
    if (map) return map;
    if (!initializing) {
      root.replaceChildren(renderMapPlaceholder(MAP_WAITING_MESSAGE));
      initializing = (async () => {
        await (onScreen ??= waitUntilOnScreen(root));
        root.replaceChildren(
          renderMapPlaceholder(MAP_LOADING_MESSAGE, { isStatus: true }),
        );
        leaflet = await load(mapConfig);
        if (typeof leaflet.markerClusterGroup !== "function")
          await loadClustering().catch((error) =>
            console.warn("Map pins will not be grouped:", error),
          );
        const mapContainer = showMapContainer(root);
        map = leaflet
          .map(mapContainer)
          .setView(mapConfig.center, mapConfig.zoom);
        leaflet
          .tileLayer(mapConfig.tileUrl, tileLayerOptions(mapConfig))
          .addTo(map);
        layer = createMarkerLayer(leaflet).addTo(map);
        return map;
      })().catch((error) => {
        initializing = null;
        throw error;
      });
    }
    return initializing;
  }

  /**
   * Pin the events, loading the map first when needed (an error notice if it cannot).
   * @param {object[]} events - the EventViews to pin
   * @returns {Promise<void>} - resolves once the pins are drawn
   */
  async function show(events) {
    const sequence = ++renderSequence;
    try {
      await ensureMap();
    } catch {
      if (sequence !== renderSequence) return;
      root.replaceChildren(
        createElementTree(
          "p",
          { class: "notice notice--error", role: "alert" },
          "The map could not load (poor connection?). The list view still works.",
        ),
      );
      return;
    }
    if (sequence !== renderSequence) return;
    // Always re-measure: the map may have been hidden while another pane was open.
    map.invalidateSize();
    const markers = buildMarkers(events);
    const fingerprint = markersFingerprint(markers);
    if (fingerprint === shownFingerprint) return;
    shownFingerprint = fingerprint;
    drawPins({ leaflet, layer, markers, onOpen });
    if (markers.length)
      map.fitBounds(
        markers.map((markerInfo) => [markerInfo.lat, markerInfo.lng]),
        { maxZoom: 17, padding: [24, 24] },
      );
  }

  return { show };
}

/**
 * Small single-pin map used inside the event detail pane. Shares the Leaflet loader
 * (and therefore the browser's tile cache) with the main map.
 * @param {HTMLElement} root container; must be in the document before show() resolves
 * @param {{config: MapConfig, load?: (mapConfig: MapConfig) => Promise<any>}} options
 *   - the map settings, and the Leaflet loader (injected for tests)
 * @returns {{show(event: object): Promise<void>, destroy(): void}} - the pin map
 * @throws {TypeError} when the map config is incomplete
 */
export function createPinMap(root, { config, load = loadLeaflet }) {
  const mapConfig = assertMapConfig(config);
  let pinMap = null;
  let destroyed = false;

  /**
   * Render the pin for `event` (or a notice when it has no coordinates).
   * @param {object} event - the EventView to pin
   * @returns {Promise<void>} - resolves once the pin is drawn
   */
  async function show(event) {
    const coords = coordsOf(event);
    if (!coords) {
      root.replaceChildren(
        createElementTree(
          "p",
          { class: "muted detail__map-note" },
          "No map pin for this location.",
        ),
      );
      return;
    }
    root.replaceChildren(
      createElementTree("p", { role: "status" }, "Loading map…"),
    );
    let leaflet;
    try {
      leaflet = await load(mapConfig);
    } catch {
      if (!destroyed)
        root.replaceChildren(
          createElementTree(
            "p",
            { class: "notice notice--error", role: "alert" },
            "The map could not load.",
          ),
        );
      return;
    }
    if (destroyed) return;
    const mapElement = createElementTree("div", {
      class: "map",
      role: "img",
      "aria-label": `Map showing ${event.location?.name ?? "the event location"}`,
    });
    root.replaceChildren(mapElement);
    pinMap = leaflet.map(mapElement).setView([coords.lat, coords.lng], 17);
    leaflet
      .tileLayer(mapConfig.tileUrl, tileLayerOptions(mapConfig))
      .addTo(pinMap);
    leaflet
      .marker([coords.lat, coords.lng], markerOptions(event.name))
      .addTo(pinMap);
    pinMap.invalidateSize();
  }

  /** Release the Leaflet instance (call before discarding the container). */
  function destroy() {
    destroyed = true;
    pinMap?.remove?.();
    pinMap = null;
  }

  return { show, destroy };
}
