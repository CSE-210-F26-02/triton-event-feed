/**
 * The main map's pins: which events get one, how each is labelled and drawn, and the
 * clustering that merges nearby pins into one numbered pin (Leaflet.markercluster), so
 * pins never overlap and each stays a touch target big enough to tap (WCAG 2.5.8, at
 * least 24px).
 * @module views/map/mapMarkers
 */
// The clustering plugin's styles are imported by views/map/mapView.js (into the main
// stylesheet); this module loads with Leaflet.
import { createElementTree } from "../../dom.js";
import { coordsOf } from "../../events/eventDistance.js";
import { formatTimeWindow } from "../../events/eventFormat.js";

/**
 * @typedef {{uri: string, lat: number, lng: number, title: string, subtitle: string}}
 *   MarkerInfo  One pin: the event's URI, position, name and "time · place" line.
 */

/** Starts every marker's accessible name, so a pin is not mistaken for the list entry. */
export const MARKER_LABEL_PREFIX = "Map pin: ";

/** Pins closer than this (in screen pixels) are merged into one cluster pin. */
const CLUSTER_RADIUS_PX = 60;
/** Cluster pin sizes, by how many events they hold (the plugin's own size classes). */
const CLUSTER_ICON_SIZE_PX = 40;
const MEDIUM_CLUSTER_MIN_EVENTS = 10;
const LARGE_CLUSTER_MIN_EVENTS = 100;

/**
 * Pure: events → marker descriptors (only events with valid coordinates).
 * @param {object[]} events - the EventViews to pin
 * @param {{locale?: string, timeZone?: string}} [options] - how to format each
 *   marker's time window
 * @returns {MarkerInfo[]} - one marker per event with a valid position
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

/**
 * A fingerprint of a set of pins: equal fingerprints mean the map would not change.
 * @param {MarkerInfo[]} markers - from buildMarkers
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

/** A pin's size and the point of its tip, in pixels (the teardrop drawn in CSS, #13). */
export const PIN_SIZE = Object.freeze([26, 32]);
export const PIN_ANCHOR = Object.freeze([13, 30]);

/** The pin's class, and the extra class of the selected event's (red) pin. */
const PIN_CLASS = "event-map-pin";
const SELECTED_PIN_CLASS = "event-map-pin--selected";

/** Lifts the selected pin above the others. */
const SELECTED_PIN_Z_OFFSET = 1000;

/**
 * The icon of an event's pin: a teardrop drawn in CSS, red for the selected event.
 * @param {any} leaflet - the Leaflet library
 * @param {boolean} isSelected - whether the pin is the open event's
 * @returns {any} - a Leaflet divIcon
 */
export const pinIcon = (leaflet, isSelected) =>
  leaflet.divIcon({
    className: isSelected ? `${PIN_CLASS} ${SELECTED_PIN_CLASS}` : PIN_CLASS,
    iconSize: [...PIN_SIZE],
    iconAnchor: [...PIN_ANCHOR],
  });

/**
 * Give a pin's element its accessible name. A divIcon is not an image, so Leaflet's
 * `alt` does not reach it; Leaflet creates the element again whenever the pin comes
 * back onto the map (out of a cluster) or its icon changes, so this runs each time.
 * @param {any} pin - a Leaflet marker
 * @returns {void}
 */
function labelPin(pin) {
  pin.getElement?.()?.setAttribute("aria-label", pin.options.alt);
}

/**
 * Show a pin as selected (red, above the others) or not.
 * @param {any} leaflet - the Leaflet library
 * @param {any} pin - a Leaflet marker from drawPins (nothing happens without one)
 * @param {boolean} isSelected - whether it is the open event's pin
 * @returns {void}
 */
export function markPin(leaflet, pin, isSelected) {
  if (!pin) return;
  pin.setIcon(pinIcon(leaflet, isSelected));
  pin.setZIndexOffset(isSelected ? SELECTED_PIN_Z_OFFSET : 0);
  labelPin(pin);
}

/**
 * Draw one pin per marker on the layer. Pressing a pin opens its event (there are no
 * popups: the event's details open beside the map, #13).
 * @param {{leaflet: any, layer: any, markers: MarkerInfo[],
 *   onOpen: ((uri: string) => void)|undefined, selectedUri?: string|null}} drawing -
 *   the Leaflet library, the layer from createMarkerLayer, the markers from
 *   buildMarkers, what pressing a pin does, and the open event (its pin is red)
 * @returns {Map<string, any>} - the pins, by event URI
 */
export function drawPins({
  leaflet,
  layer,
  markers,
  onOpen,
  selectedUri = null,
}) {
  const pins = new Map();
  for (const markerInfo of markers) {
    const isSelected = markerInfo.uri === selectedUri;
    const options = markerOptions(markerInfo.title);
    const pin = leaflet
      .marker([markerInfo.lat, markerInfo.lng], {
        ...options,
        alt: `${options.alt}, ${markerInfo.subtitle}`,
        icon: pinIcon(leaflet, isSelected),
        zIndexOffset: isSelected ? SELECTED_PIN_Z_OFFSET : 0,
      })
      .on("add", () => labelPin(pin))
      .on("click", () => onOpen?.(markerInfo.uri));
    pins.set(markerInfo.uri, pin);
  }
  replacePins(layer, [...pins.values()]);
  return pins;
}
