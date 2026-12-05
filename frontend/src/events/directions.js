/**
 * "Get directions" (#21): links that open an event's place in a map app the user already
 * has, so they can plan the route there. We never route ourselves and need no API keys.
 *
 * The Google Maps and Apple Maps links are "universal links": on a phone with the app
 * installed they open the app, elsewhere they open the website. The OpenStreetMap link
 * (osmUrl) is also the place link on the event card and the detail pane.
 * @module events/directions
 */

import { coordsOf } from "./eventDistance.js";

/** OpenStreetMap, for the place link (no app or API key needed). */
const OPEN_STREET_MAP_URL = "https://www.openstreetmap.org/";
/** OpenStreetMap zoom level for an exact pin (street level). */
const OPEN_STREET_MAP_PIN_ZOOM = 18;

/** Google Maps directions to a destination (Maps URLs API, no key needed). */
const GOOGLE_MAPS_DIRECTIONS_URL = "https://www.google.com/maps/dir/";
/** Apple Maps (opens the Maps app on Apple devices). */
const APPLE_MAPS_URL = "https://maps.apple.com/";

/** Toast texts for "Copy coordinates". */
export const COORDINATES_COPIED_MESSAGE = "Copied coordinates.";
export const COORDINATES_COPY_FAILED_MESSAGE =
  "Could not copy the coordinates.";

/**
 * @typedef {object} DirectionLinks
 * @property {string|null} googleMaps - directions in Google Maps
 * @property {string|null} appleMaps - the place in Apple Maps, ready for directions
 * @property {string|null} openStreetMap - the place on OpenStreetMap
 * @property {string|null} coordinatesText - "lat, lng", for "Copy coordinates"
 */

/** No way to locate the event: every link missing. */
const NO_DIRECTION_LINKS = Object.freeze({
  googleMaps: null,
  appleMaps: null,
  openStreetMap: null,
  coordinatesText: null,
});

/**
 * OpenStreetMap link: exact pin when lat/lng exist, else an address search, else null.
 * @param {{location?: {lat?: string, lng?: string, address?: string}}} event - a
 *   display event (untrusted values are checked)
 * @returns {string|null} - the link, or null when the event cannot be located
 */
export function osmUrl(event) {
  const coordinates = coordsOf(event);
  if (coordinates)
    return `${OPEN_STREET_MAP_URL}?mlat=${coordinates.lat}&mlon=${coordinates.lng}#map=${OPEN_STREET_MAP_PIN_ZOOM}/${coordinates.lat}/${coordinates.lng}`;
  const address = event?.location?.address;
  return address
    ? `${OPEN_STREET_MAP_URL}search?query=${encodeURIComponent(address)}`
    : null;
}

/**
 * Links for an event at a known map position; Apple Maps labels the pin with its name.
 * @param {{lat: number, lng: number}} coordinates - the checked position
 * @param {string} placeName - the location's name ("" when it has none)
 * @param {object} event - the event (for the OpenStreetMap link)
 * @returns {DirectionLinks} - every link, built from the coordinates
 */
function linksForCoordinates(coordinates, placeName, event) {
  const coordinatePair = `${coordinates.lat},${coordinates.lng}`;
  const googleParameters = new URLSearchParams({
    api: "1",
    destination: coordinatePair,
  });
  const appleParameters = new URLSearchParams({ ll: coordinatePair });
  appleParameters.set("q", placeName || coordinatePair);
  return {
    googleMaps: `${GOOGLE_MAPS_DIRECTIONS_URL}?${googleParameters}`,
    appleMaps: `${APPLE_MAPS_URL}?${appleParameters}`,
    openStreetMap: osmUrl(event),
    coordinatesText: `${coordinates.lat}, ${coordinates.lng}`,
  };
}

/**
 * Links for an event without a map position, searching for its name and address.
 * @param {string} placeText - e.g. "Price Center, 9500 Gilman Dr"
 * @param {object} event - the event (for the OpenStreetMap link)
 * @returns {DirectionLinks} - search links (no coordinates to copy)
 */
function linksForPlaceText(placeText, event) {
  const googleParameters = new URLSearchParams({
    api: "1",
    destination: placeText,
  });
  const appleParameters = new URLSearchParams({ daddr: placeText });
  return {
    googleMaps: `${GOOGLE_MAPS_DIRECTIONS_URL}?${googleParameters}`,
    appleMaps: `${APPLE_MAPS_URL}?${appleParameters}`,
    openStreetMap: osmUrl(event),
    coordinatesText: null,
  };
}

/**
 * Build the "Get directions" links for an event: from its map position when it has a
 * valid one, otherwise from its place name and address.
 * @param {{location?: {lat?: string, lng?: string, name?: string, address?: string}}}
 *   event - a display event (untrusted values are checked)
 * @returns {DirectionLinks} - the links (all null when the event cannot be located)
 */
export function directionLinks(event) {
  const coordinates = coordsOf(event);
  const placeName =
    typeof event?.location?.name === "string" ? event.location.name.trim() : "";
  if (coordinates) return linksForCoordinates(coordinates, placeName, event);
  const address =
    typeof event?.location?.address === "string"
      ? event.location.address.trim()
      : "";
  const placeText = [placeName, address].filter(Boolean).join(", ");
  return placeText ? linksForPlaceText(placeText, event) : NO_DIRECTION_LINKS;
}

/**
 * Copy "lat, lng" to the clipboard and say whether it worked.
 * @param {string} coordinatesText - e.g. "32.8797, -117.2362"
 * @param {{toast: (message: string, options?: object) => void,
 *   clipboard?: {writeText(text: string): Promise<void>}}} dependencies - shows the
 *   outcome; the clipboard is injected for tests
 * @returns {Promise<boolean>} - true when the coordinates were copied
 */
export async function copyCoordinates(
  coordinatesText,
  { toast, clipboard = globalThis.navigator?.clipboard },
) {
  try {
    if (typeof coordinatesText !== "string" || coordinatesText === "")
      throw new TypeError("No coordinates to copy.");
    await clipboard.writeText(coordinatesText);
    toast(COORDINATES_COPIED_MESSAGE);
    return true;
  } catch {
    toast(COORDINATES_COPY_FAILED_MESSAGE, { kind: "error" });
    return false;
  }
}
