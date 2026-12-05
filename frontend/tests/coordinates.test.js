import { describe, expect, it } from "vitest";
import {
  LATITUDE_RANGE,
  LONGITUDE_RANGE,
  isLatitude,
  isLongitude,
  isWithinRange,
} from "../src/coordinates.js";

describe("coordinate ranges", () => {
  it("match the backend's (backend/models.py)", () => {
    expect(LATITUDE_RANGE).toEqual({ min: -90, max: 90 });
    expect(LONGITUDE_RANGE).toEqual({ min: -180, max: 180 });
  });

  it.each([-90, 0, 32.88, 90])("accepts the latitude %d", (latitude) => {
    expect(isLatitude(latitude)).toBe(true);
  });

  it.each([-90.01, 90.01, NaN, Infinity, "32", null, undefined])(
    "refuses the latitude %j",
    (latitude) => {
      expect(isLatitude(latitude)).toBe(false);
    },
  );

  it.each([-180, -117.23, 180])("accepts the longitude %d", (longitude) => {
    expect(isLongitude(longitude)).toBe(true);
  });

  it.each([-180.5, 181, NaN, "-117"])(
    "refuses the longitude %j",
    (longitude) => {
      expect(isLongitude(longitude)).toBe(false);
    },
  );

  it("includes both ends of a range", () => {
    expect(isWithinRange(1, { min: 1, max: 2 })).toBe(true);
    expect(isWithinRange(2, { min: 1, max: 2 })).toBe(true);
  });
});
