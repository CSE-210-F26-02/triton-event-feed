/**
 * The calendar button and pop-over that filter the list and map by event date.
 *
 * The user edits a draft selection in the calendar; Apply hands it to the app
 * (onChange) and Clear removes the filter. Which days are selected, and how a
 * selection is described, is decided in src/events/dateSelection.js; this view only draws
 * the calendar and turns clicks into calls to it.
 * @module views/dateFilter
 */
import { append, createElementTree } from "../dom.js";
import {
  SELECTION_MODES,
  copySelection,
  dateOfDayKey,
  daysOfMonth,
  describeAppliedSelection,
  describeDraft,
  emptySelection,
  formatDay,
  isDaySelected,
  isSelectionComplete,
  monthStart,
  monthToShow,
  selectDay,
  shiftMonth,
} from "../events/dateSelection.js";
import { eventDayKey } from "../events/eventDays.js";

/** The calendar button's label while no date filter is applied. */
const NO_FILTER_LABEL = "Choose event dates";

/** Pop-over size and placement, in CSS pixels. */
const POPOVER_MAX_WIDTH_PX = 352;
const POPOVER_MAX_HEIGHT_PX = 520;
const VIEWPORT_MARGIN_PX = 16;
const TRIGGER_GAP_PX = 8;

/** Weekday column headings, Sunday first (the grid starts on Sunday). */
const WEEKDAY_LABELS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

/** "November 2026" above the grid. */
const MONTH_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
});

/** Help text per selection mode. */
const MODE_HINTS = Object.freeze({
  [SELECTION_MODES.multiple]:
    "Select one or more days. Click again to deselect.",
  [SELECTION_MODES.range]: "Select the first and last day of your range.",
});

/** id prefix of the range inputs, e.g. "event-date-start" (each field needs an id). */
const RANGE_INPUT_ID_PREFIX = "event-date-";

/** Labels of the month buttons, also used to find them again to keep focus. */
const PREVIOUS_MONTH_LABEL = "Previous month";
const NEXT_MONTH_LABEL = "Next month";

/**
 * @typedef {object} DateFilterView
 * @property {{month: Date, draft: import('../events/dateSelection.js').DateSelection,
 *   applied: import('../events/dateSelection.js').DateSelection|null, isOpen: boolean}} state -
 *   the month shown, the selection being edited, the applied one, and visibility
 * @property {HTMLButtonElement} triggerButton - the calendar button
 * @property {HTMLElement} picker - the pop-over
 * @property {string} todayKey - today on the Pacific calendar (the zone the site shows
 *   event times in), e.g. "2026-11-21"; marked in the grid
 * @property {(selection: object|null) => void} onChange - receives an applied
 *   selection, or null when the filter is cleared
 */

/**
 * Redraw the pop-over, then focus one of its elements again (redrawing replaces them).
 * @param {DateFilterView} view - the date filter
 * @param {string} [focusSelector] - CSS selector of the element to focus afterwards
 * @returns {void}
 */
function redraw(view, focusSelector) {
  renderPicker(view);
  if (focusSelector) view.picker.querySelector(focusSelector)?.focus();
}

/**
 * Hide the pop-over.
 * @param {DateFilterView} view - the date filter
 * @returns {void}
 */
function closePicker(view) {
  if (typeof view.picker.hidePopover === "function") view.picker.hidePopover();
  view.picker.hidden = true;
  view.state.isOpen = false;
  view.triggerButton.setAttribute("aria-expanded", "false");
}

/**
 * Hide the pop-over and give focus back to the calendar button.
 * @param {DateFilterView} view - the date filter
 * @returns {void}
 */
function closeAndRefocus(view) {
  closePicker(view);
  view.triggerButton.focus();
}

/**
 * Place the pop-over under the calendar button, inside the window.
 * @param {DateFilterView} view - the date filter
 * @param {{innerWidth: number, innerHeight: number}} [viewport] - the window
 * @returns {void}
 */
function positionPicker(view, viewport = globalThis.window) {
  const bounds = view.triggerButton.getBoundingClientRect();
  const width = Math.min(
    POPOVER_MAX_WIDTH_PX,
    viewport.innerWidth - 2 * VIEWPORT_MARGIN_PX,
  );
  const left = Math.max(
    VIEWPORT_MARGIN_PX,
    Math.min(
      bounds.right - width,
      viewport.innerWidth - width - VIEWPORT_MARGIN_PX,
    ),
  );
  const height = Math.min(
    POPOVER_MAX_HEIGHT_PX,
    viewport.innerHeight - 2 * VIEWPORT_MARGIN_PX,
  );
  const top = Math.max(
    VIEWPORT_MARGIN_PX,
    Math.min(
      bounds.bottom + TRIGGER_GAP_PX,
      viewport.innerHeight - height - VIEWPORT_MARGIN_PX,
    ),
  );
  view.picker.style.left = `${left}px`;
  view.picker.style.top = `${top}px`;
  view.picker.style.maxHeight = `${viewport.innerHeight - top - VIEWPORT_MARGIN_PX}px`;
}

/**
 * Show the pop-over, starting from the applied selection.
 * @param {DateFilterView} view - the date filter
 * @returns {void}
 */
function openPicker(view) {
  const { state, picker, triggerButton } = view;
  state.draft = copySelection(state.applied);
  state.month = monthToShow(state.draft, state.month);
  renderPicker(view);
  picker.hidden = false;
  positionPicker(view);
  if (typeof picker.showPopover === "function") picker.showPopover();
  state.isOpen = true;
  triggerButton.setAttribute("aria-expanded", "true");
  picker.querySelector('[aria-pressed="true"]')?.focus();
}

/**
 * The title row: "Event dates" and the close button.
 * @param {DateFilterView} view - the date filter
 * @returns {HTMLElement} - the row
 */
const headingRow = (view) =>
  createElementTree(
    "div",
    { class: "date-picker__heading" },
    createElementTree("h3", { id: "date-picker-title" }, "Event dates"),
    createElementTree(
      "button",
      {
        type: "button",
        class: "date-picker__close",
        "aria-label": "Close calendar",
        onclick: () => closeAndRefocus(view),
      },
      "×",
    ),
  );

/**
 * One mode switch button ("Multiple dates" / "Date range"); switching starts over.
 * @param {DateFilterView} view - the date filter
 * @param {"multiple"|"range"} mode - the mode this button selects
 * @param {string} label - the button text
 * @returns {HTMLButtonElement} - the button
 */
const modeButton = (view, mode, label) =>
  createElementTree(
    "button",
    {
      type: "button",
      "aria-pressed": String(view.state.draft.mode === mode),
      onclick: () => {
        view.state.draft = emptySelection(mode);
        redraw(view, `[data-mode="${mode}"]`);
      },
      dataset: { mode },
    },
    label,
  );

/**
 * One month-navigation button.
 * @param {DateFilterView} view - the date filter
 * @param {number} offset - -1 for the previous month, 1 for the next
 * @returns {HTMLButtonElement} - the button
 */
function monthButton(view, offset) {
  const label = offset < 0 ? PREVIOUS_MONTH_LABEL : NEXT_MONTH_LABEL;
  return createElementTree(
    "button",
    {
      type: "button",
      "aria-label": label,
      onclick: () => {
        view.state.month = shiftMonth(view.state.month, offset);
        redraw(view, `[aria-label="${label}"]`);
      },
    },
    offset < 0 ? "‹" : "›",
  );
}

/**
 * The month row: previous, the month's name, next.
 * @param {DateFilterView} view - the date filter
 * @returns {HTMLElement} - the row
 */
const monthRow = (view) =>
  createElementTree(
    "div",
    { class: "date-picker__month" },
    monthButton(view, -1),
    createElementTree(
      "span",
      { "aria-live": "polite" },
      MONTH_FORMAT.format(view.state.month),
    ),
    monthButton(view, 1),
  );

/**
 * One day of the grid: a toggle button, pressed when the day is selected.
 * @param {DateFilterView} view - the date filter
 * @param {string} key - the day
 * @param {number} dayOfMonth - its number, e.g. 12
 * @returns {HTMLButtonElement} - the button
 */
function dayButton(view, key, dayOfMonth) {
  const isToday = key === view.todayKey;
  return createElementTree(
    "button",
    {
      type: "button",
      class: `date-picker__day${isToday ? " date-picker__day--today" : ""}`,
      "aria-label": formatDay(key),
      "aria-pressed": String(isDaySelected(view.state.draft, key)),
      "aria-current": isToday ? "date" : null,
      dataset: { date: key },
      onclick: () => {
        view.state.draft = selectDay(view.state.draft, key);
        redraw(view, `[data-date="${key}"]`);
      },
    },
    String(dayOfMonth),
  );
}

/**
 * The day grid: blank cells up to the month's first weekday, then one button per day.
 * @param {DateFilterView} view - the date filter
 * @returns {HTMLElement} - the grid
 */
function dayGrid(view) {
  const leadingBlanks = Array.from({ length: view.state.month.getDay() }, () =>
    createElementTree("span", { "aria-hidden": "true" }),
  );
  const days = daysOfMonth(view.state.month).map((key, dayIndex) =>
    dayButton(view, key, dayIndex + 1),
  );
  return createElementTree(
    "div",
    { class: "date-picker__days", "aria-label": "Choose dates" },
    [...leadingBlanks, ...days],
  );
}

/**
 * The start / end date inputs shown in range mode.
 * @param {DateFilterView} view - the date filter
 * @returns {HTMLElement} - the two labelled inputs
 */
function rangeInputs(view) {
  const rangeField = (field, label, inputIndex) =>
    createElementTree(
      "label",
      null,
      label,
      createElementTree("input", {
        type: "date",
        id: `${RANGE_INPUT_ID_PREFIX}${field}`,
        name: field,
        value: view.state.draft[field],
        min: field === "end" ? view.state.draft.start : null,
        onchange: (event) => {
          view.state.draft = {
            ...view.state.draft,
            [field]: event.target.value,
          };
          renderPicker(view);
          // Keep focus on the start/end input that was just changed.
          view.picker.querySelectorAll("input")[inputIndex]?.focus();
        },
      }),
    );
  return createElementTree(
    "div",
    { class: "date-picker__range" },
    rangeField("start", "Start date", 0),
    rangeField("end", "End date", 1),
  );
}

/**
 * The Clear and Apply buttons.
 * @param {DateFilterView} view - the date filter
 * @returns {HTMLElement} - the row
 */
const actionRow = (view) =>
  createElementTree(
    "div",
    { class: "date-picker__actions" },
    createElementTree(
      "button",
      {
        type: "button",
        class: "button",
        onclick: () => {
          closePicker(view);
          view.onChange(null);
          view.triggerButton.focus();
        },
      },
      "Clear",
    ),
    createElementTree(
      "button",
      {
        type: "button",
        class: "button button--gold",
        disabled: !isSelectionComplete(view.state.draft),
        onclick: () => {
          const appliedSelection = copySelection(view.state.draft);
          closePicker(view);
          view.onChange(appliedSelection);
          view.triggerButton.focus();
        },
      },
      "Apply",
    ),
  );

/**
 * Draw the whole pop-over for the current draft.
 * @param {DateFilterView} view - the date filter
 * @returns {void}
 */
function renderPicker(view) {
  const { draft } = view.state;
  view.picker.replaceChildren();
  append(view.picker, [
    headingRow(view),
    createElementTree(
      "div",
      { class: "date-picker__modes", "aria-label": "Date selection mode" },
      modeButton(view, SELECTION_MODES.multiple, "Multiple dates"),
      modeButton(view, SELECTION_MODES.range, "Date range"),
    ),
    createElementTree(
      "p",
      { class: "date-picker__hint" },
      MODE_HINTS[draft.mode],
    ),
    monthRow(view),
    createElementTree(
      "div",
      { class: "date-picker__weekdays", "aria-hidden": "true" },
      WEEKDAY_LABELS.map((weekdayLabel) =>
        createElementTree("span", null, weekdayLabel),
      ),
    ),
    dayGrid(view),
    draft.mode === SELECTION_MODES.range && rangeInputs(view),
    createElementTree(
      "p",
      { class: "date-picker__summary", role: "status" },
      describeDraft(draft),
    ),
    actionRow(view),
  ]);
}

/**
 * Show the applied filter on the calendar button.
 * @param {DateFilterView} view - the date filter
 * @param {object|null} selection - the applied selection, or null for none
 * @returns {void}
 */
function renderTrigger(view, selection) {
  view.state.applied = selection;
  const label = describeAppliedSelection(selection) ?? NO_FILTER_LABEL;
  view.triggerButton.setAttribute(
    "aria-label",
    selection ? `Filter event dates: ${label}` : label,
  );
  view.triggerButton.title = label;
  view.triggerButton.classList.toggle(
    "date-filter__trigger--active",
    Boolean(selection),
  );
}

/**
 * The calendar button and the (still empty) pop-over element.
 * @param {DateFilterView} view - the date filter, whose triggerButton and picker are set
 * @returns {void}
 */
function createElements(view) {
  view.triggerButton = createElementTree(
    "button",
    {
      type: "button",
      class: "date-filter__trigger",
      "aria-label": NO_FILTER_LABEL,
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      "aria-controls": "event-date-picker",
      onclick: () => (view.state.isOpen ? closePicker(view) : openPicker(view)),
    },
    createElementTree("span", {
      class: "calendar-icon",
      "aria-hidden": "true",
    }),
  );
  view.picker = createElementTree("div", {
    id: "event-date-picker",
    class: "date-picker",
    popover: "auto",
    role: "dialog",
    "aria-modal": "false",
    "aria-labelledby": "date-picker-title",
    hidden: true,
    onkeydown: (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeAndRefocus(view);
    },
    ontoggle: (event) => {
      if (event.newState !== "closed") return;
      view.state.isOpen = false;
      view.triggerButton.setAttribute("aria-expanded", "false");
    },
  });
}

/**
 * Create the date filter: a calendar with a draft selection; Apply updates the shared
 * list/map filter.
 * @param {HTMLElement} root - where the calendar button goes (#event-date-filter)
 * @param {{onChange: (selection: object|null) => void, now?: Date}} dependencies -
 *   what to do with an applied selection, and today (injected for tests)
 * @returns {{render(selection: object|null): void}} - render shows the applied filter
 */
export function createDateFilter(root, { onChange, now = new Date() }) {
  // "Today" and the month shown first follow the Pacific calendar, like the event
  // times, so a visitor in another zone sees the same days the list is grouped by.
  const todayKey = eventDayKey(now);
  /** @type {DateFilterView} */
  const view = {
    state: {
      month: monthStart(dateOfDayKey(todayKey)),
      draft: emptySelection(),
      applied: null,
      isOpen: false,
    },
    todayKey,
    onChange,
  };
  createElements(view);
  root.replaceChildren(view.triggerButton, view.picker);
  document.addEventListener("pointerdown", (event) => {
    if (view.state.isOpen && !root.contains(event.target)) closePicker(view);
  });
  renderTrigger(view, null);
  return { render: (selection) => renderTrigger(view, selection) };
}
