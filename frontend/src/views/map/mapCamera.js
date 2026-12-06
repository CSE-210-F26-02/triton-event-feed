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
 * Whether the map can move. A hidden map (0×0, e.g. while My subscriptions takes its
 * place) cannot fly anywhere: Leaflet's flight maths divides by its size.
 * followMapSize puts the camera right once it shows again.
 * @param {any} map - the Leaflet map (its size as last measured)
 * @returns {boolean} - true when the map has a size
 */
function canMove(map) {
  const size = map.getSize();
  return size.x > 0 && size.y > 0;
}

/**
 * Frame all the pins.
 * @param {MainMap} mainMap - the map view (its map is loaded)
 * @param {{animate?: boolean}} [options] - fly there (unless motion is reduced)
 * @returns {void}
 */
export function fitPins(mainMap, { animate = false } = {}) {
  if (!mainMap.pins.size || !canMove(mainMap.map)) return;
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
 * Fly to the open event's pin (when it is on the map), then fan out its cluster if it
 * is still in one (revealPin).
 * @param {MainMap} mainMap - the map view (its map is loaded)
 * @returns {void}
 */
export function zoomToSelected(mainMap) {
  const { map, mapConfig, layer } = mainMap;
  const pin = mainMap.pins.get(mainMap.selectedUri);
  if (!pin || !canMove(map)) return;
  const zoom = Math.max(map.getZoom(), Math.min(FOCUS_ZOOM, mapConfig.maxZoom));
  if (typeof layer.getVisibleParent === "function")
    map.once("moveend", () => revealPin(mainMap, pin, zoom));
  moveTo(map, pin.getLatLng(), zoom);
}

/**
 * Fly the map to a place (or jump there when the user asks for less motion).
 * @param {any} map - the Leaflet map
 * @param {any} latLng - where to centre it
 * @param {number} zoom - the zoom to land at
 * @returns {void}
 */
function moveTo(map, latLng, zoom) {
  if (prefersReducedMotion()) map.setView(latLng, zoom, { animate: false });
  else map.flyTo(latLng, zoom, { duration: FLIGHT_SECONDS });
}

/**
 * Once the flight to a pin has landed, make sure the pin itself shows. Events close
 * together stay in one cluster until the map is close enough: while the pin is in a
 * cluster the map zooms in a step more, and at the closest zoom the cluster fans out
 * (spiderfy). A move that ends short of the flight's zoom (the map resizing as the
 * details open) is not the landing, so this waits for the next one; it gives up when
 * another event opens or the map goes back to the overview. (The plugin's own
 * zoomToShowLayer loses pins when its zoom runs into this flight, so it is not used.)
 * @param {MainMap} mainMap - the map view
 * @param {any} pin - the open event's pin
 * @param {number} zoom - the zoom the flight lands at
 * @returns {void}
 */
function revealPin(mainMap, pin, zoom) {
  const { map, layer } = mainMap;
  const isCurrent =
    !mainMap.showingOverview && mainMap.pins.get(mainMap.selectedUri) === pin;
  if (!isCurrent) return;
  const again = () => map.once("moveend", () => revealPin(mainMap, pin, zoom));
  if (map.getZoom() < zoom) return again();
  const cluster = layer.getVisibleParent(pin);
  if (!cluster || cluster === pin) return;
  if (map.getZoom() < map.getMaxZoom()) {
    again();
    moveTo(map, pin.getLatLng(), map.getZoom() + 1);
  } else cluster.spiderfy();
}

/**
 * Keep the map's size right when its box changes size (the window, or the layout
 * around it), and keep all the pins framed while no event is open. When a hidden map
 * shows again with an event open, it goes to that event's pin.
 * @param {MainMap} mainMap - the map view (its map is loaded)
 * @returns {void}
 */
export function followMapSize(mainMap) {
  if (typeof globalThis.ResizeObserver !== "function") return;
  let wasHidden = false;
  new globalThis.ResizeObserver(() => {
    mainMap.map.invalidateSize();
    if (!canMove(mainMap.map)) {
      wasHidden = true;
      return;
    }
    if (mainMap.showingOverview) fitPins(mainMap);
    else if (wasHidden) zoomToSelected(mainMap);
    wasHidden = false;
  }).observe(mainMap.root);
}
