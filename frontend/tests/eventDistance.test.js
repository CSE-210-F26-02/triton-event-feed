import { describe, expect, it } from "vitest";
import {
  coordsOf,
  haversineKm,
  sortByDistance,
} from "../src/events/eventDistance.js";

describe("distance", () => {
  it("haversine is ~0 for same point and right order of magnitude", () => {
    const geisel = { lat: 32.8811, lng: -117.2376 };
    expect(haversineKm(geisel, geisel)).toBe(0);
    // UCSD -> downtown San Diego is ~ 18 km
    const distanceKm = haversineKm(geisel, { lat: 32.7157, lng: -117.1611 });
    expect(distanceKm).toBeGreaterThan(17);
    expect(distanceKm).toBeLessThan(21);
  });

  it("coordsOf parses strings and rejects junk", () => {
    expect(coordsOf({ location: { lat: "32.1", lng: "-117" } })).toEqual({
      lat: 32.1,
      lng: -117,
    });
    expect(coordsOf({ location: { lat: "x", lng: "1" } })).toBeNull();
    expect(coordsOf({ location: { lat: "95", lng: "1" } })).toBeNull();
    expect(coordsOf({ location: { name: "n" } })).toBeNull();
  });

  it("sorts nearest first; no-coords last, stable, annotated", () => {
    const myLocation = { lat: 32.88, lng: -117.23 };
    const far = { uri: "far", location: { lat: "32.70", lng: "-117.16" } };
    const near = { uri: "near", location: { lat: "32.881", lng: "-117.231" } };
    const none1 = { uri: "none1", location: { name: "x" } };
    const none2 = { uri: "none2", location: { name: "y" } };
    const sortedEvents = sortByDistance([none1, far, none2, near], myLocation);
    expect(sortedEvents.map((event) => event.uri)).toEqual([
      "near",
      "far",
      "none1",
      "none2",
    ]);
    expect(sortedEvents[0].distanceKm).toBeLessThan(1);
    expect(sortedEvents[2].distanceKm).toBeNull();
  });
});

describe("coordsOf edge cases", () => {
  it("treats missing or empty fields as no position, but accepts zero", () => {
    expect(coordsOf(null)).toBeNull();
    expect(coordsOf({})).toBeNull();
    expect(coordsOf({ location: { lat: "", lng: "1" } })).toBeNull();
    expect(coordsOf({ location: { lat: "1", lng: null } })).toBeNull();
    expect(coordsOf({ location: { lat: "0", lng: "0" } })).toEqual({
      lat: 0,
      lng: 0,
    });
    expect(coordsOf({ location: { lat: "1", lng: "181" } })).toBeNull();
  });
});

describe("haversineKm", () => {
  it("measures a quarter of the Earth's circumference from the equator to a pole", () => {
    const quarterCircumferenceKm = (Math.PI * 6371) / 2;
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 90, lng: 0 })).toBeCloseTo(
      quarterCircumferenceKm,
      6,
    );
  });
});
