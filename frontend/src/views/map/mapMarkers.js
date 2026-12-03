/**
 * The main map's pins: which events get one, how each is labelled, its popup, and the
 * clustering that merges nearby pins into one numbered pin (Leaflet.markercluster), so
 * pins never overlap and each stays a touch target big enough to tap (WCAG 2.5.8, at
 * least 24px).
 * @module views/map/mapMarkers
 */
// The clustering plugin's styles are bundled into the main stylesheet: they are tiny
// (under 2 KB), and as their own files, fetched only once this script had run, they
// added a step to the chain of requests on every page load. Only the plugin's script
// waits (see loadMarkerClustering), because it needs Leaflet to be loaded first.
import "leaflet.markercluster/dist/MarkerCluster.css";
import "leaflet.markercluster/dist/MarkerCluster.Default.css";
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

/**
 * The popup of an event's pin: its name, time and place, and a Details button.
 * @param {MarkerInfo} markerInfo - from buildMarkers
 * @param {((uri: string) => void)|undefined} onOpen - opens the event's detail pane
 * @returns {HTMLElement} - the popup content
 */
export function markerPopup(markerInfo, onOpen) {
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
        class: "button",
        onclick: () => onOpen?.(markerInfo.uri),
      },
      "Details",
    ),
  );
}

/**
 * Draw one pin per marker on the layer, each with its popup.
 * @param {{leaflet: any, layer: any, markers: MarkerInfo[],
 *   onOpen: ((uri: string) => void)|undefined}} drawing - the Leaflet library, the
 *   layer from createMarkerLayer, the markers from buildMarkers, and what Details does
 * @returns {void}
 */
export function drawPins({ leaflet, layer, markers, onOpen }) {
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
