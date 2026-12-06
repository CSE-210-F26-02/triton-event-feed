/**
 * The calendar button that filters the list and map by event date. Its pop-over
 * (views/datePicker.js) is loaded the first time the button is pressed.
 * @module views/dateFilter
 */
import { createElementTree } from "../dom.js";
import {
  dateOfDayKey,
  describeAppliedSelection,
  emptySelection,
  monthStart,
} from "../events/dateSelection.js";
import { eventDayKey } from "../events/eventDays.js";
import { createLazyLoader, runInBackground } from "../util.js";

/** The calendar button's label while no date filter is applied. */
const NO_FILTER_LABEL = "Choose event dates";

/**
 * @typedef {object} DateFilterView
 * @property {{month: Date, draft: import('../events/dateSelection.js').DateSelection,
 *   applied: import('../events/dateSelection.js').DateSelection|null, isOpen: boolean,
 *   eventDaySpans: {firstDay: string, lastDay: string}[], monthRequest: number}} state -
 *   the month shown, the selection being edited, the applied one, visibility, the days
 *   the month's events cover, and a counter that drops an outdated month's answer
 * @property {HTMLButtonElement} triggerButton - the calendar button
 * @property {HTMLElement} picker - the pop-over
 * @property {() => string} todayKey - today on the Pacific calendar (the zone the site
 *   shows event times in), e.g. "2026-11-21"; marked in the grid
 * @property {((firstDay: string, nextMonthDay: string) => Promise<object[]>)|null}
 *   loadMonthEvents - the events of a month (first day, first day of the next month)
 * @property {(selection: object|null) => void} onChange - receives an applied
 *   selection, or null when the filter is cleared
 * @property {() => Promise<typeof import("./datePicker.js")>} loadCalendar - loads
 *   the pop-over's code (once)
 * @property {typeof import("./datePicker.js")|null} calendar - that code, once loaded
 *   (it always is while the pop-over is open)
 */

/**
 * Open the pop-over, or close it when it is open, loading its code first.
 * @param {DateFilterView} view - the date filter
 * @returns {Promise<void>} - resolves once it is shown or hidden
 */
async function togglePicker(view) {
  const calendar = await view.loadCalendar();
  if (view.state.isOpen) calendar.closePicker(view);
  else calendar.openPicker(view);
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
      onclick: () =>
        runInBackground(togglePicker(view), "Opening the calendar"),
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
      view.calendar?.closeAndRefocus(view);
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
 * @param {{onChange: (selection: object|null) => void, now?: Date,
 *   loadMonthEvents?: (firstDay: string, nextMonthDay: string) => Promise<object[]>}}
 *   dependencies - what to do with an applied selection; today (injected for tests;
 *   otherwise the current day, so a page left open past midnight moves on); and how to
 *   find a month's events, for the dots on days with events
 * @returns {{render(selection: object|null): void}} - render shows the applied filter
 */
export function createDateFilter(
  root,
  { onChange, now = null, loadMonthEvents = null },
) {
  // "Today" and the month shown first follow the Pacific calendar, like the event
  // times, so a visitor in another zone sees the same days the list is grouped by.
  const todayKey = () => eventDayKey(now ?? new Date());
  /** @type {DateFilterView} */
  const view = {
    state: {
      month: monthStart(dateOfDayKey(todayKey())),
      draft: emptySelection(),
      applied: null,
      isOpen: false,
      eventDaySpans: [],
      monthRequest: 0,
    },
    todayKey,
    loadMonthEvents,
    onChange,
    calendar: null,
  };
  view.loadCalendar = createLazyLoader(async () => {
    view.calendar = await import("./datePicker.js");
    return view.calendar;
  });
  createElements(view);
  root.replaceChildren(view.triggerButton, view.picker);
  document.addEventListener("pointerdown", (event) => {
    if (view.state.isOpen && !root.contains(event.target))
      view.calendar?.closePicker(view);
  });
  renderTrigger(view, null);
  return { render: (selection) => renderTrigger(view, selection) };
}
