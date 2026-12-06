/**
 * TEST INFRASTRUCTURE (permanent): the address search of the `?mock` AppView
 * (stubs/mockApi.js), answering like the backend's GET /api/addresses
 * (backend/api/addresses.py), which asks Photon (OpenStreetMap data) for street
 * addresses anywhere.
 *
 * Offline there is no Photon, so the mock's addresses are the addresses of its sample
 * events (stubs/mockEventDefinitions.js) that have a map position: no address list of
 * its own.
 * @module stubs/mockAddresses
 */
import { MOCK_EVENT_DEFINITIONS } from "./mockEventDefinitions.js";

/** Fewest characters (besides spaces) a search needs, as the backend requires. */
const MIN_MOCK_ADDRESS_QUERY_LENGTH = 3;

/** GET /api/addresses's 422 detail for a short query, as the backend words it. */
export const MOCK_ADDRESS_QUERY_TOO_SHORT_DETAIL = `q must have at least ${MIN_MOCK_ADDRESS_QUERY_LENGTH} characters besides spaces`;

/**
 * The address of one sample event, shaped like the backend's AddressSuggestion.
 * @param {{address?: string, lat?: string, lng?: string}} [location] - the event's
 *   location
 * @returns {{address: string, lat: number, lng: number}|null} - the address, or null
 *   when it has no address or no map position
 */
function addressOfLocation(location) {
  const latitude = Number.parseFloat(location?.lat);
  const longitude = Number.parseFloat(location?.lng);
  if (
    !location?.address ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude)
  )
    return null;
  return { address: location.address, lat: latitude, lng: longitude };
}

/**
 * Every address of the sample events, each once. A sample event keeps its location in
 * its recordFields (see MockEventDefinition in mockEventDefinitions.js).
 * @param {{recordFields?: {location?: object}}[]} [eventDefinitions] - the sample
 *   events
 * @returns {{address: string, lat: number, lng: number}[]} - the addresses, in the
 *   samples' order
 */
export function mockAddresses(eventDefinitions = MOCK_EVENT_DEFINITIONS) {
  const suggestionsByAddress = new Map();
  for (const eventDefinition of eventDefinitions) {
    const suggestion = addressOfLocation(
      eventDefinition?.recordFields?.location,
    );
    if (suggestion && !suggestionsByAddress.has(suggestion.address))
      suggestionsByAddress.set(suggestion.address, suggestion);
  }
  return [...suggestionsByAddress.values()];
}

/**
 * Answer GET /api/addresses: the sample addresses containing the query (ignoring
 * case), or the backend's problem with a query too short to search.
 * @param {URLSearchParams} searchParameters - the request's query string
 * @param {{address: string}[]} [addresses] - the addresses to search (the sample
 *   addresses by default)
 * @returns {{addresses: object[]|null, problem: string|null}} - the matches, or the
 *   problem when the query is refused
 */
export function searchMockAddresses(
  searchParameters,
  addresses = mockAddresses(),
) {
  const query = (searchParameters.get("q") ?? "").trim().toLowerCase();
  if (query.length < MIN_MOCK_ADDRESS_QUERY_LENGTH)
    return { addresses: null, problem: MOCK_ADDRESS_QUERY_TOO_SHORT_DETAIL };
  return {
    addresses: addresses.filter((suggestion) =>
      suggestion.address.toLowerCase().includes(query),
    ),
    problem: null,
  };
}
