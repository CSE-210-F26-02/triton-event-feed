/**
 * TEST INFRASTRUCTURE (permanent): the filters of GET /api/events, re-implemented for
 * the `?mock` stand-in of the backend (stubs/mockApi.js). Every rule mirrors the real
 * backend, so a story run against `?mock` sees the same events it would see against
 * the backend:
 *   - backend/api/events.py (EventListParameters, _merge_tags, _event_query) reads the
 *     query string;
 *   - `filter_clauses` and `bounding_box_clauses` in
 *     backend/store/sqlite/event_filters.py decide which events match;
 *     `build_search_text` in backend/store/sqlite/search_text.py decides what ?q=
 *     searches.
 * fixtures/event-query/contract.json pins these rules: tests/eventQueryMatcher.test.js
 * runs every case in it against this module, and the same cases describe what the
 * backend answers.
 *
 * Sorting and paging (?sort=, ?limit=, ?cursor=) are not filters and are not handled
 * here: the mock's handful of events always fit on one page.
 * @module stubs/eventQueryMatcher
 */
import { normalizeTag } from "../records/tags.js";

/** Query parameter names of GET /api/events (EventListParameters in the backend). */
export const EVENT_LIST_PARAMETERS = Object.freeze({
  TAG: "tag",
  TAGS: "tags",
  GROUP: "group",
  SEARCH_TEXT: "q",
  STARTS_BEFORE: "before",
  ENDS_AFTER: "after",
  BOUNDING_BOX: "bbox",
});

/** What separates the tags of one ?tags= value ("music,art"), as in the backend. */
const TAGS_PARAMETER_SEPARATOR = ",";

/** What separates the four edges of ?bbox= ("west,south,east,north"). */
const BOUNDING_BOX_SEPARATOR = ",";

/** How many numbers ?bbox= holds: west, south, east, north. */
const BOUNDING_BOX_EDGE_COUNT = 4;

/** Latitude and longitude limits, in degrees (BoundingBox in backend/models.py). */
const LATITUDE_LIMIT_DEGREES = 90;
const LONGITUDE_LIMIT_DEGREES = 180;

/** What ?q= searches joins its fields with, like `build_search_text` in the backend. */
const SEARCH_FIELD_SEPARATOR = "\n";

/**
 * @typedef {{west: number, south: number, east: number, north: number}} BoundingBox
 */

/**
 * The filters of one GET /api/events request. Times are in milliseconds since 1970;
 * null means "not filtered by this".
 * @typedef {object} EventListQuery
 * @property {string[]} tags - normalized tags; an event with any of them matches
 * @property {string|null} group - the group record's AT URI the event must belong to
 * @property {string|null} searchText - lower-case text the event's text must contain
 * @property {number|null} startsBeforeMilliseconds - the event must start before this
 * @property {number|null} endsAfterMilliseconds - the event must end at or after this
 * @property {BoundingBox|null} boundingBox - the map area the event must lie in
 */

/**
 * Every requested tag, from repeated ?tag= values and comma-separated ?tags= values,
 * normalized; empty ones are dropped (`_merge_tags` in backend/api/events.py and
 * `filter_clauses` in backend/store/sqlite/event_filters.py).
 * @param {URLSearchParams} searchParameters - the request's query string
 * @returns {string[]} - the normalized tags
 */
export function requestedTags(searchParameters) {
  const separatedTags = searchParameters
    .getAll(EVENT_LIST_PARAMETERS.TAGS)
    .flatMap((tagsValue) => tagsValue.split(TAGS_PARAMETER_SEPARATOR));
  return [
    ...searchParameters.getAll(EVENT_LIST_PARAMETERS.TAG),
    ...separatedTags,
  ]
    .map(normalizeTag)
    .filter(Boolean);
}

/**
 * Parse an optional timestamp parameter.
 * @param {string|null} timestampText - the parameter's value, or null when absent
 * @returns {{milliseconds: number|null, valid: boolean}} - the time (null when
 *   absent), and whether the value was usable
 */
export function parseOptionalTimestamp(timestampText) {
  if (timestampText === null) return { milliseconds: null, valid: true };
  const milliseconds = Date.parse(timestampText);
  return Number.isFinite(milliseconds)
    ? { milliseconds, valid: true }
    : { milliseconds: null, valid: false };
}

/**
 * Parse a decimal number written as text, like Python's float(): surrounding spaces
 * are allowed, anything else that is not a number is not.
 * @param {unknown} decimalText - the number as written, e.g. " -117.25" (untrusted)
 * @returns {number} - the number, or NaN when it is not one
 */
export const parseDecimalText = (decimalText) =>
  typeof decimalText === "string" && decimalText.trim() !== ""
    ? Number(decimalText)
    : Number.NaN;

/**
 * Whether bounding box edges are finite and in range (BoundingBox._check_bounds).
 * @param {BoundingBox} boundingBox - the parsed edges
 * @returns {boolean} - true when -90 <= south <= north <= 90 and both longitudes are
 *   within -180..180
 */
function isBoundingBoxInRange({ west, south, east, north }) {
  const allFinite = [west, south, east, north].every(Number.isFinite);
  const latitudesInRange =
    -LATITUDE_LIMIT_DEGREES <= south &&
    south <= north &&
    north <= LATITUDE_LIMIT_DEGREES;
  const longitudesInRange = [west, east].every(
    (longitude) => Math.abs(longitude) <= LONGITUDE_LIMIT_DEGREES,
  );
  return allFinite && latitudesInRange && longitudesInRange;
}

/**
 * Parse the optional ?bbox= parameter (BoundingBox.from_param in backend/models.py).
 * @param {string|null} boundingBoxText - "west,south,east,north", or null when absent
 * @returns {{boundingBox: BoundingBox|null, valid: boolean}} - the area (null when
 *   absent), and whether the value was usable
 */
export function parseOptionalBoundingBox(boundingBoxText) {
  if (boundingBoxText === null) return { boundingBox: null, valid: true };
  const edges = boundingBoxText
    .split(BOUNDING_BOX_SEPARATOR)
    .map(parseDecimalText);
  if (edges.length !== BOUNDING_BOX_EDGE_COUNT)
    return { boundingBox: null, valid: false };
  const [west, south, east, north] = edges;
  const boundingBox = { west, south, east, north };
  return isBoundingBoxInRange(boundingBox)
    ? { boundingBox, valid: true }
    : { boundingBox: null, valid: false };
}

/**
 * Read the filters of a GET /api/events query string, the way the backend does.
 * @param {URLSearchParams} searchParameters - the request's query string
 * @param {number|null} defaultEndsAfterMilliseconds - the cutoff used when ?after= is
 *   absent (the backend: now minus the grace period, which hides ended events); null
 *   applies no cutoff
 * @returns {{query: EventListQuery|null, problem: string|null}} - the filters, or the
 *   reason the backend would refuse the request (422)
 */
export function parseEventListQuery(
  searchParameters,
  defaultEndsAfterMilliseconds,
) {
  const parameter = (name) => searchParameters.get(name);
  const startsBefore = parseOptionalTimestamp(
    parameter(EVENT_LIST_PARAMETERS.STARTS_BEFORE),
  );
  const endsAfter = parseOptionalTimestamp(
    parameter(EVENT_LIST_PARAMETERS.ENDS_AFTER),
  );
  const area = parseOptionalBoundingBox(
    parameter(EVENT_LIST_PARAMETERS.BOUNDING_BOX),
  );
  if (!startsBefore.valid || !endsAfter.valid)
    return { query: null, problem: "before and after must be timestamps" };
  if (!area.valid)
    return { query: null, problem: "bbox must be 'west,south,east,north'" };
  return {
    query: {
      tags: requestedTags(searchParameters),
      group: parameter(EVENT_LIST_PARAMETERS.GROUP) || null,
      searchText:
        parameter(EVENT_LIST_PARAMETERS.SEARCH_TEXT)?.toLowerCase() || null,
      startsBeforeMilliseconds: startsBefore.milliseconds,
      endsAfterMilliseconds:
        endsAfter.milliseconds ?? defaultEndsAfterMilliseconds,
      boundingBox: area.boundingBox,
    },
    problem: null,
  };
}

/**
 * The text ?q= searches: name, description, place name and address, one per line, in
 * lower case (`build_search_text` in backend/store/sqlite/search_text.py).
 * @param {object} event - an EventView
 * @returns {string} - the searchable text
 */
export const eventSearchText = (event) =>
  [event.name, event.description, event.location?.name, event.location?.address]
    .filter((field) => typeof field === "string")
    .join(SEARCH_FIELD_SEPARATOR)
    .toLowerCase();

/**
 * An event's map position, when it has a usable one (`_coordinates` in the backend).
 * @param {object} event - an EventView
 * @returns {{latitude: number, longitude: number}|null} - the position, or null
 */
export function eventCoordinates(event) {
  const latitude = parseDecimalText(event.location?.lat);
  const longitude = parseDecimalText(event.location?.lng);
  return Number.isFinite(latitude) && Number.isFinite(longitude)
    ? { latitude, longitude }
    : null;
}

/**
 * Whether an event lies inside a map area; an area that crosses the antimeridian
 * (west > east) wraps around (`bounding_box_clauses` in
 * backend/store/sqlite/event_filters.py).
 * @param {object} event - an EventView
 * @param {BoundingBox} boundingBox - the map area
 * @returns {boolean} - true when the event has coordinates inside the area
 */
export function isEventInsideBoundingBox(event, { west, south, east, north }) {
  const coordinates = eventCoordinates(event);
  if (!coordinates) return false;
  const { latitude, longitude } = coordinates;
  const latitudeInside = south <= latitude && latitude <= north;
  const longitudeInside =
    west <= east
      ? west <= longitude && longitude <= east
      : longitude >= west || longitude <= east;
  return latitudeInside && longitudeInside;
}

/**
 * Whether an event has any of the wanted tags (every event matches when none are
 * wanted).
 * @param {object} event - an EventView
 * @param {string[]} wantedTags - normalized tags
 * @returns {boolean} - true when the tag filter keeps the event
 */
function hasAnyWantedTag(event, wantedTags) {
  if (wantedTags.length === 0) return true;
  const eventTags = Array.isArray(event.tags)
    ? event.tags.map(normalizeTag)
    : [];
  return wantedTags.some((tag) => eventTags.includes(tag));
}

/**
 * Whether an event's time passes the ?before= and ?after= limits. An unreadable time
 * never passes a limit (like a NULL column in SQL).
 * @param {object} event - an EventView
 * @param {EventListQuery} query - the filters
 * @returns {boolean} - true when the event starts before `before` and ends at or after
 *   `after` (each only when set)
 */
function isWithinTimeLimits(event, query) {
  const { startsBeforeMilliseconds, endsAfterMilliseconds } = query;
  const startsInTime =
    startsBeforeMilliseconds === null ||
    Date.parse(event.startsAt) < startsBeforeMilliseconds;
  const endsInTime =
    endsAfterMilliseconds === null ||
    Date.parse(event.endsAt) >= endsAfterMilliseconds;
  return startsInTime && endsInTime;
}

/**
 * Whether an event passes every filter of a parsed GET /api/events query.
 * @param {object} event - an EventView
 * @param {EventListQuery} query - the filters (parseEventListQuery)
 * @returns {boolean} - true when the event should be listed
 */
export function eventMatchesEventListQuery(event, query) {
  if (!hasAnyWantedTag(event, query.tags)) return false;
  if (query.group && event.group?.uri !== query.group) return false;
  if (query.searchText && !eventSearchText(event).includes(query.searchText))
    return false;
  if (!isWithinTimeLimits(event, query)) return false;
  return (
    query.boundingBox === null ||
    isEventInsideBoundingBox(event, query.boundingBox)
  );
}
