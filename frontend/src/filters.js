/**
 * Pure functions over filter state and event lists.
 * @module filters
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

/**
 * @typedef {{tags: string[], group: string, searchText: string, nearMe: boolean,
 *   sort: string}} FilterState
 */

/**
 * Map bounds for GET /api/events?bbox=. A preformatted "west,south,east,north" string is
 * also accepted.
 * @typedef {{west: number, south: number, east: number, north: number}} BoundingBox
 */

/** @type {FilterState} */
export const EMPTY_FILTERS = Object.freeze({
  tags: [],
  group: "",
  searchText: "",
  nearMe: false,
  sort: DEFAULT_SORT_ORDER,
});

/**
 * Build GET /api/events params from filter state. `nearMe` is never sent (privacy).
 * @param {FilterState} filters
 * @param {{cursor?: string|null, limit?: number, bbox?: BoundingBox|string|null}} [page]
 * @returns {Record<string, any>}
 */
export function buildEventQuery(
  filters,
  { cursor = null, limit = 20, bbox = null } = {},
) {
  const params = { limit };
  if (filters.tags?.length) params.tag = [...filters.tags];
  if (filters.group) params.group = filters.group;
  const searchText = (filters.searchText || "").trim();
  // "q" is the AppView's name for the search query parameter (GET /api/events?q=).
  if (searchText) params.q = searchText;
  const sortOrder = normalizeSortOrder(filters.sort);
  if (sortOrder !== DEFAULT_SORT_ORDER) params.sort = sortOrder;
  const boundingBox = formatBoundingBox(bbox);
  if (boundingBox) params.bbox = boundingBox;
  if (cursor) params.cursor = cursor;
  return params;
}

/**
 * Return `sortOrder` when it is one of SORT_ORDERS, else the default order.
 * @param {unknown} sortOrder
 * @returns {string}
 */
export function normalizeSortOrder(sortOrder) {
  return Object.values(SORT_ORDERS).includes(sortOrder)
    ? sortOrder
    : DEFAULT_SORT_ORDER;
}

/**
 * Format map bounds as the AppView's "west,south,east,north" bbox parameter.
 * @param {BoundingBox|string|null|undefined} bbox
 * @returns {string|null} null when bbox is absent or any edge is not a finite number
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
 * @param {string[]} tags
 * @param {string} tag
 * @returns {string[]}
 */
export function toggleTag(tags, tag) {
  return tags.includes(tag)
    ? tags.filter((existingTag) => existingTag !== tag)
    : [...tags, tag];
}

/**
 * Parse an event's string lat/lng into numbers, or null if absent/invalid.
 * @param {{location?: {lat?: string, lng?: string}}} event
 * @returns {{lat: number, lng: number}|null}
 */
export function coordsOf(event) {
  const eventLocation = event?.location;
  if (
    !eventLocation ||
    eventLocation.lat == null ||
    eventLocation.lng == null ||
    eventLocation.lat === "" ||
    eventLocation.lng === ""
  )
    return null;
  const lat = Number(eventLocation.lat);
  const lng = Number(eventLocation.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

/**
 * Great-circle distance in km (haversine).
 * @param {{lat: number, lng: number}} pointA
 * @param {{lat: number, lng: number}} pointB
 * @returns {number}
 */
export function haversineKm(pointA, pointB) {
  const earthRadiusKm = 6371;
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDelta = toRadians(pointB.lat - pointA.lat);
  const longitudeDelta = toRadians(pointB.lng - pointA.lng);
  const haversineTerm =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(pointA.lat)) *
      Math.cos(toRadians(pointB.lat)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 2 * earthRadiusKm * Math.asin(Math.min(1, Math.sqrt(haversineTerm)));
}

/**
 * Sort events nearest-first from `origin`; events without coordinates go last (stable).
 * Returns copies annotated with `distanceKm` (null when unknown).
 * @param {object[]} events
 * @param {{lat: number, lng: number}} origin
 * @returns {object[]}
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

/**
 * Local-date key "YYYY-MM-DD".
 * @param {Date} date
 * @returns {string}
 */
export function dayKey(date) {
  const padToTwoDigits = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${padToTwoDigits(date.getMonth() + 1)}-${padToTwoDigits(date.getDate())}`;
}

export const EVENT_DISPLAY_TIME_ZONE = "America/Los_Angeles";
const eventDayFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: EVENT_DISPLAY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Pacific calendar date for an event timestamp, as YYYY-MM-DD. */
export function eventDayKey(instant) {
  const { year, month, day } = Object.fromEntries(
    eventDayFormatter
      .formatToParts(instant)
      .map(({ type, value }) => [type, value]),
  );
  return `${year}-${month}-${day}`;
}

/** Match any event overlapping a selected Pacific calendar day (end is exclusive). */
export function filterEventsByDate(events, selection) {
  if (!selection) return events;
  const windows =
    selection.mode === "range"
      ? [[selection.start, selection.end]]
      : selection.dates.map((day) => [day, day]);
  return events.filter((event) => {
    const start = Date.parse(event.startsAt);
    const end = event.endsAt ? Date.parse(event.endsAt) : start;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start)
      return false;
    const firstDay = eventDayKey(start);
    const lastDay = eventDayKey(end > start ? end - 1 : end);
    return windows.some(
      ([from, through]) => firstDay <= through && lastDay >= from,
    );
  });
}

/**
 * Human label for a day relative to `now`: Today, Tomorrow, weekday (within a week), or date.
 * @param {Date} day
 * @param {Date} now
 * @param {string} [locale]
 * @returns {string}
 */
export function dayLabel(day, now, locale) {
  const dayDifference =
    (Date.parse(eventDayKey(day)) - Date.parse(eventDayKey(now))) / 86400000;
  if (dayDifference <= 0) return "Today";
  if (dayDifference === 1) return "Tomorrow";
  if (dayDifference < 7)
    return new Intl.DateTimeFormat(locale, {
      weekday: "long",
      timeZone: EVENT_DISPLAY_TIME_ZONE,
    }).format(day);
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: EVENT_DISPLAY_TIME_ZONE,
  }).format(day);
}

/**
 * Group events by Pacific day. Events already in progress are grouped under today.
 * Groups are chronological; order within a group is preserved (e.g. distance order).
 * @param {object[]} events
 * @param {{now?: Date, locale?: string}} [options]
 * @returns {{key: string, label: string, events: object[]}[]}
 */
export function groupByDay(events, { now = new Date(), locale } = {}) {
  const groups = new Map();
  for (const event of events) {
    const start = new Date(event.startsAt);
    const day = start < now ? now : start;
    const key = eventDayKey(day);
    if (!groups.has(key))
      groups.set(key, { key, label: dayLabel(day, now, locale), events: [] });
    groups.get(key).events.push(event);
  }
  return [...groups.values()].sort((firstGroup, secondGroup) =>
    firstGroup.key < secondGroup.key
      ? -1
      : firstGroup.key > secondGroup.key
        ? 1
        : 0,
  );
}

/**
 * True when the event was edited after it was first indexed.
 * @param {{updatedAt?: string, indexedAt?: string}} event
 * @returns {boolean}
 */
export function isUpdated(event) {
  if (!event?.updatedAt || !event?.indexedAt) return false;
  return new Date(event.updatedAt) > new Date(event.indexedAt);
}

/**
 * True when the event is over: the backend marked it "ended" (#10), or its end time passed.
 * STUB(#10): until the backend expires events, the client-side end-time check does the work.
 * @param {{status?: string, endsAt?: string}} event
 * @param {Date} [now]
 * @returns {boolean}
 */
export function isEnded(event, now = new Date()) {
  if (event?.status === "ended") return true;
  const endTime = Date.parse(event?.endsAt);
  return Number.isFinite(endTime) && endTime <= now.getTime();
}
