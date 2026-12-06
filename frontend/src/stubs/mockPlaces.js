/**
 * TEST INFRASTRUCTURE (permanent): the place search of the `?mock` AppView
 * (stubs/mockApi.js), answering like the backend's GET /api/places
 * (backend/api/places.py), which asks Photon (OpenStreetMap data) for campus places.
 *
 * Offline there is no Photon, so the mock's places are the places of its sample events
 * (stubs/mockEventDefinitions.js) that have a map position: no place list of its own.
 * @module stubs/mockPlaces
 */
import { MOCK_EVENT_DEFINITIONS } from "./mockEventDefinitions.js";

/** Fewest characters (besides spaces) a search needs, as the backend requires. */
const MIN_MOCK_PLACE_QUERY_LENGTH = 2;

/** GET /api/places's 422 detail for a short query, as the backend words it. */
export const MOCK_PLACE_QUERY_TOO_SHORT_DETAIL = `q must have at least ${MIN_MOCK_PLACE_QUERY_LENGTH} characters besides spaces`;

/**
 * The place of one sample event, shaped like the backend's PlaceSuggestion.
 * @param {{name?: string, address?: string, lat?: string, lng?: string}} [location] -
 *   the event's location
 * @returns {{name: string, address: string|null, lat: number, lng: number,
 *   kind: null}|null} - the place, or null when it has no name or no map position
 */
function placeOfLocation(location) {
  const latitude = Number.parseFloat(location?.lat);
  const longitude = Number.parseFloat(location?.lng);
  if (
    !location?.name ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  )
    return null;
  return {
    name: location.name,
    address: location.address ?? null,
    lat: latitude,
    lng: longitude,
    kind: null,
  };
}

/**
 * Every place of the sample events, each named once. A sample event keeps its
 * location in its recordFields (see MockEventDefinition in mockEventDefinitions.js).
 * @param {{recordFields?: {location?: object}}[]} [eventDefinitions] - the sample
 *   events
 * @returns {object[]} - the places, in the samples' order
 */
export function mockPlaces(eventDefinitions = MOCK_EVENT_DEFINITIONS) {
  const placesByName = new Map();
  for (const eventDefinition of eventDefinitions) {
    const place = placeOfLocation(eventDefinition?.recordFields?.location);
    if (place && !placesByName.has(place.name))
      placesByName.set(place.name, place);
  }
  return [...placesByName.values()];
}

/**
 * Answer GET /api/places: the sample places whose name contains the query (ignoring
 * case), or the backend's problem with a query too short to search.
 * @param {URLSearchParams} searchParameters - the request's query string
 * @param {object[]} [places] - the places to search (the sample places by default)
 * @returns {{places: object[]|null, problem: string|null}} - the matches, or the
 *   problem when the query is refused
 */
export function searchMockPlaces(searchParameters, places = mockPlaces()) {
  const query = (searchParameters.get("q") ?? "").trim().toLowerCase();
  if (query.length < MIN_MOCK_PLACE_QUERY_LENGTH)
    return { places: null, problem: MOCK_PLACE_QUERY_TOO_SHORT_DETAIL };
  return {
    places: places.filter((place) => place.name.toLowerCase().includes(query)),
    problem: null,
  };
}
