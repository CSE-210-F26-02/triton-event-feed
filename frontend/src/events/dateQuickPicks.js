/**
 * Quick date filters and shareable date links (#13). The quick picks (Today, Tomorrow,
 * This weekend, This week, All upcoming) are date selections worked out from today on
 * the Pacific calendar, the zone event times are shown in. The applied selection is
 * kept in the page address (`?date=2026-12-04`, `?date=2026-12-01..2026-12-06`), so a
 * reload or a shared link shows the same days. Pure functions, no DOM.
 * @module events/dateQuickPicks
 */
import {
  SELECTION_MODES,
  compareDayKeys,
  emptySelection,
} from "./dateSelection.js";
import { eventDayKey } from "./eventDays.js";

/** The quick picks, in display order: [preset, button label]. */
export const QUICK_PICKS = Object.freeze([
  ["today", "Today"],
  ["tomorrow", "Tomorrow"],
  ["weekend", "This weekend"],
  ["week", "This week"],
  ["all", "All upcoming"],
]);

/** The address's query parameters for the date filter. */
export const DATE_PARAMETER = "date";
export const DATE_PRESET_PARAMETER = "datePreset";

/** Between a range's first and last day in the address: "2026-12-01..2026-12-06". */
const RANGE_SEPARATOR = "..";

/** Length of a day key, "YYYY-MM-DD". */
const DAY_KEY_LENGTH = 10;

/** Days from Monday to Saturday, and to Sunday (weeks start on Monday here). */
const SATURDAY_OFFSET = 5;
const SUNDAY_OFFSET = 6;

/** Days in a week, for the Monday arithmetic. */
const DAYS_PER_WEEK = 7;

/**
 * The day `offset` days after a day. Calendar days are added in UTC once the Pacific
 * day is known, so daylight saving and the browser's own time zone cannot shift them.
 * @param {string} key - a day key, e.g. "2026-11-30"
 * @param {number} offset - days to add (may be negative)
 * @returns {string} - the day key
 */
function addDays(key, offset) {
  const day = new Date(`${key}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, DAY_KEY_LENGTH);
}

/**
 * The selection a quick pick stands for, as of today.
 * @param {string} preset - one of QUICK_PICKS' presets
 * @param {string} todayKey - today on the Pacific calendar
 * @returns {(import('./dateSelection.js').DateSelection & {preset: string})|null} - the
 *   selection, marked with its preset; null for "all" (no date filter)
 */
export function quickSelection(preset, todayKey) {
  if (preset === "all") return null;
  if (preset === "today" || preset === "tomorrow")
    return {
      ...emptySelection(),
      preset,
      dates: [addDays(todayKey, preset === "today" ? 0 : 1)],
    };
  const weekday = new Date(`${todayKey}T00:00:00Z`).getUTCDay();
  const mondayOffset = -((weekday + SUNDAY_OFFSET) % DAYS_PER_WEEK);
  return {
    ...emptySelection(SELECTION_MODES.range),
    preset,
    start: addDays(
      todayKey,
      mondayOffset + (preset === "weekend" ? SATURDAY_OFFSET : 0),
    ),
    end: addDays(todayKey, mondayOffset + SUNDAY_OFFSET),
  };
}

/**
 * The address values of a selection: one per day, or "first..last" for a range.
 * @param {import('./dateSelection.js').DateSelection} selection - the selection
 * @returns {string[]} - the `date` parameter values
 */
const dateValues = (selection) =>
  selection.mode === SELECTION_MODES.range
    ? [`${selection.start}${RANGE_SEPARATOR}${selection.end}`]
    : selection.dates;

/**
 * Whether a value is a real calendar day ("2026-02-29" is not).
 * @param {string} key - the untrusted value
 * @returns {boolean} - true for a valid day key
 */
function isDateKey(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const date = new Date(`${key}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, DAY_KEY_LENGTH) === key
  );
}

/**
 * The days named by the address's `date` values: a range, or separate days.
 * @param {string[]} values - the `date` parameter values (untrusted)
 * @returns {import('./dateSelection.js').DateSelection|null} - the selection, or null
 *   when no valid day is named
 */
function selectionFromValues(values) {
  const range = values.length === 1 ? values[0].split(RANGE_SEPARATOR) : [];
  if (range.length === 2) {
    const [start, end] = range;
    if (!isDateKey(start) || !isDateKey(end) || start > end) return null;
    return { ...emptySelection(SELECTION_MODES.range), start, end };
  }
  const dates = [...new Set(values.filter(isDateKey))].sort(compareDayKeys);
  return dates.length ? { ...emptySelection(), dates } : null;
}

/**
 * Read the date filter from the page address. A quick pick is restored only while it
 * still names the same days (a "today" link from yesterday shows yesterday's date, not
 * a highlighted Today button).
 * @param {URLSearchParams} params - the address's query parameters
 * @param {Date} [now] - the current time
 * @returns {import('./dateSelection.js').DateSelection|null} - the selection, or null
 *   for none
 */
export function readDateSelection(params, now = new Date()) {
  const selection = selectionFromValues(params.getAll(DATE_PARAMETER));
  if (!selection) return null;
  const preset = params.get(DATE_PRESET_PARAMETER);
  if (!QUICK_PICKS.some(([quickPreset]) => quickPreset === preset))
    return selection;
  const current = quickSelection(preset, eventDayKey(now));
  const sameDays =
    current && dateValues(current).join() === dateValues(selection).join();
  return sameDays ? { ...selection, preset } : selection;
}

/**
 * Write the date filter into the address's query parameters (the others are kept).
 * @param {URLSearchParams} params - the parameters to update (changed in place)
 * @param {import('./dateSelection.js').DateSelection|null} selection - the applied
 *   selection, or null for none
 * @returns {void}
 */
export function writeDateSelection(params, selection) {
  params.delete(DATE_PARAMETER);
  params.delete(DATE_PRESET_PARAMETER);
  if (!selection) return;
  for (const value of dateValues(selection))
    params.append(DATE_PARAMETER, value);
  if (selection.preset) params.set(DATE_PRESET_PARAMETER, selection.preset);
}
