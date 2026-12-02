import { afterEach, describe, expect, it, vi } from "vitest";
import { filterEventsByDate } from "../src/filters.js";
import {
  createDateFilter,
  readDateSelection,
  writeDateSelection,
} from "../src/views/dateFilter.js";

const selection = (dates) => ({ mode: "multiple", dates });
const event = (startsAt, endsAt) => ({ startsAt, endsAt });

describe("date selection URLs", () => {
  it("round-trips individual dates and ranges alongside other parameters", () => {
    const params = new URLSearchParams("event=abc&date=2026-11-27");
    expect(readDateSelection(params)).toMatchObject(selection(["2026-11-27"]));
    const multiple = selection(["2026-11-27", "2026-12-02"]);
    writeDateSelection(params, multiple);
    expect(params.getAll("date")).toEqual(multiple.dates);
    expect(readDateSelection(params)).toMatchObject(multiple);
    const range = { mode: "range", start: "2026-11-28", end: "2026-12-02" };
    writeDateSelection(params, range);
    expect(params.get("date")).toBe("2026-11-28..2026-12-02");
    expect(readDateSelection(params)).toMatchObject(range);
    writeDateSelection(params, null);
    expect(params.toString()).toBe("event=abc");
  });

  it("ignores invalid dates and restores a quick pick only while it still matches", () => {
    expect(
      readDateSelection(new URLSearchParams("date=2026-02-29")),
    ).toBeNull();
    expect(
      readDateSelection(new URLSearchParams("date=2026-12-02..2026-12-01")),
    ).toBeNull();
    const params = new URLSearchParams("date=2026-11-27&datePreset=today");
    expect(
      readDateSelection(params, new Date("2026-11-28T06:00:00Z")),
    ).toMatchObject({ dates: ["2026-11-27"], preset: "today" });
    expect(
      readDateSelection(params, new Date("2026-11-28T10:00:00Z")),
    ).not.toHaveProperty("preset");
  });
});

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
  const setup = (options = {}) => {
    const root = document.createElement("div");
    document.body.append(root);
    const onChange = vi.fn();
    const view = createDateFilter(root, {
      onChange,
      now: new Date(2026, 10, 21),
      ...options,
    });
    root.querySelector(".date-filter__trigger").click();
    return { root, onChange, view };
  };
  const day = (root, key) => root.querySelector(`[data-date="${key}"]`).click();
  const apply = (root) =>
    [...root.querySelectorAll("button")]
      .find((b) => b.textContent === "Apply")
      .click();

  it("applies the quick picks using Pacific days and restores all upcoming", () => {
    const quickPicksRoot = document.createElement("div");
    const { view, onChange } = setup({
      quickPicksRoot,
      now: new Date("2026-12-01T03:00:00Z"),
    });
    const button = (preset) =>
      quickPicksRoot.querySelector(`[data-preset="${preset}"]`);
    expect(button("all").getAttribute("aria-pressed")).toBe("true");
    button("today").click();
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ dates: ["2026-11-30"] }),
    );
    button("tomorrow").click();
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ dates: ["2026-12-01"] }),
    );
    button("weekend").click();
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: "2026-12-05", end: "2026-12-06" }),
    );
    button("week").click();
    const week = onChange.mock.lastCall[0];
    expect(week).toMatchObject({ start: "2026-11-30", end: "2026-12-06" });
    view.render(week);
    expect(button("week").getAttribute("aria-pressed")).toBe("true");
    button("all").click();
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("marks dates with events and ignores results from a previous month", async () => {
    let resolveNovember;
    const november = new Promise((resolve) => (resolveNovember = resolve));
    const loadMonthEvents = vi
      .fn()
      .mockReturnValueOnce(november)
      .mockResolvedValueOnce([
        event("2026-12-02T23:00:00-08:00", "2026-12-03T01:00:00-08:00"),
      ]);
    const { root } = setup({ loadMonthEvents });
    root.querySelector('[aria-label="Next month"]').click();
    await Promise.resolve();
    resolveNovember([
      event("2026-11-30T21:00:00-08:00", "2026-12-01T01:00:00-08:00"),
    ]);
    await Promise.resolve();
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
    day(root, "2026-12-02");
    expect(
      root
        .querySelector('[data-date="2026-12-02"]')
        .classList.contains("date-picker__day--has-events"),
    ).toBe(true);
  });

  it("keeps a cross-month multi-selection as a draft until Apply", () => {
    const { root, onChange } = setup();
    day(root, "2026-11-21");
    day(root, "2026-11-22");
    day(root, "2026-11-22");
    root.querySelector('[aria-label="Next month"]').click();
    day(root, "2026-12-02");
    expect(onChange).not.toHaveBeenCalled();
    apply(root);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "multiple",
        dates: ["2026-11-21", "2026-12-02"],
      }),
    );
    expect(root.querySelector("#event-date-picker").hidden).toBe(true);
  });

  it("supports reverse-order range clicks and requires a completed range", () => {
    const { root, onChange } = setup();
    root.querySelector('[data-mode="range"]').click();
    day(root, "2026-11-25");
    expect(
      [...root.querySelectorAll("button")].find(
        (b) => b.textContent === "Apply",
      ).disabled,
    ).toBe(true);
    day(root, "2026-11-21");
    apply(root);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "range",
        start: "2026-11-21",
        end: "2026-11-25",
      }),
    );
  });

  it("rejects an inverted typed range, and Clear removes the filter", () => {
    const { root, onChange } = setup();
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
        (b) => b.textContent === "Apply",
      ).disabled,
    ).toBe(true);
    [...root.querySelectorAll("button")]
      .find((b) => b.textContent === "Clear")
      .click();
    expect(onChange).toHaveBeenCalledWith(null);
    expect(root.querySelector("#event-date-picker").hidden).toBe(false);
    expect(
      root.querySelector('[data-mode="range"]').getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      [...root.querySelectorAll("input")].map((input) => input.value),
    ).toEqual(["", ""]);
    expect(root.querySelector('[data-date="2026-11-21"]')).not.toBeNull();
  });

  it("Escape closes without applying draft changes", () => {
    const { root, onChange } = setup();
    day(root, "2026-11-21");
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
