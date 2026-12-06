import { afterEach, describe, expect, it, vi } from "vitest";
import { filterEventsByDate } from "../src/events/eventDays.js";
import { compareDayKeys } from "../src/events/dateSelection.js";
import { createDateFilter } from "../src/views/dateFilter.js";

const selection = (dates) => ({ mode: "multiple", dates });
const event = (startsAt, endsAt) => ({ startsAt, endsAt });

describe("calendar date matching", () => {
  it("matches separate Pacific days and events crossing midnight", () => {
    const overnight = event(
      "2026-11-20T23:00:00-08:00",
      "2026-11-21T01:00:00-08:00",
    );
    const unselected = event(
      "2026-11-22T10:00:00-08:00",
      "2026-11-22T11:00:00-08:00",
    );
    const later = event(
      "2026-12-01T10:00:00-08:00",
      "2026-12-01T11:00:00-08:00",
    );
    expect(
      filterEventsByDate(
        [overnight, unselected, later],
        selection(["2026-11-21", "2026-12-01"]),
      ),
    ).toEqual([overnight, later]);
  });

  it("includes both range dates, excluding an event ending exactly at the start", () => {
    const midnightEnd = event(
      "2026-11-20T22:00:00-08:00",
      "2026-11-21T00:00:00-08:00",
    );
    const start = event(
      "2026-11-21T00:00:00-08:00",
      "2026-11-21T01:00:00-08:00",
    );
    const end = event("2026-11-23T23:30:00-08:00", "2026-11-24T01:00:00-08:00");
    const after = event(
      "2026-11-24T00:00:00-08:00",
      "2026-11-24T01:00:00-08:00",
    );
    expect(
      filterEventsByDate([midnightEnd, start, end, after], {
        mode: "range",
        start: "2026-11-21",
        end: "2026-11-23",
      }),
    ).toEqual([start, end]);
  });

  it("uses actual Pacific day boundaries on a daylight saving transition", () => {
    const eventAtEnd = event(
      "2026-11-01T23:30:00-08:00",
      "2026-11-02T00:30:00-08:00",
    );
    expect(filterEventsByDate([eventAtEnd], selection(["2026-11-01"]))).toEqual(
      [eventAtEnd],
    );
    const events = [eventAtEnd];
    expect(filterEventsByDate(events, null)).toBe(events);
  });
});

describe("date picker", () => {
  afterEach(() => document.body.replaceChildren());
  /**
   * Open the calendar (its code loads on the first press) and wait until it shows.
   * @param {HTMLElement} root - the date filter's element
   * @returns {Promise<void>} - resolves once the pop-over is open
   */
  const openCalendar = async (root) => {
    root.querySelector(".date-filter__trigger").click();
    await vi.waitFor(() =>
      expect(root.querySelector("#event-date-picker").hidden).toBe(false),
    );
  };
  const setup = async (options = {}) => {
    const root = document.createElement("div");
    document.body.append(root);
    const onChange = vi.fn();
    const view = createDateFilter(root, {
      onChange,
      now: new Date("2026-11-21T12:00:00-08:00"),
      ...options,
    });
    await openCalendar(root);
    return { root, onChange, view };
  };

  it("marks today, and opens on its month, by the Pacific calendar", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    // 5 AM UTC on December 1 is still 9 PM on November 30 in San Diego.
    createDateFilter(root, {
      onChange: vi.fn(),
      now: new Date("2026-12-01T05:00:00Z"),
    });
    await openCalendar(root);
    const today = root.querySelector('[aria-current="date"]');
    expect(today.dataset.date).toBe("2026-11-30");
    expect(root.querySelector("[data-date='2026-12-01']")).toBeNull();
  });
  const clickDay = (root, key) =>
    root.querySelector(`[data-date="${key}"]`).click();
  const clickApplyButton = (root) =>
    [...root.querySelectorAll("button")]
      .find((button) => button.textContent === "Apply")
      .click();

  it("keeps a cross-month multi-selection as a draft until Apply", async () => {
    const { root, onChange } = await setup();
    clickDay(root, "2026-11-21");
    clickDay(root, "2026-11-22");
    clickDay(root, "2026-11-22");
    root.querySelector('[aria-label="Next month"]').click();
    clickDay(root, "2026-12-02");
    expect(onChange).not.toHaveBeenCalled();
    clickApplyButton(root);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "multiple",
        dates: ["2026-11-21", "2026-12-02"],
      }),
    );
    expect(root.querySelector("#event-date-picker").hidden).toBe(true);
  });

  it("supports reverse-order range clicks and requires a completed range", async () => {
    const { root, onChange } = await setup();
    root.querySelector('[data-mode="range"]').click();
    clickDay(root, "2026-11-25");
    expect(
      [...root.querySelectorAll("button")].find(
        (button) => button.textContent === "Apply",
      ).disabled,
    ).toBe(true);
    clickDay(root, "2026-11-21");
    clickApplyButton(root);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "range",
        start: "2026-11-21",
        end: "2026-11-25",
      }),
    );
  });

  it("gives each range input an id and a name (browsers flag unnamed fields)", async () => {
    const { root } = await setup();
    root.querySelector('[data-mode="range"]').click();
    const inputs = [...root.querySelectorAll("input[type=date]")];
    expect(inputs.map((input) => [input.id, input.name])).toEqual([
      ["event-date-start", "start"],
      ["event-date-end", "end"],
    ]);
    expect(inputs.every((input) => input.labels.length === 1)).toBe(true);
  });

  it("rejects an inverted typed range, and Clear removes the filter", async () => {
    const { root, onChange } = await setup();
    root.querySelector('[data-mode="range"]').click();
    const setDate = (index, value) => {
      const input = root.querySelectorAll("input")[index];
      input.value = value;
      input.dispatchEvent(new Event("change"));
    };
    setDate(0, "2026-11-25");
    setDate(1, "2026-11-21");
    expect(root.textContent).toContain(
      "End date must be on or after start date.",
    );
    expect(
      [...root.querySelectorAll("button")].find(
        (button) => button.textContent === "Apply",
      ).disabled,
    ).toBe(true);
    [...root.querySelectorAll("button")]
      .find((button) => button.textContent === "Clear")
      .click();
    expect(onChange).toHaveBeenCalledWith(null);
    // The calendar stays open, in the same mode, to pick other days.
    expect(root.querySelector("#event-date-picker").hidden).toBe(false);
    expect(
      root.querySelector('[data-mode="range"]').getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      [...root.querySelectorAll("input")].map((input) => input.value),
    ).toEqual(["", ""]);
    expect(root.querySelector('[data-date="2026-11-21"]')).not.toBeNull();
  });

  it("marks days with events and ignores results from a previous month", async () => {
    let resolveNovember;
    const november = new Promise((resolve) => (resolveNovember = resolve));
    const loadMonthEvents = vi
      .fn()
      .mockReturnValueOnce(november)
      .mockResolvedValueOnce([
        event("2026-12-02T23:00:00-08:00", "2026-12-03T01:00:00-08:00"),
      ]);
    const { root } = await setup({ loadMonthEvents });
    root.querySelector('[aria-label="Next month"]').click();
    await vi.waitFor(() => expect(loadMonthEvents).toHaveBeenCalledTimes(2));
    resolveNovember([
      event("2026-11-30T21:00:00-08:00", "2026-12-01T01:00:00-08:00"),
    ]);
    await vi.waitFor(() =>
      expect(
        root.querySelectorAll(".date-picker__day--has-events"),
      ).toHaveLength(2),
    );
    expect(loadMonthEvents.mock.calls).toEqual([
      ["2026-11-01", "2026-12-01"],
      ["2026-12-01", "2027-01-01"],
    ]);
    const marked = [...root.querySelectorAll(".date-picker__day--has-events")];
    expect(marked.map((button) => button.dataset.date)).toEqual([
      "2026-12-02",
      "2026-12-03",
    ]);
    expect(marked[0].getAttribute("aria-description")).toBe("Events scheduled");
    clickDay(root, "2026-12-02");
    expect(
      root
        .querySelector('[data-date="2026-12-02"]')
        .classList.contains("date-picker__day--has-events"),
    ).toBe(true);
  });

  it("strips a quick pick's preset from a selection applied in the calendar", async () => {
    const { root, onChange } = await setup();
    clickDay(root, "2026-11-21");
    clickApplyButton(root);
    expect(onChange.mock.lastCall[0]).not.toHaveProperty("preset");
  });

  it("Escape closes without applying draft changes", async () => {
    const { root, onChange } = await setup();
    clickDay(root, "2026-11-21");
    root
      .querySelector("#event-date-picker")
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    expect(onChange).not.toHaveBeenCalled();
    expect(
      root.querySelector(".date-filter__trigger").getAttribute("aria-expanded"),
    ).toBe("false");
  });
});

describe("compareDayKeys", () => {
  it("orders day keys chronologically across months and years", () => {
    const keys = ["2027-01-02", "2026-11-21", "2026-12-01", "2026-11-03"];
    expect([...keys].sort(compareDayKeys)).toEqual([
      "2026-11-03",
      "2026-11-21",
      "2026-12-01",
      "2027-01-02",
    ]);
  });

  it("returns 0 for equal keys and a signed result otherwise", () => {
    expect(compareDayKeys("2026-11-21", "2026-11-21")).toBe(0);
    expect(compareDayKeys("2026-11-20", "2026-11-21")).toBeLessThan(0);
    expect(compareDayKeys("2026-11-22", "2026-11-21")).toBeGreaterThan(0);
  });
});
