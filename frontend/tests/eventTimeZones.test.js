import { describe, expect, it } from "vitest";
import {
  DEFAULT_EVENT_TIME_ZONE,
  EVENT_DISPLAY_TIME_ZONE,
  EVENT_TIME_ZONE_CHOICES,
  isEventTimeZone,
  isoToLocalInput,
  localInputToIso,
} from "../src/events/eventTimeZones.js";

describe("eventTimeZones choices", () => {
  it("offers Pacific, Central and Eastern time, defaulting to Pacific", () => {
    expect(EVENT_TIME_ZONE_CHOICES.map(({ timeZone }) => timeZone)).toEqual([
      "America/Los_Angeles",
      "America/Chicago",
      "America/New_York",
    ]);
    expect(DEFAULT_EVENT_TIME_ZONE).toBe("America/Los_Angeles");
  });

  it("cannot be changed at run time", () => {
    expect(Object.isFrozen(EVENT_TIME_ZONE_CHOICES)).toBe(true);
    expect(Object.isFrozen(EVENT_TIME_ZONE_CHOICES[0])).toBe(true);
  });

  it("accepts only the offered zones", () => {
    expect(isEventTimeZone("America/Chicago")).toBe(true);
    for (const notOffered of ["Europe/London", "", null, undefined, 42, {}])
      expect(isEventTimeZone(notOffered)).toBe(false);
  });
});

describe("localInputToIso", () => {
  it("reads the same clock time differently by zone and season", () => {
    expect(localInputToIso("2027-01-15T18:00", "America/New_York")).toBe(
      "2027-01-15T23:00:00.000Z",
    );
    expect(localInputToIso("2027-07-15T18:00", "America/New_York")).toBe(
      "2027-07-15T22:00:00.000Z",
    );
    expect(localInputToIso("2027-07-15T18:00", "America/Chicago")).toBe(
      "2027-07-15T23:00:00.000Z",
    );
    expect(localInputToIso("2027-07-15T18:00")).toBe(
      "2027-07-16T01:00:00.000Z",
    );
  });

  it("accepts a value with seconds", () => {
    expect(localInputToIso("2027-01-15T18:00:30", "America/New_York")).toBe(
      "2027-01-15T23:00:30.000Z",
    );
  });

  it("gives nothing for a time skipped by the spring-forward change", () => {
    expect(localInputToIso("2027-03-14T02:30", "America/New_York")).toBe("");
    expect(localInputToIso("2027-03-14T02:30", "America/Los_Angeles")).toBe("");
  });

  it("picks the earlier instant of the repeated fall-back hour", () => {
    expect(localInputToIso("2027-11-07T01:30", "America/New_York")).toBe(
      "2027-11-07T05:30:00.000Z",
    );
  });

  it("rejects malformed values, impossible dates and unoffered zones", () => {
    for (const badValue of [
      "",
      null,
      undefined,
      42,
      "tomorrow",
      "2027-01-15",
      "2027-01-15 18:00",
      "2027-01-15T18:00Z",
      "2027-02-30T10:00",
      "2027-13-01T10:00",
    ])
      expect(localInputToIso(badValue), String(badValue)).toBe("");
    expect(localInputToIso("2027-01-15T18:00", "Europe/London")).toBe("");
    expect(localInputToIso("2027-01-15T18:00", "Not/AZone")).toBe("");
  });
});

describe("isoToLocalInput", () => {
  it("shows an instant as minutes-precision wall-clock time in a zone", () => {
    const instant = "2027-01-15T23:00:30.000Z";
    expect(isoToLocalInput(instant, "America/New_York")).toBe(
      "2027-01-15T18:00",
    );
    expect(isoToLocalInput(instant)).toBe("2027-01-15T15:00");
    expect(isoToLocalInput(new Date(instant), "America/Chicago")).toBe(
      "2027-01-15T17:00",
    );
  });

  it("gives an empty value for missing or unreadable input", () => {
    for (const badInput of ["", null, undefined, "not a date"])
      expect(isoToLocalInput(badInput)).toBe("");
    expect(isoToLocalInput("2027-01-15T23:00:00Z", "Europe/London")).toBe("");
  });

  it("round-trips with localInputToIso in every offered zone", () => {
    const instant = "2026-11-12T02:30:00.000Z";
    for (const { timeZone } of EVENT_TIME_ZONE_CHOICES)
      expect(
        localInputToIso(isoToLocalInput(instant, timeZone), timeZone),
      ).toBe(instant);
  });
});

describe("EVENT_DISPLAY_TIME_ZONE", () => {
  it("shows and groups events in U.S. Pacific Time", () => {
    expect(EVENT_DISPLAY_TIME_ZONE).toBe("America/Los_Angeles");
  });
});
