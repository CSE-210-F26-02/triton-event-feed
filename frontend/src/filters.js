/**
 * Pure functions over filter state and event lists.
 * @module filters
 */
import { isLatitude, isLongitude } from "./coordinates.js";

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
  if (!isLatitude(lat) || !isLongitude(lng)) return null;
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

/**
 * The time zone event times are shown and grouped in: U.S. Pacific (UC San Diego).
 * Hosts may enter times in another zone, but the site always displays Pacific time.
 */
export const EVENT_DISPLAY_TIME_ZONE = "America/Los_Angeles";

/** Milliseconds in one calendar day (no daylight saving shift between UTC midnights). */
const MILLISECONDS_PER_DAY = 86_400_000;

/** Splits an instant into its Pacific year, month and day. */
const pacificCalendarDayFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: EVENT_DISPLAY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * The Pacific calendar date of an instant, as "YYYY-MM-DD".
 * @param {Date|number} instant - a Date or a millisecond timestamp
 * @returns {string} - the day key, e.g. "2026-11-21"
 */
export function eventDayKey(instant) {
  const { year, month, day } = Object.fromEntries(
    pacificCalendarDayFormatter
      .formatToParts(instant)
      .map(({ type, value }) => [type, value]),
  );
  return `${year}-${month}-${day}`;
}

/**
 * The Pacific days an event covers. Its end is exclusive, so an event ending exactly
 * at midnight does not reach into the next day.
 * @param {{startsAt?: string, endsAt?: string}} event - the event to check
 * @returns {{firstDay: string, lastDay: string}|null} - its first and last day keys, or
 *   null when its times are missing, unparseable, or end before they start
 */
function eventDaySpan(event) {
  const startMilliseconds = Date.parse(event?.startsAt);
  const endMilliseconds = event?.endsAt
    ? Date.parse(event.endsAt)
    : startMilliseconds;
  if (
    !Number.isFinite(startMilliseconds) ||
    !Number.isFinite(endMilliseconds) ||
    endMilliseconds < startMilliseconds
  )
    return null;
  const lastInstant =
    endMilliseconds > startMilliseconds ? endMilliseconds - 1 : endMilliseconds;
  return {
    firstDay: eventDayKey(startMilliseconds),
    lastDay: eventDayKey(lastInstant),
  };
}

/**
 * Keep the events that overlap any selected Pacific calendar day.
 * @param {object[]} events - the events to filter
 * @param {import('./dateSelection.js').DateSelection|null} selection - the applied
 *   date filter, or null for none
 * @returns {object[]} - the matching events (the same array when there is no filter)
 */
export function filterEventsByDate(events, selection) {
  if (!selection) return events;
  const selectedWindows =
    selection.mode === "range"
      ? [[selection.start, selection.end]]
      : (selection.dates ?? []).map((selectedDay) => [
          selectedDay,
          selectedDay,
        ]);
  return events.filter((event) => {
    const daySpan = eventDaySpan(event);
    if (!daySpan) return false;
    return selectedWindows.some(
      ([fromDay, throughDay]) =>
        daySpan.firstDay <= throughDay && daySpan.lastDay >= fromDay,
    );
  });
}

/**
 * Human label for a day relative to `now`: Today, Tomorrow, weekday (within a week), or date.
 * Days are counted on the Pacific calendar.
 * @param {Date} day
 * @param {Date} now
 * @param {string} [locale]
 * @returns {string}
 */
export function dayLabel(day, now, locale) {
  const dayDifference =
    (Date.parse(eventDayKey(day)) - Date.parse(eventDayKey(now))) /
    MILLISECONDS_PER_DAY;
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
