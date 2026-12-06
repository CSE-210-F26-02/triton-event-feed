/**
 * The filter bar's state and how it becomes the query string of GET /api/events: which
 * filters exist, the sort orders, the map area, and the date range the server should
 * narrow the list to. Pure functions; nothing here sends a request.
 * @module events/eventQuery
 */

/**
 * Event list orders the AppView supports (GET /api/events?sort=).
 * "soonest" (by start time) is the server default, so it is never sent.
 */
export const SORT_ORDERS = Object.freeze({
  SOONEST: "soonest",
  NEWEST: "newest",
});

/** Sort order used when the filter state has none (or an unknown one). */
export const DEFAULT_SORT_ORDER = SORT_ORDERS.SOONEST;

/** Events asked for per page when the caller does not choose a page size. */
export const DEFAULT_EVENT_PAGE_SIZE = 20;

/**
 * @typedef {{tags: string[], group: string, searchText: string, nearMe: boolean,
 *   sort: string, searchChoice?: import('./searchChoice.js').SearchChoice|null}}
 *   FilterState `searchChoice` is a search suggestion the user picked (#13): the search
 *   then matches that event, club or place exactly.
 */

/**
 * Map bounds for GET /api/events?bbox=. A preformatted "west,south,east,north" string is
 * also accepted.
 * @typedef {{west: number, south: number, east: number, north: number}} BoundingBox
 */

/**
 * Time limits for GET /api/events, as ISO timestamps: `after` keeps events that end at
 * or after it, `before` keeps events that start before it. Either may be null (not sent).
 * @typedef {{after: string|null, before: string|null}} EventDateRange
 */

/** @type {FilterState} */
export const EMPTY_FILTERS = Object.freeze({
  tags: [],
  group: "",
  searchText: "",
  searchChoice: null,
  nearMe: false,
  sort: DEFAULT_SORT_ORDER,
});

/**
 * Build GET /api/events params from filter state. `nearMe` is never sent (privacy).
 * @param {FilterState} filters - the filter bar's state
 * @param {{cursor?: string|null, limit?: number, bbox?: BoundingBox|string|null,
 *   dateRange?: EventDateRange|null}} [page] - which page, how many events, the map
 *   area, and the time limits (see events/eventDays.js eventQueryDateRange)
 * @returns {Record<string, any>} - the query parameters, for api.listEvents
 */
export function buildEventQuery(
  filters,
  {
    cursor = null,
    limit = DEFAULT_EVENT_PAGE_SIZE,
    bbox = null,
    dateRange = null,
  } = {},
) {
  const params = { limit };
  if (filters.tags?.length) params.tag = [...filters.tags];
  Object.assign(params, searchParameters(filters));
  const sortOrder = normalizeSortOrder(filters.sort);
  if (sortOrder !== DEFAULT_SORT_ORDER) params.sort = sortOrder;
  const boundingBox = formatBoundingBox(bbox);
  if (boundingBox) params.bbox = boundingBox;
  Object.assign(params, dateRangeParameters(dateRange));
  if (cursor) params.cursor = cursor;
  return params;
}

/**
 * The group and search parameters. A picked club (#13) is a group filter; any other
 * search is text the AppView matches.
 * @param {FilterState} filters - the filter bar's state
 * @returns {{group?: string, q?: string}} - the parameters to send ("q" is the
 *   AppView's name for the search query parameter, GET /api/events?q=)
 */
function searchParameters(filters) {
  const parameters = {};
  if (filters.group) parameters.group = filters.group;
  const searchText = (filters.searchText || "").trim();
  if (filters.searchChoice?.type === "club")
    parameters.group ||= filters.searchChoice.value;
  else if (searchText) parameters.q = searchText;
  return parameters;
}

/**
 * Tell whether a value is a timestamp the AppView can read.
 * @param {unknown} value - the untrusted value to check
 * @returns {boolean} - true for a non-empty string that parses as a date
 */
const isTimestamp = (value) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

/**
 * The `after` and `before` parameters for a date range; unusable limits are left out.
 * @param {EventDateRange|null|undefined} dateRange - the time limits, or none
 * @returns {{after?: string, before?: string}} - the parameters to send
 */
export function dateRangeParameters(dateRange) {
  const parameters = {};
  if (isTimestamp(dateRange?.after)) parameters.after = dateRange.after;
  if (isTimestamp(dateRange?.before)) parameters.before = dateRange.before;
  return parameters;
}

/**
 * Return `sortOrder` when it is one of SORT_ORDERS, else the default order.
 * @param {unknown} sortOrder - the order to check (untrusted)
 * @returns {string} - a supported sort order
 */
export function normalizeSortOrder(sortOrder) {
  return Object.values(SORT_ORDERS).includes(sortOrder)
    ? sortOrder
    : DEFAULT_SORT_ORDER;
}

/**
 * Format map bounds as the AppView's "west,south,east,north" bbox parameter.
 * @param {BoundingBox|string|null|undefined} bbox - the map bounds, or a preformatted string
 * @returns {string|null} - the parameter, or null when bbox is absent or any edge is
 *   not a finite number
 */
export function formatBoundingBox(bbox) {
  if (bbox == null) return null;
  if (typeof bbox === "string") return bbox.trim() || null;
  const edges = [bbox.west, bbox.south, bbox.east, bbox.north];
  const allFinite = edges.every(
    (edge) => typeof edge === "number" && Number.isFinite(edge),
  );
  return allFinite ? edges.join(",") : null;
}

/**
 * Toggle a tag in a tag list (returns a new array).
 * @param {string[]} tags - the selected tags
 * @param {string} tag - the tag that was clicked
 * @returns {string[]} - the tags without `tag` when it was selected, else with it added
 */
export function toggleTag(tags, tag) {
  return tags.includes(tag)
    ? tags.filter((existingTag) => existingTag !== tag)
    : [...tags, tag];
}
