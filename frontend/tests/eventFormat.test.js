import { describe, expect, it } from "vitest";
import {
  formatDateTime,
  formatDistance,
  formatEventWhen,
  formatTimeWindow,
} from "../src/events/eventFormat.js";

const UTC_OPTIONS = { locale: "en-US", timeZone: "UTC" };

describe("eventFormat.formatEventWhen", () => {
  it("shows the date once for same-day events, with the time zone", () => {
    expect(
      formatEventWhen(
        "2026-11-11T19:00:00Z",
        "2026-11-11T21:00:00Z",
        UTC_OPTIONS,
      ),
    ).toBe("Wednesday, November 11, 2026 · 7:00 PM – 9:00 PM UTC");
  });

  it("shows both dates for multi-day events", () => {
    expect(
      formatEventWhen(
        "2026-11-11T19:00:00Z",
        "2026-11-12T02:00:00Z",
        UTC_OPTIONS,
      ),
    ).toBe(
      "Wednesday, November 11, 2026, 7:00 PM – Thursday, November 12, 2026, 2:00 AM UTC",
    );
  });

  it("uses the viewer's time zone", () => {
    expect(
      formatEventWhen("2026-11-11T19:00:00Z", "2026-11-11T21:00:00Z", {
        locale: "en-US",
        timeZone: "America/Los_Angeles",
      }),
    ).toBe("Wednesday, November 11, 2026 · 11:00 AM – 1:00 PM PST");
  });
});

describe("eventFormat: Pacific Time by default", () => {
  it("shows times in Pacific Time unless another zone is given", () => {
    const start = "2026-12-02T23:00:00.000Z";
    const end = "2026-12-03T01:00:00.000Z";
    expect(formatTimeWindow(start, end, { locale: "en-US" })).toBe(
      "3:00 PM – 5:00 PM",
    );
    expect(formatEventWhen(start, end, { locale: "en-US" })).toBe(
      "Wednesday, December 2, 2026 · 3:00 PM – 5:00 PM PST",
    );
    expect(formatDateTime(start, { locale: "en-US" })).toBe("Dec 2, 3:00 PM");
  });

  it("treats a window as one day by the Pacific calendar", () => {
    // 11 PM – 11:30 PM Pacific crosses midnight in UTC but not in San Diego.
    expect(
      formatTimeWindow("2026-12-03T07:00:00.000Z", "2026-12-03T07:30:00.000Z", {
        locale: "en-US",
      }),
    ).toBe("11:00 PM – 11:30 PM");
  });
});

describe("eventFormat.formatDistance", () => {
  it("shows metres below one kilometre and tenths of a kilometre above", () => {
    expect(formatDistance(0.25)).toBe("250 m away");
    expect(formatDistance(0)).toBe("0 m away");
    expect(formatDistance(1)).toBe("1.0 km away");
    expect(formatDistance(3.44)).toBe("3.4 km away");
  });

  it("shows nothing for an unknown distance", () => {
    expect(formatDistance(null)).toBeNull();
    expect(formatDistance(undefined)).toBeNull();
  });
});
