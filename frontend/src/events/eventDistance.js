/**
 * How far events are from the user: reading an event's map position, the great-circle
 * distance between two points, and "near me" ordering. Pure functions; the user's
 * position comes from geo.js and is passed in.
 *
 * coordinates.js (the valid latitude and longitude ranges) stays outside events/: the
 * lexicon validator, the record writer and the map config check coordinates too.
 * @module events/eventDistance
 */
import { isLatitude, isLongitude } from "../coordinates.js";

/** The Earth's mean radius, in kilometres (the haversine formula's sphere). */
const EARTH_RADIUS_KM = 6371;

/** Degrees in half a turn, for converting degrees to radians. */
const DEGREES_PER_HALF_TURN = 180;

/**
 * Tell whether an event's latitude or longitude field holds a value to parse.
 * @param {unknown} coordinateField - location.lat or location.lng (untrusted)
 * @returns {boolean} - false for missing (null/undefined) or empty-string values
 */
const hasCoordinateValue = (coordinateField) =>
  coordinateField != null && coordinateField !== "";

/**
 * Parse an event's string lat/lng into numbers.
 * @param {{location?: {lat?: string, lng?: string}}} event - an EventView (untrusted)
 * @returns {{lat: number, lng: number}|null} - the position, or null when it is
 *   absent or not a valid latitude and longitude
 */
export function coordsOf(event) {
  const eventLocation = event?.location;
  if (
    !eventLocation ||
    !hasCoordinateValue(eventLocation.lat) ||
    !hasCoordinateValue(eventLocation.lng)
  )
    return null;
  const lat = Number(eventLocation.lat);
  const lng = Number(eventLocation.lng);
  if (!isLatitude(lat) || !isLongitude(lng)) return null;
  return { lat, lng };
}

/**
 * Convert an angle from degrees to radians.
 * @param {number} degrees - the angle in degrees
 * @returns {number} - the angle in radians
 */
const toRadians = (degrees) => (degrees * Math.PI) / DEGREES_PER_HALF_TURN;

/**
 * Great-circle distance in km (haversine).
 * @param {{lat: number, lng: number}} pointA - one position, in decimal degrees
 * @param {{lat: number, lng: number}} pointB - the other position
 * @returns {number} - the distance between them, in kilometres
 */
export function haversineKm(pointA, pointB) {
  const latitudeDelta = toRadians(pointB.lat - pointA.lat);
  const longitudeDelta = toRadians(pointB.lng - pointA.lng);
  const haversineTerm =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(pointA.lat)) *
      Math.cos(toRadians(pointB.lat)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(haversineTerm)));
}

/**
 * Sort events nearest-first from `origin`; events without coordinates go last (stable).
 * @param {object[]} events - the events to sort
 * @param {{lat: number, lng: number}} origin - the user's position
 * @returns {object[]} - copies annotated with `distanceKm` (null when unknown)
 */
export function sortByDistance(events, origin) {
  return events
    .map((event, originalIndex) => {
      const coordinates = coordsOf(event);
      const distanceKm = coordinates ? haversineKm(origin, coordinates) : null;
      return { event: { ...event, distanceKm }, originalIndex };
    })
    .sort((first, second) => {
      const firstDistance = first.event.distanceKm ?? Infinity;
      const secondDistance = second.event.distanceKm ?? Infinity;
      // Equal distances (including "unknown") keep their original order.
      return firstDistance === secondDistance
        ? first.originalIndex - second.originalIndex
        : firstDistance - secondDistance;
    })
    .map((entry) => entry.event);
}
