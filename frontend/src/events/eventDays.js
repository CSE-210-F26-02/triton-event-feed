/**
 * Calendar days and events: the `YYYY-MM-DD` day keys the date filter works with, the
 * Pacific days an event covers, which events a date selection keeps, and the time range
 * the server can narrow the list to before that.
 *
 * Event days are counted in EVENT_DISPLAY_TIME_ZONE (U.S. Pacific), whatever the
 * viewer's own zone. Day keys are plain `YYYY-MM-DD` strings, compared as strings; the
 * date selection itself (which days are picked) is events/dateSelection.js.
 * @module events/eventDays
 */
import { compareDayKeys, SELECTION_MODES } from "./dateSelection.js";
import { EVENT_DISPLAY_TIME_ZONE, localInputToIso } from "./eventTimeZones.js";

/** A day key: four-digit year, month and day, e.g. "2026-11-21". */
const DAY_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Length of a day key, "YYYY-MM-DD" (the date part of an ISO timestamp). */
const DAY_KEY_LENGTH = 10;

/** The wall-clock time a day starts at, as a datetime-local time part. */
const START_OF_DAY_TIME = "T00:00";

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
export function eventDaySpan(event) {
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
 * The day windows a date selection picks: its one range, or one window per picked day.
 * @param {import('./dateSelection.js').DateSelection} selection - the applied date filter
 * @returns {Array<[string, string]>} - [first day, last day] pairs of day keys
 */
function selectedDayWindows(selection) {
  if (selection.mode === SELECTION_MODES.range)
    return [[selection.start, selection.end]];
  return (selection.dates ?? []).map((selectedDay) => [
    selectedDay,
    selectedDay,
  ]);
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
  const selectedWindows = selectedDayWindows(selection);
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
 * Tell whether a value is a day key ("YYYY-MM-DD"; the date itself is checked later).
 * @param {unknown} value - the untrusted value to check
 * @returns {boolean} - true for a string shaped like a day key
 */
const isDayKey = (value) =>
  typeof value === "string" && DAY_KEY_PATTERN.test(value);

/**
 * The earliest and latest day a date selection mentions. Every event the selection
 * keeps lies within them, even for separate days or a reversed range.
 * @param {import('./dateSelection.js').DateSelection|null} selection - the date filter
 * @returns {{firstDay: string, lastDay: string}|null} - the outermost days, or null
 *   when there is no selection, no day, or any day is malformed
 */
export function selectionDaySpan(selection) {
  if (!selection || typeof selection !== "object") return null;
  const selectedDays = selectedDayWindows(selection).flat();
  if (!selectedDays.length || !selectedDays.every(isDayKey)) return null;
  const sortedDays = [...selectedDays].sort(compareDayKeys);
  return { firstDay: sortedDays[0], lastDay: sortedDays.at(-1) };
}

/**
 * The day after a day.
 * @param {string} key - a day key, e.g. "2026-11-30"
 * @returns {string} - the next day's key, e.g. "2026-12-01"
 */
export function nextDayKey(key) {
  const [year, month, day] = key.split("-").map(Number);
  // Date.UTC rolls day 32 over into the next month (and month 13 into the next year).
  return new Date(Date.UTC(year, month - 1, day + 1))
    .toISOString()
    .slice(0, DAY_KEY_LENGTH);
}

/**
 * The instant a Pacific calendar day starts (Pacific midnight; never inside a daylight
 * saving gap, since U.S. clocks change at 2 AM).
 * @param {string} key - a day key, e.g. "2026-11-21"
 * @returns {string|null} - the ISO timestamp, or null for an impossible date
 */
export function startOfEventDay(key) {
  if (!isDayKey(key)) return null;
  return (
    localInputToIso(`${key}${START_OF_DAY_TIME}`, EVENT_DISPLAY_TIME_ZONE) ||
    null
  );
}

/**
 * The time range GET /api/events can narrow a date-filtered list to (`after` and
 * `before`, see events/eventQuery.js). The client still filters the result by day
 * (filterEventsByDate): the selection may skip days, and day spans are Pacific.
 *
 * `before` is the start of the day after the latest selected day: the server keeps
 * events starting before it, exactly the events whose first day is not after it.
 * `after` is the start of the earliest selected day, but only while that is still in
 * the future: the server's `after` replaces its default cutoff (now, minus a grace
 * period, which hides ended events; backend/api/events.py), so an earlier value would
 * bring back ended events the list does not show today.
 * @param {import('./dateSelection.js').DateSelection|null} selection - the date filter
 * @param {Date} now - the current time
 * @returns {import('./eventQuery.js').EventDateRange|null} - the range, or null when
 *   there is no usable selection (then the server is not narrowed)
 */
export function eventQueryDateRange(selection, now) {
  const daySpan = selectionDaySpan(selection);
  if (!daySpan) return null;
  const startOfFirstDay = startOfEventDay(daySpan.firstDay);
  const startOfDayAfterLast = startOfEventDay(nextDayKey(daySpan.lastDay));
  if (!startOfFirstDay || !startOfDayAfterLast) return null;
  // An unusable clock never narrows by `after` (NaN compares false).
  const firstDayIsAhead =
    now instanceof Date && Date.parse(startOfFirstDay) > now.getTime();
  return {
    after: firstDayIsAhead ? startOfFirstDay : null,
    before: startOfDayAfterLast,
  };
}
