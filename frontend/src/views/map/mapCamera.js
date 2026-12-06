/**
 * The main map's camera (#13): framing all the pins, flying to an open event's pin and
 * back, and keeping the map's size right. Loaded with Leaflet (views/map/mapView.js),
 * as only a loaded map needs it.
 * @module views/map/mapCamera
 */
import { PIN_ANCHOR, PIN_SIZE } from "./mapMarkers.js";

/** @typedef {import("./mapView.js").MainMap} MainMap */

/** How the map frames its pins: never closer than street level, with a margin. */
const FIT_PINS_MAX_ZOOM = 17;
const FIT_PINS_PADDING_PX = 24;

/** How close the map flies to an open event's pin (or the tiles' limit, if lower). */
const FOCUS_ZOOM = 18;

/** How long the map's flights take, in seconds. */
const FLIGHT_SECONDS = 0.7;

/** Set when the user asks for less motion: the map then jumps instead of flying. */
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Room to keep around the pins when framing them. Leaflet frames the pins' tips, so
 * each side also leaves room for the part of the pin that sticks out past its tip.
 */
const FIT_PINS_PADDING = Object.freeze({
  paddingTopLeft: [
    FIT_PINS_PADDING_PX + PIN_ANCHOR[0],
    FIT_PINS_PADDING_PX + PIN_ANCHOR[1],
  ],
  paddingBottomRight: [
    FIT_PINS_PADDING_PX + PIN_SIZE[0] - PIN_ANCHOR[0],
    FIT_PINS_PADDING_PX + PIN_SIZE[1] - PIN_ANCHOR[1],
  ],
});

/**
 * Whether the user asked for less motion (the map then jumps instead of flying).
 * @returns {boolean} - true when reduced motion is preferred
 */
const prefersReducedMotion = () =>
  Boolean(globalThis.matchMedia?.(REDUCED_MOTION_QUERY).matches);

/**
 * Frame all the pins.
 * @param {MainMap} mainMap - the map view (its map is loaded)
 * @param {{animate?: boolean}} [options] - fly there (unless motion is reduced)
 * @returns {void}
 */
export function fitPins(mainMap, { animate = false } = {}) {
  if (!mainMap.pins.size) return;
  const bounds = [...mainMap.pins.values()].map((pin) => pin.getLatLng());
  const options = {
    maxZoom: FIT_PINS_MAX_ZOOM,
    ...FIT_PINS_PADDING,
  };
  if (animate && !prefersReducedMotion())
    mainMap.map.flyToBounds(bounds, { ...options, duration: FLIGHT_SECONDS });
  else mainMap.map.fitBounds(bounds, { ...options, animate: false });
}

/**
 * Fly to the open event's pin (when it is on the map). Events at the same place stay in
 * one cluster however close the map gets, so the cluster then fans out to show the pin.
 * @param {MainMap} mainMap - the map view (its map is loaded)
 * @returns {void}
 */
export function zoomToSelected(mainMap) {
  const { map, mapConfig, layer } = mainMap;
  const pin = mainMap.pins.get(mainMap.selectedUri);
  if (!pin) return;
  const zoom = Math.max(map.getZoom(), Math.min(FOCUS_ZOOM, mapConfig.maxZoom));
  if (typeof layer.zoomToShowLayer === "function")
    map.once("moveend", () => {
      // Unless another event opened meanwhile.
      if (mainMap.pins.get(mainMap.selectedUri) === pin)
        layer.zoomToShowLayer(pin);
    });
  if (prefersReducedMotion())
    map.setView(pin.getLatLng(), zoom, { animate: false });
  else map.flyTo(pin.getLatLng(), zoom, { duration: FLIGHT_SECONDS });
}

/**
 * Keep the map's size right when its box changes size (the window, or the layout
 * around it), and keep all the pins framed while no event is open.
 * @param {MainMap} mainMap - the map view (its map is loaded)
 * @returns {void}
 */
export function followMapSize(mainMap) {
  if (typeof globalThis.ResizeObserver !== "function") return;
  new globalThis.ResizeObserver(() => {
    mainMap.map.invalidateSize();
    if (mainMap.showingOverview) fitPins(mainMap);
  }).observe(mainMap.root);
}
