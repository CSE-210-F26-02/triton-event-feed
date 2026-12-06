import { describe, expect, it } from "vitest";
import {
  SELECTION_MODES,
  copySelection,
  dayKey,
  daysOfMonth,
  describeAppliedSelection,
  describeDraft,
  emptySelection,
  isDaySelected,
  isSelectionComplete,
  monthToShow,
  selectDay,
  shiftMonth,
} from "../src/events/dateSelection.js";

const range = (start, end) => ({
  ...emptySelection(SELECTION_MODES.range),
  start,
  end,
});

describe("dateSelection: multiple days", () => {
  it("toggles days and keeps them sorted, without changing the input", () => {
    const empty = emptySelection();
    const twoDays = selectDay(selectDay(empty, "2026-11-14"), "2026-11-12");
    expect(twoDays.dates).toEqual(["2026-11-12", "2026-11-14"]);
    expect(empty.dates).toEqual([]);
    expect(selectDay(twoDays, "2026-11-12").dates).toEqual(["2026-11-14"]);
  });

  it("is complete with at least one day, and describes the count", () => {
    expect(isSelectionComplete(emptySelection())).toBe(false);
    const oneDay = selectDay(emptySelection(), "2026-11-12");
    expect(isSelectionComplete(oneDay)).toBe(true);
    expect(describeDraft(oneDay)).toBe("1 date selected");
    expect(describeDraft(selectDay(oneDay, "2026-11-13"))).toBe(
      "2 dates selected",
    );
    expect(isDaySelected(oneDay, "2026-11-12")).toBe(true);
    expect(isDaySelected(oneDay, "2026-11-13")).toBe(false);
  });
});

describe("dateSelection: a range", () => {
  it("starts on the first click, ends on the second (in either order)", () => {
    const started = selectDay(
      emptySelection(SELECTION_MODES.range),
      "2026-11-14",
    );
    expect(started).toMatchObject({ start: "2026-11-14", end: "" });
    expect(describeDraft(started)).toBe("Now choose the end date.");
    const finished = selectDay(started, "2026-11-12");
    expect(finished).toMatchObject({ start: "2026-11-12", end: "2026-11-14" });
    expect(selectDay(finished, "2026-11-20")).toMatchObject({
      start: "2026-11-20",
      end: "",
    });
  });

  it("selects every day inside the range", () => {
    const selection = range("2026-11-12", "2026-11-14");
    expect(isDaySelected(selection, "2026-11-13")).toBe(true);
    expect(isDaySelected(selection, "2026-11-15")).toBe(false);
    expect(isDaySelected(range("2026-11-12", ""), "2026-11-12")).toBe(true);
  });

  it("is only complete when ordered, and explains why not", () => {
    expect(describeDraft(range("", ""))).toBe("Choose a start and end date.");
    expect(isSelectionComplete(range("2026-11-14", "2026-11-12"))).toBe(false);
    expect(describeDraft(range("2026-11-14", "2026-11-12"))).toBe(
      "End date must be on or after start date.",
    );
    expect(isSelectionComplete(range("2026-11-12", "2026-11-12"))).toBe(true);
  });
});

describe("dateSelection helpers", () => {
  it("describes an applied filter, or none", () => {
    expect(describeAppliedSelection(null)).toBeNull();
    expect(describeAppliedSelection(range("2026-11-12", "2026-11-14"))).toBe(
      "Nov 12, 2026 – Nov 14, 2026",
    );
    expect(
      describeAppliedSelection({ ...emptySelection(), dates: ["2026-11-12"] }),
    ).toBe("Nov 12, 2026");
  });

  it("copies a selection deeply enough to edit it", () => {
    const original = { ...emptySelection(), dates: ["2026-11-12"] };
    const copy = copySelection(original);
    copy.dates.push("2026-11-13");
    expect(original.dates).toEqual(["2026-11-12"]);
    expect(copySelection(null)).toEqual(emptySelection());
  });

  it("finds the month to open on, and lists a month's days", () => {
    const november = new Date(2026, 10, 1);
    expect(monthToShow(emptySelection(), november)).toBe(november);
    expect(monthToShow(range("2027-02-03", ""), november)).toEqual(
      new Date(2027, 1, 1),
    );
    expect(shiftMonth(november, 2)).toEqual(new Date(2027, 0, 1));
    const days = daysOfMonth(new Date(2028, 1, 1)); // a leap-year February
    expect(days).toHaveLength(29);
    expect(days[0]).toBe("2028-02-01");
    expect(days.at(-1)).toBe("2028-02-29");
  });
});

describe("dayKey", () => {
  it("keys a date by the viewer's own calendar, zero-padded", () => {
    expect(dayKey(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
    expect(dayKey(new Date(2026, 10, 21))).toBe("2026-11-21");
  });
});
