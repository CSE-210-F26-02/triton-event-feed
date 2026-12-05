import { describe, expect, it } from "vitest";
import {
  EVENT_STATUS,
  displayStatus,
  isEnded,
  isUpdated,
  statusBadges,
  statusLabel,
} from "../src/events/eventStatus.js";

describe("isUpdated", () => {
  it("is true only when updatedAt > indexedAt", () => {
    expect(
      isUpdated({
        indexedAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-02T00:00:00Z",
      }),
    ).toBe(true);
    expect(
      isUpdated({
        indexedAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      }),
    ).toBe(false);
    expect(isUpdated({})).toBe(false);
  });
});

describe("isEnded", () => {
  const now = new Date("2026-11-11T20:00:00Z");
  it("is true after endsAt or when the backend marks it ended", () => {
    expect(isEnded({ endsAt: "2026-11-11T19:59:59Z" }, now)).toBe(true);
    expect(isEnded({ endsAt: "2026-11-11T20:00:01Z" }, now)).toBe(false);
    expect(
      isEnded({ status: "ended", endsAt: "2030-01-01T00:00:00Z" }, now),
    ).toBe(true);
    expect(isEnded({ endsAt: "not a date" }, now)).toBe(false);
  });
});

describe("eventStatus.statusLabel", () => {
  it("labels live, ending soon and ended events", () => {
    expect(statusLabel(EVENT_STATUS.LIVE)).toBe("Happening now");
    expect(statusLabel(EVENT_STATUS.ENDING_SOON)).toBe("Ending soon");
    expect(statusLabel(EVENT_STATUS.ENDED)).toBe("Ended");
  });

  it("has no label for upcoming, unknown or inherited keys", () => {
    expect(statusLabel(EVENT_STATUS.UPCOMING)).toBeNull();
    expect(statusLabel("bogus")).toBeNull();
    expect(statusLabel(undefined)).toBeNull();
    expect(statusLabel("toString")).toBeNull();
    expect(statusLabel("__proto__")).toBeNull();
  });
});

describe("eventStatus.statusBadges", () => {
  it("gives ending-soon events both the happening-now and ending-soon badges", () => {
    expect(statusBadges("ending_soon")).toEqual([
      { label: "Happening now", modifier: "live" },
      { label: "Ending soon", modifier: "ending_soon" },
    ]);
  });

  it("gives live and ended events one badge each", () => {
    expect(statusBadges("live")).toEqual([
      { label: "Happening now", modifier: "live" },
    ]);
    expect(statusBadges("ended")).toEqual([
      { label: "Ended", modifier: "ended" },
    ]);
  });

  it("gives upcoming, unknown and inherited keys no badges", () => {
    for (const status of ["upcoming", "bogus", undefined, null, "constructor"])
      expect(statusBadges(status)).toEqual([]);
  });
});

describe("eventStatus.displayStatus", () => {
  it("is ended whenever the event is over, else the AppView status", () => {
    expect(displayStatus({ status: "live" }, true)).toBe("ended");
    expect(displayStatus({ status: "live" }, false)).toBe("live");
    expect(displayStatus({}, false)).toBeUndefined();
    expect(displayStatus(null, false)).toBeUndefined();
  });
});
