import { describe, expect, it } from "vitest";
import {
  eventDayKey,
  eventQueryDateRange,
  filterEventsByDate,
  nextDayKey,
  selectionDaySpan,
  startOfEventDay,
} from "../src/events/eventDays.js";

describe("Pacific calendar days", () => {
  it("keys an instant by its Pacific date, whatever the viewer's zone", () => {
    expect(eventDayKey(new Date("2026-12-01T05:00:00Z"))).toBe("2026-11-30");
    expect(eventDayKey(Date.parse("2026-12-01T08:00:00Z"))).toBe("2026-12-01");
    // Summer: Pacific is UTC-7.
    expect(eventDayKey(new Date("2026-07-01T06:59:00Z"))).toBe("2026-06-30");
  });

  it("drops events whose times are missing, unreadable or reversed", () => {
    const selection = { mode: "multiple", dates: ["2026-11-21"] };
    const events = [
      { startsAt: "not a date", endsAt: "2026-11-21T10:00:00-08:00" },
      { startsAt: "2026-11-21T10:00:00-08:00", endsAt: "nope" },
      {
        startsAt: "2026-11-21T10:00:00-08:00",
        endsAt: "2026-11-21T09:00:00-08:00",
      },
      {},
    ];
    expect(filterEventsByDate(events, selection)).toEqual([]);
  });

  it("matches an event without an end on its start day", () => {
    const event = { startsAt: "2026-11-21T10:00:00-08:00" };
    expect(
      filterEventsByDate([event], { mode: "multiple", dates: ["2026-11-21"] }),
    ).toEqual([event]);
  });

  it("matches nothing for a selection without dates", () => {
    const event = {
      startsAt: "2026-11-21T10:00:00-08:00",
      endsAt: "2026-11-21T11:00:00-08:00",
    };
    expect(filterEventsByDate([event], { mode: "multiple" })).toEqual([]);
  });
});

describe("nextDayKey", () => {
  it("rolls over months, years and leap days", () => {
    expect(nextDayKey("2026-11-21")).toBe("2026-11-22");
    expect(nextDayKey("2026-11-30")).toBe("2026-12-01");
    expect(nextDayKey("2026-12-31")).toBe("2027-01-01");
    expect(nextDayKey("2028-02-28")).toBe("2028-02-29");
    expect(nextDayKey("2027-02-28")).toBe("2027-03-01");
  });
});

describe("startOfEventDay", () => {
  it("is Pacific midnight, in standard and daylight saving time", () => {
    expect(startOfEventDay("2026-11-21")).toBe("2026-11-21T08:00:00.000Z");
    expect(startOfEventDay("2026-07-01")).toBe("2026-07-01T07:00:00.000Z");
  });

  it("follows the clocks on daylight saving transition days", () => {
    // Spring forward (Mar 8, 2026) and fall back (Nov 1, 2026) happen at 2 AM.
    expect(startOfEventDay("2026-03-08")).toBe("2026-03-08T08:00:00.000Z");
    expect(startOfEventDay("2026-03-09")).toBe("2026-03-09T07:00:00.000Z");
    expect(startOfEventDay("2026-11-01")).toBe("2026-11-01T07:00:00.000Z");
    expect(startOfEventDay("2026-11-02")).toBe("2026-11-02T08:00:00.000Z");
  });

  it("refuses malformed keys and impossible dates", () => {
    for (const key of ["2027-02-30", "2026-13-01", "2026-1-01", "", null, 7])
      expect(startOfEventDay(key)).toBeNull();
  });
});

describe("selectionDaySpan", () => {
  it("spans the earliest to the latest picked day, in any order", () => {
    expect(
      selectionDaySpan({
        mode: "multiple",
        dates: ["2026-12-01", "2026-11-21", "2026-11-25"],
      }),
    ).toEqual({ firstDay: "2026-11-21", lastDay: "2026-12-01" });
  });

  it("spans a range, even a reversed one", () => {
    const range = { mode: "range", start: "2026-11-21", end: "2026-11-23" };
    expect(selectionDaySpan(range)).toEqual({
      firstDay: "2026-11-21",
      lastDay: "2026-11-23",
    });
    expect(
      selectionDaySpan({ ...range, start: "2026-11-23", end: "2026-11-21" }),
    ).toEqual({ firstDay: "2026-11-21", lastDay: "2026-11-23" });
  });

  it("is null for no selection, no days or a malformed day", () => {
    expect(selectionDaySpan(null)).toBeNull();
    expect(selectionDaySpan("2026-11-21")).toBeNull();
    expect(selectionDaySpan({ mode: "multiple", dates: [] })).toBeNull();
    expect(selectionDaySpan({ days: [] })).toBeNull();
    expect(
      selectionDaySpan({ mode: "range", start: "2026-11-21", end: "" }),
    ).toBeNull();
    expect(
      selectionDaySpan({ mode: "multiple", dates: ["2026-11-21", "soon"] }),
    ).toBeNull();
  });
});

describe("eventQueryDateRange", () => {
  const selection = { mode: "multiple", dates: ["2026-11-21", "2026-11-23"] };

  it("sends both limits while the earliest selected day is still ahead", () => {
    const now = new Date("2026-11-20T12:00:00-08:00");
    expect(eventQueryDateRange(selection, now)).toEqual({
      after: "2026-11-21T08:00:00.000Z",
      before: "2026-11-24T08:00:00.000Z",
    });
  });

  it("leaves `after` to the server once the earliest day has started", () => {
    // The server's `after` replaces its "hide ended events" cutoff.
    for (const now of [
      new Date("2026-11-21T00:00:00-08:00"),
      new Date("2026-11-22T09:00:00-08:00"),
    ])
      expect(eventQueryDateRange(selection, now)).toEqual({
        after: null,
        before: "2026-11-24T08:00:00.000Z",
      });
  });

  it("never sends `after` without a usable clock", () => {
    for (const now of [undefined, "2026-01-01", new Date("not a date")])
      expect(eventQueryDateRange(selection, now).after).toBeNull();
  });

  it("is null when the selection is missing, empty or impossible", () => {
    const now = new Date("2026-11-20T12:00:00-08:00");
    expect(eventQueryDateRange(null, now)).toBeNull();
    expect(
      eventQueryDateRange({ mode: "multiple", dates: [] }, now),
    ).toBeNull();
    expect(
      eventQueryDateRange({ mode: "multiple", dates: ["2027-02-30"] }, now),
    ).toBeNull();
    expect(
      eventQueryDateRange({ mode: "multiple", dates: ["9999-12-31"] }, now),
    ).toBeNull();
  });
});

/**
 * What GET /api/events returns for a list of events, with the backend's time rules
 * (filter_clauses in backend/store/sqlite/event_filters.py and _event_query in
 * backend/api/events.py):
 * `ends_at >= (after or now - grace)` and, when sent, `starts_at < before`.
 * @param {object[]} events - every indexed event
 * @param {{after?: string|null, before?: string|null}} range - the time limits sent
 * @param {Date} now - the server's clock
 * @param {number} graceSeconds - how long ended events stay listed
 * @returns {object[]} - the events the server lists
 */
function serverListing(events, range, now, graceSeconds) {
  const endsAfter = range.after
    ? Date.parse(range.after)
    : now.getTime() - graceSeconds * 1000;
  return events.filter((event) => {
    const start = Date.parse(event.startsAt);
    const end = Date.parse(event.endsAt ?? event.startsAt);
    if (end < endsAfter) return false;
    return !range.before || start < Date.parse(range.before);
  });
}

describe("date filter: narrowing on the server shows the same events", () => {
  const pacific = (dayAndTime) => `2026-${dayAndTime}:00-08:00`;
  const daylight = (dayAndTime) => `2026-${dayAndTime}:00-07:00`;
  const events = [
    // Ends exactly at the midnight that starts Nov 21; and starts exactly at it.
    {
      uri: "a",
      startsAt: pacific("11-20T22:00"),
      endsAt: pacific("11-21T00:00"),
    },
    {
      uri: "b",
      startsAt: pacific("11-21T00:00"),
      endsAt: pacific("11-21T01:00"),
    },
    // Zero-length at midnight; no end at all; inside a day; spanning several days.
    {
      uri: "c",
      startsAt: pacific("11-21T00:00"),
      endsAt: pacific("11-21T00:00"),
    },
    { uri: "d", startsAt: pacific("11-22T10:00") },
    {
      uri: "e",
      startsAt: pacific("11-22T10:00"),
      endsAt: pacific("11-22T11:00"),
    },
    {
      uri: "f",
      startsAt: pacific("11-19T10:00"),
      endsAt: pacific("11-25T10:00"),
    },
    // Ends at / starts at the midnight after Nov 23; and the last minute before it.
    {
      uri: "g",
      startsAt: pacific("11-23T23:00"),
      endsAt: pacific("11-24T00:00"),
    },
    {
      uri: "h",
      startsAt: pacific("11-24T00:00"),
      endsAt: pacific("11-24T02:00"),
    },
    {
      uri: "i",
      startsAt: pacific("11-23T23:59"),
      endsAt: pacific("11-24T03:00"),
    },
    // Daylight saving: the night clocks fall back (Nov 1) and a summer event.
    {
      uri: "j",
      startsAt: daylight("11-01T00:30"),
      endsAt: pacific("11-01T01:30"),
    },
    {
      uri: "k",
      startsAt: pacific("11-01T23:30"),
      endsAt: pacific("11-02T00:30"),
    },
    {
      uri: "l",
      startsAt: daylight("07-01T09:00"),
      endsAt: daylight("07-01T10:00"),
    },
    // Already over before the clock below, and far away.
    {
      uri: "m",
      startsAt: pacific("10-01T09:00"),
      endsAt: pacific("10-01T10:00"),
    },
    {
      uri: "n",
      startsAt: pacific("12-31T09:00"),
      endsAt: pacific("12-31T10:00"),
    },
  ];
  const selections = [
    { mode: "multiple", dates: ["2026-11-21"] },
    { mode: "multiple", dates: ["2026-11-21", "2026-11-23"] },
    { mode: "multiple", dates: ["2026-11-01", "2026-11-02", "2026-12-31"] },
    { mode: "range", start: "2026-11-21", end: "2026-11-23" },
    { mode: "range", start: "2026-11-23", end: "2026-11-21" },
    { mode: "range", start: "2026-10-31", end: "2026-11-02" },
    { mode: "multiple", dates: ["2026-07-01"] },
  ];
  const clocks = [
    new Date("2026-06-01T12:00:00-07:00"),
    new Date("2026-10-30T12:00:00-07:00"),
    new Date("2026-11-20T23:59:59-08:00"),
    new Date("2026-11-21T00:00:00-08:00"),
    new Date("2026-11-22T10:30:00-08:00"),
  ];

  it("lists exactly the events the client-only filter listed", () => {
    for (const graceSeconds of [0, 3600, 86_400])
      for (const now of clocks)
        for (const selection of selections) {
          const withoutRange = filterEventsByDate(
            serverListing(events, {}, now, graceSeconds),
            selection,
          );
          const range = eventQueryDateRange(selection, now) ?? {};
          const withRange = filterEventsByDate(
            serverListing(events, range, now, graceSeconds),
            selection,
          );
          expect(withRange.map((event) => event.uri)).toEqual(
            withoutRange.map((event) => event.uri),
          );
        }
  });

  it("asks the server for fewer events", () => {
    const now = clocks[1];
    const selection = selections[0];
    const range = eventQueryDateRange(selection, now);
    expect(serverListing(events, range, now, 0).length).toBeLessThan(
      serverListing(events, {}, now, 0).length,
    );
  });
});
