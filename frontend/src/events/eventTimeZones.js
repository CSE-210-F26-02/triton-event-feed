/**
 * The time zones event times are entered and shown in, and conversion between an ISO
 * timestamp and a wall-clock time in one of them (#6). The site always shows event
 * times in U.S. Pacific Time (EVENT_DISPLAY_TIME_ZONE); a host elsewhere can still type
 * local times in the compose form (an <input type="datetime-local"> in one of
 * EVENT_TIME_ZONE_CHOICES). events/eventDays.js uses the same conversion to find where a
 * Pacific calendar day starts, for the date filter's server-side range.
 *
 * Why there is no date library here: the browser's built-in Intl.DateTimeFormat already
 * knows every zone's daylight saving rules, and the conversion below is a few lines on
 * top of it. The team chose to keep this over adding a dependency (decided while merging
 * PR #43), and a re-evaluation confirmed it (Vite production build, minified / gzip):
 * this whole module is 1.79 / 0.89 kB; @date-fns/tz 1.5's TZDate alone is 6.09 / 2.01 kB
 * and its tzOffset alone 4.41 / 1.59 kB; date-fns-tz 3.2 (fromZonedTime and
 * formatInTimeZone, with date-fns 4) is 38.81 / 9.54 kB. None of them reports a time
 * skipped by a daylight saving change or an impossible date such as February 30 (they
 * roll it over, as Date does), so the wall-clock check below would still be needed.
 * When the Temporal API ships in every supported browser, it can replace this.
 * @module events/eventTimeZones
 */

/**
 * The time zone event times are shown and grouped in: U.S. Pacific (UC San Diego).
 * Hosts may enter times in another zone, but the site always displays Pacific time.
 */
export const EVENT_DISPLAY_TIME_ZONE = "America/Los_Angeles";

/**
 * The zones offered in the compose form, in the order shown. Frozen so no caller can
 * add a zone the form would then accept.
 * @type {ReadonlyArray<Readonly<{timeZone: string, label: string}>>}
 */
export const EVENT_TIME_ZONE_CHOICES = Object.freeze([
  Object.freeze({
    timeZone: EVENT_DISPLAY_TIME_ZONE,
    label: "Pacific Time (US)",
  }),
  Object.freeze({ timeZone: "America/Chicago", label: "Central Time (US)" }),
  Object.freeze({ timeZone: "America/New_York", label: "Eastern Time (US)" }),
]);

/** The zone the form starts on: the one the site displays times in. */
export const DEFAULT_EVENT_TIME_ZONE = EVENT_DISPLAY_TIME_ZONE;

/** A datetime-local value: "YYYY-MM-DDTHH:mm", optionally with ":ss". */
const DATETIME_LOCAL_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

/** Length of "YYYY-MM-DDTHH:mm", the value a minutes-precision input shows. */
const DATETIME_LOCAL_MINUTES_LENGTH = 16;

/** The year part of a wall-clock time is always written with four digits. */
const YEAR_DIGITS = 4;

const MILLISECONDS_PER_SECOND = 1000;
const MILLISECONDS_PER_DAY = 86_400_000;

/**
 * Days around a wall-clock time at which the zone's UTC offset is sampled. A zone
 * changes its offset at most once within a day, so the offsets a day before, on, and
 * after the time include every offset that can apply to it.
 */
const OFFSET_SAMPLE_DAY_SHIFTS = Object.freeze([-1, 0, 1]);

/** One cached formatter per zone (creating an Intl.DateTimeFormat is slow). */
const wallClockFormatters = new Map();

/**
 * Whether a zone is one the form offers.
 * @param {unknown} timeZone - an IANA zone name, e.g. "America/Chicago"
 * @returns {boolean} - true for one of EVENT_TIME_ZONE_CHOICES
 */
export function isEventTimeZone(timeZone) {
  return EVENT_TIME_ZONE_CHOICES.some((choice) => choice.timeZone === timeZone);
}

/**
 * The formatter that writes an instant as wall-clock parts in one zone. The ISO
 * calendar and Latin digits are forced so the parts never depend on the user's locale.
 * @param {string} timeZone - an IANA zone name
 * @returns {Intl.DateTimeFormat} - the zone's (cached) formatter
 */
function wallClockFormatterFor(timeZone) {
  if (!wallClockFormatters.has(timeZone)) {
    wallClockFormatters.set(
      timeZone,
      new Intl.DateTimeFormat("en-GB", {
        timeZone,
        calendar: "iso8601",
        numberingSystem: "latn",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }),
    );
  }
  return wallClockFormatters.get(timeZone);
}

/**
 * What a clock in `timeZone` shows at an instant.
 * @param {number} instantMilliseconds - the instant, as a millisecond timestamp
 * @param {string} timeZone - an IANA zone name
 * @returns {string} - "YYYY-MM-DDTHH:mm:ss" in that zone
 */
function wallClockTime(instantMilliseconds, timeZone) {
  const parts = Object.fromEntries(
    wallClockFormatterFor(timeZone)
      .formatToParts(instantMilliseconds)
      .map(({ type, value }) => [type, value]),
  );
  const year = parts.year.padStart(YEAR_DIGITS, "0");
  return `${year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

/**
 * How far a zone's clocks are ahead of UTC at an instant (negative when behind).
 * @param {number} instantMilliseconds - the instant, as a millisecond timestamp
 * @param {string} timeZone - an IANA zone name
 * @returns {number} - the offset in milliseconds
 */
function utcOffsetMilliseconds(instantMilliseconds, timeZone) {
  const wallClockReadAsUtc = Date.parse(
    `${wallClockTime(instantMilliseconds, timeZone)}Z`,
  );
  return wallClockReadAsUtc - instantMilliseconds;
}

/**
 * Every instant at which a zone's clocks show a given wall-clock time: none in a
 * daylight saving gap (e.g. 2:30 AM on the spring-forward night), two in a repeated
 * hour (e.g. 1:30 AM on the fall-back night), otherwise one. An impossible date such
 * as February 30 matches nothing, because no clock ever shows it.
 * @param {string} expectedWallClock - the time as typed, "YYYY-MM-DDTHH:mm:ss"
 * @param {number} wallClockReadAsUtc - that time parsed as if it were UTC
 * @param {string} timeZone - an IANA zone name
 * @returns {number[]} - the matching instants, as millisecond timestamps
 */
function instantsShowingWallClock(
  expectedWallClock,
  wallClockReadAsUtc,
  timeZone,
) {
  return OFFSET_SAMPLE_DAY_SHIFTS.map(
    (dayShift) => wallClockReadAsUtc + dayShift * MILLISECONDS_PER_DAY,
  )
    .map(
      (sample) =>
        Math.floor(sample / MILLISECONDS_PER_SECOND) * MILLISECONDS_PER_SECOND,
    )
    .map(
      (sample) => wallClockReadAsUtc - utcOffsetMilliseconds(sample, timeZone),
    )
    .filter(
      (candidate) => wallClockTime(candidate, timeZone) === expectedWallClock,
    );
}

/**
 * An ISO timestamp as a datetime-local value in one of the form's zones.
 * @param {string|Date|null|undefined} isoDateTime - the timestamp (an event's startsAt)
 * @param {string} [timeZone] - the zone to show it in; Pacific by default
 * @returns {string} - "YYYY-MM-DDTHH:mm", or "" when the input or zone is not usable
 */
export function isoToLocalInput(
  isoDateTime,
  timeZone = DEFAULT_EVENT_TIME_ZONE,
) {
  if (!isoDateTime || !isEventTimeZone(timeZone)) return "";
  const instantMilliseconds = new Date(isoDateTime).getTime();
  if (!Number.isFinite(instantMilliseconds)) return "";
  return wallClockTime(instantMilliseconds, timeZone).slice(
    0,
    DATETIME_LOCAL_MINUTES_LENGTH,
  );
}

/**
 * A datetime-local value, read as wall-clock time in one of the form's zones, as an ISO
 * timestamp. A time skipped by a daylight saving change does not exist, so it gives "";
 * a time that happens twice (the repeated hour) resolves to its earlier instant.
 * @param {unknown} value - the input's value, e.g. "2026-12-02T18:00"
 * @param {string} [timeZone] - the zone the value is in; Pacific by default
 * @returns {string} - the ISO timestamp, or "" when the value, time or zone is not usable
 */
export function localInputToIso(value, timeZone = DEFAULT_EVENT_TIME_ZONE) {
  if (typeof value !== "string" || !DATETIME_LOCAL_PATTERN.test(value))
    return "";
  if (!isEventTimeZone(timeZone)) return "";
  // Compare against the value as typed: Date.parse quietly rolls an impossible date
  // such as "2027-02-30" over into March instead of rejecting it.
  const expectedWallClock =
    value.length === DATETIME_LOCAL_MINUTES_LENGTH ? `${value}:00` : value;
  const wallClockReadAsUtc = Date.parse(`${expectedWallClock}Z`);
  if (!Number.isFinite(wallClockReadAsUtc)) return "";
  const matchingInstants = instantsShowingWallClock(
    expectedWallClock,
    wallClockReadAsUtc,
    timeZone,
  );
  return matchingInstants.length
    ? new Date(Math.min(...matchingInstants)).toISOString()
    : "";
}
