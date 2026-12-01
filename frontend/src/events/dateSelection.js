/**
 * The date filter's selection logic, with no DOM: which days are picked, whether the
 * selection can be applied, and how it is described to the user.
 *
 * A selection is either several separate days (mode "multiple") or one continuous
 * range (mode "range", from `start` to `end`). Days are `YYYY-MM-DD` keys (see
 * dayKey), so they compare correctly as plain strings.
 * views/dateFilter.js draws the calendar; events/eventDays.js applies the selection to
 * events.
 * @module events/dateSelection
 */
/** The two selection modes. */
export const SELECTION_MODES = Object.freeze({
  multiple: "multiple",
  range: "range",
});

/** Local noon: parsing a day key at noon never slips into the previous day. */
const NOON_SUFFIX = "T12:00:00";

/** "Nov 12, 2026" for one day. */
const DAY_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/**
 * @typedef {object} DateSelection
 * @property {"multiple"|"range"} mode - separate days, or one range
 * @property {string[]} dates - the picked days, sorted (mode "multiple")
 * @property {string} start - the range's first day, or "" (mode "range")
 * @property {string} end - the range's last day, or "" (mode "range")
 */

/**
 * Local-date key of a calendar cell "YYYY-MM-DD" (the viewer's own calendar, for the calendar grid).
 * @param {Date} date - any moment of the day
 * @returns {string} - the day key, e.g. "2026-11-21"
 */
export function dayKey(date) {
  const padToTwoDigits = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${padToTwoDigits(date.getMonth() + 1)}-${padToTwoDigits(date.getDate())}`;
}

/**
 * A selection with nothing picked.
 * @param {"multiple"|"range"} [mode] - the selection mode
 * @returns {DateSelection} - the empty selection
 */
export const emptySelection = (mode = SELECTION_MODES.multiple) => ({
  mode,
  dates: [],
  start: "",
  end: "",
});

/**
 * A copy that can be changed without changing the original.
 * @param {DateSelection|null} selection - the selection to copy, or null
 * @returns {DateSelection} - the copy (an empty selection for null)
 */
export const copySelection = (selection) =>
  selection
    ? { ...selection, dates: [...(selection.dates || [])] }
    : emptySelection();

/**
 * Chronological comparator for `YYYY-MM-DD` day keys. Zero-padded ISO keys order the
 * same lexically and chronologically, so an explicit string comparison is enough.
 * @param {string} firstDayKey - one day
 * @param {string} secondDayKey - another day
 * @returns {number} - negative, zero or positive, as required by Array#sort
 */
export const compareDayKeys = (firstDayKey, secondDayKey) =>
  firstDayKey.localeCompare(secondDayKey);

/**
 * The local Date for a day key.
 * @param {string} key - e.g. "2026-11-12"
 * @returns {Date} - that day at local noon
 */
export const dateOfDayKey = (key) => new Date(`${key}${NOON_SUFFIX}`);

/**
 * A day as people read it.
 * @param {string} key - e.g. "2026-11-12"
 * @returns {string} - e.g. "Nov 12, 2026"
 */
export const formatDay = (key) => DAY_FORMAT.format(dateOfDayKey(key));

/**
 * The selection after the user clicks one day. In "multiple" mode the day is toggled;
 * in "range" mode the first click starts a new range and the second ends it.
 * @param {DateSelection} selection - the current selection
 * @param {string} key - the clicked day
 * @returns {DateSelection} - the new selection (the input is not changed)
 */
export function selectDay(selection, key) {
  if (selection.mode === SELECTION_MODES.multiple) {
    const dates = selection.dates.includes(key)
      ? selection.dates.filter((selectedDay) => selectedDay !== key)
      : [...selection.dates, key].sort(compareDayKeys);
    return { ...selection, dates };
  }
  if (!selection.start || selection.end)
    return { ...selection, start: key, end: "" };
  const [start, end] = [selection.start, key].sort(compareDayKeys);
  return { ...selection, start, end };
}

/**
 * Whether a day is part of the selection (shown pressed in the calendar).
 * @param {DateSelection} selection - the current selection
 * @param {string} key - the day to check
 * @returns {boolean} - true when the day is picked, or inside the range
 */
export function isDaySelected(selection, key) {
  if (selection.mode === SELECTION_MODES.multiple)
    return selection.dates.includes(key);
  return Boolean(
    selection.start &&
    key >= selection.start &&
    key <= (selection.end || selection.start),
  );
}

/**
 * Whether the selection can be applied.
 * @param {DateSelection} selection - the current selection
 * @returns {boolean} - true for at least one day, or a complete, ordered range
 */
export function isSelectionComplete(selection) {
  if (selection.mode === SELECTION_MODES.multiple)
    return selection.dates.length > 0;
  return Boolean(
    selection.start && selection.end && selection.start <= selection.end,
  );
}

/**
 * The status line under the calendar: what is selected, or what to do next.
 * @param {DateSelection} selection - the current selection
 * @returns {string} - e.g. "2 dates selected" or "Now choose the end date."
 */
export function describeDraft(selection) {
  if (selection.mode === SELECTION_MODES.multiple) {
    const count = selection.dates.length;
    return `${count} date${count === 1 ? "" : "s"} selected`;
  }
  if (!selection.start) return "Choose a start and end date.";
  if (!selection.end) return "Now choose the end date.";
  if (selection.start > selection.end)
    return "End date must be on or after start date.";
  return `${formatDay(selection.start)} – ${formatDay(selection.end)}`;
}

/**
 * The applied filter, as the calendar button's label.
 * @param {DateSelection|null} selection - the applied selection, or null for none
 * @returns {string|null} - e.g. "Nov 12, 2026 – Nov 14, 2026", or null for none
 */
export function describeAppliedSelection(selection) {
  if (!selection) return null;
  if (selection.mode === SELECTION_MODES.range)
    return `${formatDay(selection.start)} – ${formatDay(selection.end)}`;
  return selection.dates.map(formatDay).join(", ");
}

/**
 * The first day of the month a date falls in.
 * @param {Date} date - any day
 * @returns {Date} - the 1st of that month
 */
export const monthStart = (date) =>
  new Date(date.getFullYear(), date.getMonth(), 1);

/**
 * Move a month forwards or backwards.
 * @param {Date} month - the 1st of a month
 * @param {number} offset - months to move, e.g. -1 for the previous month
 * @returns {Date} - the 1st of the new month
 */
export const shiftMonth = (month, offset) =>
  new Date(month.getFullYear(), month.getMonth() + offset, 1);

/**
 * The month the calendar should open on for a selection.
 * @param {DateSelection} selection - the selection being edited
 * @param {Date} fallbackMonth - the month to show when nothing is picked
 * @returns {Date} - the 1st of the month of the first picked day, or fallbackMonth
 */
export function monthToShow(selection, fallbackMonth) {
  const firstSelectedDay =
    selection.mode === SELECTION_MODES.range
      ? selection.start
      : selection.dates[0];
  return firstSelectedDay
    ? monthStart(dateOfDayKey(firstSelectedDay))
    : fallbackMonth;
}

/**
 * Every day of a month, as day keys.
 * @param {Date} month - the 1st of the month
 * @returns {string[]} - the month's day keys, first to last
 */
export function daysOfMonth(month) {
  const dayCount = new Date(
    month.getFullYear(),
    month.getMonth() + 1,
    0,
  ).getDate();
  return Array.from({ length: dayCount }, (_unused, dayIndex) =>
    dayKey(new Date(month.getFullYear(), month.getMonth(), dayIndex + 1)),
  );
}
