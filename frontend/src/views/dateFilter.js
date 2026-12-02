import { append, h } from "../dom.js";
import { dayKey, eventDateSpan, eventDayKey } from "../filters.js";

const emptySelection = () => ({
  mode: "multiple",
  dates: [],
  start: "",
  end: "",
});

// The YYYY-MM-DD keys are zero-padded, so string order is chronological.
const compareDates = (first, second) => first.localeCompare(second);

const formatDay = (key) =>
  new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${key}T12:00:00`));

const QUICK_PICKS = [
  ["today", "Today"],
  ["tomorrow", "Tomorrow"],
  ["weekend", "This weekend"],
  ["week", "This week"],
  ["all", "All upcoming"],
];

function quickSelection(preset, todayKey) {
  if (preset === "all") return null;
  // Add calendar days in UTC after determining the Pacific day, so DST
  // and the browser's time zone do not shift the selected dates.
  const today = new Date(`${todayKey}T00:00:00Z`);
  const monday = -((today.getUTCDay() + 6) % 7);
  const dateAt = (offset) => {
    const day = new Date(today);
    day.setUTCDate(day.getUTCDate() + offset);
    return day.toISOString().slice(0, 10);
  };
  if (preset === "today" || preset === "tomorrow") {
    return {
      ...emptySelection(),
      preset,
      dates: [dateAt(preset === "today" ? 0 : 1)],
    };
  }
  return {
    ...emptySelection(),
    preset,
    mode: "range",
    start: dateAt(preset === "weekend" ? monday + 5 : monday),
    end: dateAt(monday + 6),
  };
}

const dateValues = (selection) =>
  selection.mode === "range"
    ? [`${selection.start}..${selection.end}`]
    : selection.dates;

function isDateKey(key) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
  const date = new Date(`${key}T00:00:00Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === key;
}

/** Read fixed Pacific calendar dates from a shareable URL. */
export function readDateSelection(params, now = new Date()) {
  const values = params.getAll("date");
  const range = values.length === 1 ? values[0].split("..") : [];
  let selection;
  if (range.length === 2) {
    const [start, end] = range;
    if (!isDateKey(start) || !isDateKey(end) || start > end) return null;
    selection = { ...emptySelection(), mode: "range", start, end };
  } else {
    const dates = [...new Set(values.filter(isDateKey))].sort(compareDates);
    if (!dates.length) return null;
    selection = { ...emptySelection(), dates };
  }
  const preset = params.get("datePreset");
  if (QUICK_PICKS.some(([key]) => key === preset)) {
    const current = quickSelection(preset, eventDayKey(now));
    if (current && dateValues(current).join() === dateValues(selection).join())
      selection.preset = preset;
  }
  return selection;
}

/** Update only the date filter parameters on a URL. */
export function writeDateSelection(params, selection) {
  params.delete("date");
  params.delete("datePreset");
  if (!selection) return;
  for (const date of dateValues(selection)) params.append("date", date);
  if (selection.preset) params.set("datePreset", selection.preset);
}

/** Calendar with draft selections; Apply updates the shared list/map filter. */
export function createDateFilter(
  root,
  { onChange, loadMonthEvents, quickPicksRoot, now },
) {
  const todayKey = () => eventDayKey(now ?? new Date());
  let month = new Date(`${todayKey().slice(0, 7)}-01T12:00:00`);
  let draft = emptySelection();
  let applied = null;
  let isOpen = false;
  let eventSpans = [];
  let monthRequest = 0;
  const trigger = h(
    "button",
    {
      type: "button",
      class: "date-filter__trigger",
      "aria-label": "Choose event dates",
      "aria-haspopup": "dialog",
      "aria-expanded": "false",
      "aria-controls": "event-date-picker",
      onclick: () => (isOpen ? close() : open()),
    },
    h("span", { class: "calendar-icon", "aria-hidden": "true" }),
  );
  const picker = h("div", {
    id: "event-date-picker",
    class: "date-picker",
    popover: "auto",
    role: "dialog",
    "aria-modal": "false",
    "aria-labelledby": "date-picker-title",
    hidden: true,
    onkeydown: (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        trigger.focus();
      }
    },
    ontoggle: (event) => {
      if (event.newState === "closed") {
        isOpen = false;
        trigger.setAttribute("aria-expanded", "false");
      }
    },
  });
  root.replaceChildren(trigger, picker);
  const quickButtons = quickPicksRoot
    ? QUICK_PICKS.map(([preset, label]) =>
        h(
          "button",
          {
            type: "button",
            class: "date-quick-picks__button",
            dataset: { preset },
            onclick: () => onChange(quickSelection(preset, todayKey())),
          },
          label,
        ),
      )
    : [];
  quickPicksRoot?.replaceChildren(...quickButtons);

  function close() {
    if (typeof picker.hidePopover === "function") picker.hidePopover();
    picker.hidden = true;
    isOpen = false;
    trigger.setAttribute("aria-expanded", "false");
  }

  function markEventDays() {
    for (const button of picker.querySelectorAll("[data-date]")) {
      const key = button.dataset.date;
      const hasEvents = eventSpans.some(
        ([first, last]) => first <= key && key <= last,
      );
      button.classList.toggle("date-picker__day--has-events", hasEvents);
      if (hasEvents)
        button.setAttribute("aria-description", "Events scheduled");
      else button.removeAttribute("aria-description");
    }
  }

  async function loadEventDays() {
    if (!loadMonthEvents) return;
    const request = ++monthRequest;
    eventSpans = [];
    markEventDays();
    const nextMonth = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    const events = await loadMonthEvents(dayKey(month), dayKey(nextMonth));
    if (request !== monthRequest || !isOpen) return;
    eventSpans = events.map(eventDateSpan).filter(Boolean);
    markEventDays();
  }

  function open() {
    draft = applied
      ? { ...applied, dates: [...(applied.dates || [])] }
      : emptySelection();
    const first = draft.mode === "range" ? draft.start : draft.dates[0];
    if (first) {
      const day = new Date(`${first}T12:00:00`);
      month = new Date(day.getFullYear(), day.getMonth(), 1);
    }
    draw();
    picker.hidden = false;
    const bounds = trigger.getBoundingClientRect();
    const width = Math.min(352, window.innerWidth - 32);
    picker.style.left = `${Math.max(16, Math.min(bounds.right - width, window.innerWidth - width - 16))}px`;
    const top = Math.max(
      16,
      Math.min(
        bounds.bottom + 8,
        window.innerHeight - Math.min(520, window.innerHeight - 32) - 16,
      ),
    );
    picker.style.top = `${top}px`;
    picker.style.maxHeight = `${window.innerHeight - top - 16}px`;
    if (typeof picker.showPopover === "function") picker.showPopover();
    isOpen = true;
    trigger.setAttribute("aria-expanded", "true");
    picker.querySelector('[aria-pressed="true"]')?.focus();
    void loadEventDays();
  }

  function selectDay(key) {
    if (draft.mode === "multiple") {
      draft.dates = draft.dates.includes(key)
        ? draft.dates.filter((d) => d !== key)
        : [...draft.dates, key].sort(compareDates);
    } else if (!draft.start || draft.end) {
      draft.start = key;
      draft.end = "";
    } else {
      [draft.start, draft.end] = [draft.start, key].sort(compareDates);
    }
    draw();
    picker.querySelector(`[data-date="${key}"]`)?.focus();
  }

  function draw() {
    const today = todayKey();
    const selected = (key) =>
      draft.mode === "multiple"
        ? draft.dates.includes(key)
        : Boolean(
            draft.start &&
            key >= draft.start &&
            key <= (draft.end || draft.start),
          );
    const days = new Date(
      month.getFullYear(),
      month.getMonth() + 1,
      0,
    ).getDate();
    const cells = Array.from({ length: month.getDay() }, () =>
      h("span", { "aria-hidden": "true" }),
    );
    for (let day = 1; day <= days; day++) {
      const date = new Date(month.getFullYear(), month.getMonth(), day);
      const key = dayKey(date);
      cells.push(
        h(
          "button",
          {
            type: "button",
            class: `date-picker__day${key === today ? " date-picker__day--today" : ""}`,
            "aria-label": formatDay(key),
            "aria-pressed": String(selected(key)),
            "aria-current": key === today ? "date" : null,
            dataset: { date: key },
            onclick: () => selectDay(key),
          },
          String(day),
        ),
      );
    }
    const modeButton = (mode, label) =>
      h(
        "button",
        {
          type: "button",
          "aria-pressed": String(draft.mode === mode),
          onclick: () => {
            draft = { ...emptySelection(), mode };
            draw();
            picker.querySelector(`[data-mode="${mode}"]`)?.focus();
          },
          dataset: { mode },
        },
        label,
      );
    const moveMonth = (offset) => {
      month = new Date(month.getFullYear(), month.getMonth() + offset, 1);
      draw();
      void loadEventDays();
      picker
        .querySelector(
          offset < 0
            ? '[aria-label="Previous month"]'
            : '[aria-label="Next month"]',
        )
        ?.focus();
    };
    const valid =
      draft.mode === "multiple"
        ? draft.dates.length > 0
        : Boolean(draft.start && draft.end && draft.start <= draft.end);
    const summary =
      draft.mode === "multiple"
        ? `${draft.dates.length} date${draft.dates.length === 1 ? "" : "s"} selected`
        : !draft.start
          ? "Choose a start and end date."
          : !draft.end
            ? "Now choose the end date."
            : draft.start > draft.end
              ? "End date must be on or after start date."
              : `${formatDay(draft.start)} – ${formatDay(draft.end)}`;
    picker.replaceChildren();
    append(picker, [
      h(
        "div",
        { class: "date-picker__heading" },
        h("h3", { id: "date-picker-title" }, "Event dates"),
        h("button", {
          type: "button",
          class: "date-picker__close",
          "aria-label": "Close calendar",
          onclick: () => {
            close();
            trigger.focus();
          },
        }),
      ),
      h(
        "div",
        { class: "date-picker__modes", "aria-label": "Date selection mode" },
        modeButton("multiple", "Multiple dates"),
        modeButton("range", "Date range"),
      ),
      h(
        "p",
        { class: "date-picker__hint" },
        draft.mode === "multiple"
          ? "Select one or more days. Click again to deselect."
          : "Select the first and last day of your range.",
      ),
      h(
        "div",
        { class: "date-picker__month" },
        h(
          "button",
          {
            type: "button",
            "aria-label": "Previous month",
            onclick: () => moveMonth(-1),
          },
          "‹",
        ),
        h(
          "span",
          { "aria-live": "polite" },
          new Intl.DateTimeFormat("en-US", {
            month: "long",
            year: "numeric",
          }).format(month),
        ),
        h(
          "button",
          {
            type: "button",
            "aria-label": "Next month",
            onclick: () => moveMonth(1),
          },
          "›",
        ),
      ),
      h(
        "div",
        { class: "date-picker__weekdays", "aria-hidden": "true" },
        ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) =>
          h("span", null, d),
        ),
      ),
      h(
        "div",
        { class: "date-picker__days", "aria-label": "Choose dates" },
        cells,
      ),
      draft.mode === "range" &&
        h(
          "div",
          { class: "date-picker__range" },
          ...["start", "end"].map((field) =>
            h(
              "label",
              null,
              field === "start" ? "Start date" : "End date",
              h("input", {
                type: "date",
                value: draft[field],
                min: field === "end" ? draft.start : null,
                onchange: (event) => {
                  draft[field] = event.target.value;
                  draw();
                  picker
                    .querySelectorAll("input")
                    .item(field === "start" ? 0 : 1)
                    ?.focus();
                },
              }),
            ),
          ),
        ),
      h("p", { class: "date-picker__summary", role: "status" }, summary),
      h(
        "div",
        { class: "date-picker__actions" },
        h(
          "button",
          {
            type: "button",
            class: "btn date-picker__clear",
            onclick: () => {
              draft = { ...emptySelection(), mode: draft.mode };
              onChange(null);
              draw();
              picker
                .querySelector(".date-picker__clear")
                .focus({ preventScroll: true });
            },
          },
          "Clear",
        ),
        h(
          "button",
          {
            type: "button",
            class: "btn btn--gold date-picker__apply",
            disabled: !valid,
            onclick: () => {
              const { mode, dates, start, end } = draft;
              const next = { mode, dates: [...dates], start, end };
              close();
              onChange(next);
              trigger.focus();
            },
          },
          "Apply",
        ),
      ),
    ]);
    markEventDays();
  }

  function render(selection) {
    applied = selection;
    const activePreset = selection ? selection.preset : "all";
    for (const button of quickButtons) {
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.preset === activePreset),
      );
    }
    const label = !selection
      ? "Choose event dates"
      : selection.mode === "range"
        ? `${formatDay(selection.start)} – ${formatDay(selection.end)}`
        : selection.dates.map(formatDay).join(", ");
    trigger.setAttribute(
      "aria-label",
      !selection ? label : `Filter event dates: ${label}`,
    );
    trigger.title = label;
    trigger.classList.toggle(
      "date-filter__trigger--active",
      Boolean(selection),
    );
  }
  document.addEventListener("pointerdown", (event) => {
    if (isOpen && !root.contains(event.target)) close();
  });
  render(null);
  return { render };
}
