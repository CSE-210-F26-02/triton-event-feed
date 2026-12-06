/**
 * Event text for display: time windows, single timestamps and distances, in Pacific
 * Time by default. Text only: links live in events/directions.js and
 * events/eventLinks.js, status badges in events/eventStatus.js.
 * @module events/eventFormat
 */
import { EVENT_DISPLAY_TIME_ZONE } from "./eventTimeZones.js";

/** Below this distance (in km) it is shown in metres. */
const KILOMETRE_DISPLAY_THRESHOLD_KM = 1;
/** Metres in one kilometre. */
const METRES_PER_KILOMETRE = 1000;
/** Decimal places shown for distances in kilometres. */
const KILOMETRE_DECIMAL_PLACES = 1;

/**
 * Format a start–end window, e.g. "3:00 PM – 5:00 PM" or with dates when multi-day.
 * @param {string} startsAt - the start, as an ISO timestamp
 * @param {string} endsAt - the end, as an ISO timestamp
 * @param {{locale?: string, timeZone?: string}} [options] - the locale and the zone
 *   to show the times in (Pacific by default)
 * @returns {string} - the formatted window
 */
export function formatTimeWindow(
  startsAt,
  endsAt,
  { locale, timeZone = EVENT_DISPLAY_TIME_ZONE } = {},
) {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  const timeFormatter = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  const dateTimeFormatter = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  const sameDay = sameDayInZone(start, end, timeZone);
  return sameDay
    ? `${timeFormatter.format(start)} – ${timeFormatter.format(end)}`
    : `${dateTimeFormatter.format(start)} – ${dateTimeFormatter.format(end)}`;
}

/**
 * Whether two instants fall on the same calendar day in a zone.
 * @param {Date} firstDate - one instant
 * @param {Date} secondDate - another instant
 * @param {string} timeZone - the IANA zone whose calendar is used
 * @returns {boolean} - true when both have the same date there
 */
function sameDayInZone(firstDate, secondDate, timeZone) {
  const calendarDayFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (
    calendarDayFormatter.format(firstDate) ===
    calendarDayFormatter.format(secondDate)
  );
}

/**
 * Format a single timestamp (e.g. for announcements).
 * @param {string} isoDateTime - the timestamp, as an ISO string
 * @param {{locale?: string, timeZone?: string}} [options] - the locale and the zone
 *   to show it in (Pacific by default)
 * @returns {string} - e.g. "Dec 2, 3:00 PM"
 */
export function formatDateTime(
  isoDateTime,
  { locale, timeZone = EVENT_DISPLAY_TIME_ZONE } = {},
) {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(new Date(isoDateTime));
}

/**
 * Format a distance for display.
 * @param {number|null|undefined} distanceKm - the distance in km, or null when unknown
 * @returns {string|null} - e.g. "250 m away" or "3.4 km away"; null when unknown
 */
export function formatDistance(distanceKm) {
  if (distanceKm == null) return null;
  return distanceKm < KILOMETRE_DISPLAY_THRESHOLD_KM
    ? `${Math.round(distanceKm * METRES_PER_KILOMETRE)} m away`
    : `${distanceKm.toFixed(KILOMETRE_DECIMAL_PLACES)} km away`;
}

/**
 * Full start–end window for the detail page, always including the date and time zone,
 * e.g. "Wednesday, November 11, 2026 · 7:00 PM – 9:00 PM PST". Pacific Time by default.
 * @param {string} startsAt - the start, as an ISO timestamp
 * @param {string} endsAt - the end, as an ISO timestamp
 * @param {{locale?: string, timeZone?: string}} [options] - the locale and the zone
 *   to show the times in (Pacific by default)
 * @returns {string} - the formatted window
 */
export function formatEventWhen(
  startsAt,
  endsAt,
  { locale, timeZone = EVENT_DISPLAY_TIME_ZONE } = {},
) {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  const dateOptions = {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone,
  };
  const timeOptions = { hour: "numeric", minute: "2-digit", timeZone };
  const date = new Intl.DateTimeFormat(locale, dateOptions);
  const timeFormatter = new Intl.DateTimeFormat(locale, timeOptions);
  const timeWithZone = new Intl.DateTimeFormat(locale, {
    ...timeOptions,
    timeZoneName: "short",
  });
  const sameDay = date.format(start) === date.format(end);
  return sameDay
    ? `${date.format(start)} · ${timeFormatter.format(start)} – ${timeWithZone.format(end)}`
    : `${date.format(start)}, ${timeFormatter.format(start)} – ${date.format(end)}, ${timeWithZone.format(end)}`;
}
