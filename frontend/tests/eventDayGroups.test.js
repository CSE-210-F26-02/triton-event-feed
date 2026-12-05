import { describe, expect, it } from "vitest";
import { dayLabel, groupByDay } from "../src/events/eventDayGroups.js";

describe("groupByDay", () => {
  const now = new Date("2026-11-11T12:00:00-08:00");
  const pacificEventAt = (day, hour) => ({
    startsAt: `2026-11-${day}T${String(hour).padStart(2, "0")}:00:00-08:00`,
    uri: `${day}-${hour}`,
  });

  it("labels Today, Tomorrow, weekday, then date; chronological groups", () => {
    const groups = groupByDay(
      [
        pacificEventAt(20, 9),
        pacificEventAt(13, 9),
        pacificEventAt(12, 9),
        pacificEventAt(11, 18),
      ],
      {
        now,
        locale: "en-US",
      },
    );
    expect(groups.map((group) => group.label)).toEqual([
      "Today",
      "Tomorrow",
      "Friday",
      "Fri, Nov 20",
    ]);
  });

  it("puts in-progress events (started earlier) under Today, keeps order within a group", () => {
    const groups = groupByDay(
      [pacificEventAt(11, 15), pacificEventAt(10, 20), pacificEventAt(11, 13)],
      {
        now,
        locale: "en-US",
      },
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("Today");
    expect(groups[0].events.map((event) => event.uri)).toEqual([
      "11-15",
      "10-20",
      "11-13",
    ]);
  });
});

describe("dayLabel", () => {
  it("counts Today / Tomorrow on the Pacific calendar", () => {
    const now = new Date("2026-12-01T05:00:00Z"); // 9 PM Nov 30, Pacific
    expect(dayLabel(new Date("2026-12-01T07:30:00Z"), now, "en-US")).toBe(
      "Today",
    );
    expect(dayLabel(new Date("2026-12-01T09:00:00Z"), now, "en-US")).toBe(
      "Tomorrow",
    );
  });
});
