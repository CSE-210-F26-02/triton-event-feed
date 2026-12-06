import { afterEach, describe, expect, it, vi } from "vitest";
import {
  quickSelection,
  readDateSelection,
  writeDateSelection,
} from "../src/events/dateQuickPicks.js";
import { createDateQuickPicks } from "../src/views/dateQuickPicks.js";

const selection = (dates) => ({ mode: "multiple", dates });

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
    expect(
      readDateSelection(new URLSearchParams("date=not-a-day&date=2026-12-01")),
    ).toMatchObject(selection(["2026-12-01"]));
    const params = new URLSearchParams("date=2026-11-27&datePreset=today");
    expect(
      readDateSelection(params, new Date("2026-11-28T06:00:00Z")),
    ).toMatchObject({ dates: ["2026-11-27"], preset: "today" });
    expect(
      readDateSelection(params, new Date("2026-11-28T10:00:00Z")),
    ).not.toHaveProperty("preset");
  });

  it("writes the preset of a quick pick", () => {
    const params = new URLSearchParams();
    writeDateSelection(params, quickSelection("weekend", "2026-11-30"));
    expect(params.toString()).toBe(
      "date=2026-12-05..2026-12-06&datePreset=weekend",
    );
  });
});

describe("quick picks", () => {
  it("works out each pick from today, with weeks starting on Monday", () => {
    expect(quickSelection("today", "2026-11-30")).toMatchObject({
      dates: ["2026-11-30"],
      preset: "today",
    });
    expect(quickSelection("tomorrow", "2026-11-30")).toMatchObject({
      dates: ["2026-12-01"],
    });
    expect(quickSelection("weekend", "2026-11-30")).toMatchObject({
      mode: "range",
      start: "2026-12-05",
      end: "2026-12-06",
    });
    // On a Sunday, "this week" is the week that ends today.
    expect(quickSelection("week", "2026-12-06")).toMatchObject({
      start: "2026-11-30",
      end: "2026-12-06",
    });
    expect(quickSelection("all", "2026-11-30")).toBeNull();
  });
});

describe("quick pick buttons", () => {
  afterEach(() => document.body.replaceChildren());

  it("applies the quick picks using Pacific days and restores all upcoming", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const onChange = vi.fn();
    // 3 AM UTC on December 1 is still November 30 in San Diego.
    const view = createDateQuickPicks(root, {
      onChange,
      now: () => new Date("2026-12-01T03:00:00Z"),
    });
    const button = (preset) => root.querySelector(`[data-preset="${preset}"]`);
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
    expect(button("all").getAttribute("aria-pressed")).toBe("false");
    button("all").click();
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("presses no button for a calendar selection", () => {
    const root = document.createElement("div");
    const view = createDateQuickPicks(root, { onChange: vi.fn() });
    view.render(selection(["2026-12-02"]));
    expect(root.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
  });
});
