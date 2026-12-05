import { describe, expect, it } from "vitest";
import {
  TIME_MESSAGES,
  editBaseFor,
  hasBlockingTimeError,
  validateForm,
  visibleLiveErrors,
} from "../src/views/compose/composeValidation.js";
import { HASHTAG_MESSAGES } from "../src/records/listenerRecord.js";
import { sampleEvent } from "./helpers.js";

/** A fixed "now": December 1, 2026, 12:00 PM Pacific. */
const FIXED_NOW = Date.parse("2026-12-01T20:00:00Z");

/** A valid form, tomorrow 6–8 PM Pacific. */
const VALID_VALUES = Object.freeze({
  name: "Study jam",
  description: "",
  timeZone: "America/Los_Angeles",
  startsAt: "2026-12-02T18:00",
  endsAt: "2026-12-02T20:00",
  locationName: "Geisel",
  address: "",
  lat: "32.8812",
  lng: "-117.2375",
  group: "",
  tags: "",
  hashtag: "",
});

describe("validateForm", () => {
  it("accepts a valid form", () => {
    const { errors, record } = validateForm(VALID_VALUES, {}, FIXED_NOW);
    expect(errors).toEqual({});
    expect(record.startsAt).toBe("2026-12-03T02:00:00.000Z");
  });

  it("asks for a place name and reports a coordinate problem on latitude", () => {
    const { errors } = validateForm(
      { ...VALID_VALUES, locationName: "  ", lat: "", lng: "" },
      {},
      FIXED_NOW,
    );
    expect(errors.locationName).toBe("Location name is required.");
    expect(errors.lat).toBeTruthy();
    expect(errors).not.toHaveProperty("coords");
  });

  it('reports a hashtag of only "#" on the hashtag field, so no dead listener is saved', () => {
    const { errors } = validateForm(
      { ...VALID_VALUES, hashtag: "#" },
      {},
      FIXED_NOW,
    );
    expect(errors).toEqual({ hashtag: HASHTAG_MESSAGES.onlyHashMarks });
  });

  it("reports only the time zone when the zone is not offered", () => {
    const { errors } = validateForm(
      { ...VALID_VALUES, timeZone: "Europe/London" },
      {},
      FIXED_NOW,
    );
    expect(errors.timeZone).toBe(TIME_MESSAGES.invalidTimeZone);
  });

  it("uses the default zone and no base when they are left out", () => {
    const { timeZone: _unusedTimeZone, ...valuesWithoutZone } = VALID_VALUES;
    expect(
      validateForm(valuesWithoutZone, undefined, FIXED_NOW).errors,
    ).toEqual({});
  });
});

describe("editBaseFor", () => {
  it("is empty for a new event", () => {
    expect(editBaseFor(null)).toEqual({});
    expect(editBaseFor(undefined)).toEqual({});
  });

  it("keeps the edited event's creation time (or index time) and times, not its group", () => {
    // The group comes from the form's group choice, which starts on the event's group.
    const event = sampleEvent();
    expect(editBaseFor(event)).toEqual({
      createdAt: event.createdAt ?? event.indexedAt,
      startsAt: event.startsAt,
      endsAt: event.endsAt,
    });
    const { createdAt: _unusedCreatedAt, ...eventWithoutCreatedAt } = event;
    expect(
      editBaseFor({
        ...eventWithoutCreatedAt,
        indexedAt: "2026-01-01T00:00:00Z",
      }).createdAt,
    ).toBe("2026-01-01T00:00:00Z");
  });
});

describe("hasBlockingTimeError", () => {
  it("blocks a filled-in start with a problem", () => {
    expect(hasBlockingTimeError({ startsAt: "x" }, { startsAt: "bad" })).toBe(
      true,
    );
  });

  it("blocks an end problem only once both times are filled in", () => {
    expect(hasBlockingTimeError({ endsAt: "x" }, { endsAt: "bad" })).toBe(
      false,
    );
    expect(
      hasBlockingTimeError({ startsAt: "x", endsAt: "y" }, { endsAt: "bad" }),
    ).toBe(true);
  });

  it("does not block empty times or other fields' problems", () => {
    expect(hasBlockingTimeError({}, { startsAt: "required" })).toBe(false);
    expect(hasBlockingTimeError({ startsAt: "x" }, { name: "bad" })).toBe(
      false,
    );
  });
});

describe("visibleLiveErrors", () => {
  const errors = { name: "n", startsAt: "s", endsAt: "e" };

  it("shows only the errors of fields the user left", () => {
    expect(visibleLiveErrors({}, errors, new Set(["name"]))).toEqual({
      name: "n",
    });
  });

  it("shows time errors as soon as the times are entered", () => {
    expect(visibleLiveErrors({ startsAt: "x" }, errors, new Set())).toEqual({
      startsAt: "s",
    });
    expect(
      visibleLiveErrors({ startsAt: "x", endsAt: "y" }, errors, new Set()),
    ).toEqual({ startsAt: "s", endsAt: "e" });
  });
});
