import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockFetch } from "../src/stubs/mockApi.js";
import {
  MOCK_PLACE_QUERY_TOO_SHORT_DETAIL,
  mockPlaces,
  searchMockPlaces,
} from "../src/stubs/mockPlaces.js";
import { memoryStorage } from "./helpers.js";

/**
 * A sample event at a location, shaped like MOCK_EVENT_DEFINITIONS' entries.
 * @param {object} location - the event's location
 * @returns {{recordFields: {location: object}}} - the sample event
 */
const sampleEventAt = (location) => ({ recordFields: { location } });

/** Sample events: two at one place, some with no map position, one with nothing. */
const SAMPLE_EVENT_DEFINITIONS = [
  sampleEventAt({
    name: "Price Center Plaza",
    address: "9500 Gilman Dr",
    lat: "32.8797",
    lng: "-117.2362",
  }),
  sampleEventAt({ name: "Price Center Plaza", lat: "1", lng: "1" }),
  sampleEventAt({ name: "RIMAC Field", lat: "32.8854", lng: "-117.2400" }),
  sampleEventAt({ name: "Somewhere near Scripps Pier" }),
  sampleEventAt({ name: "Bad position", lat: "north", lng: "-117" }),
  { recordFields: {} },
  {},
];

/** The places of SAMPLE_EVENT_DEFINITIONS that can be suggested. */
const SAMPLE_PLACES = [
  {
    name: "Price Center Plaza",
    address: "9500 Gilman Dr",
    lat: 32.8797,
    lng: -117.2362,
    kind: null,
  },
  {
    name: "RIMAC Field",
    address: null,
    lat: 32.8854,
    lng: -117.24,
    kind: null,
  },
];

describe("stubs/mockPlaces (the ?mock place search)", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    return () => vi.unstubAllGlobals();
  });

  it("offers each sample event's place once, when it has a map position", () => {
    expect(mockPlaces(SAMPLE_EVENT_DEFINITIONS)).toEqual(SAMPLE_PLACES);
    expect(mockPlaces().length).toBeGreaterThan(0);
  });

  it("matches places whose name contains the query, ignoring case", () => {
    const search = (query) =>
      searchMockPlaces(new URLSearchParams({ q: query }), SAMPLE_PLACES);
    expect(search("  price ")).toEqual({
      places: [SAMPLE_PLACES[0]],
      problem: null,
    });
    expect(search("library")).toEqual({ places: [], problem: null });
  });

  it("refuses a query too short to search, as the backend does", () => {
    for (const query of [null, "", " p "]) {
      const parameters = new URLSearchParams(
        query === null ? {} : { q: query },
      );
      expect(searchMockPlaces(parameters, SAMPLE_PLACES)).toEqual({
        places: null,
        problem: MOCK_PLACE_QUERY_TOO_SHORT_DETAIL,
      });
    }
  });

  it("answers GET /api/places with the matches, or 422 for a short query", async () => {
    const mockFetch = createMockFetch();
    const found = await mockFetch("/api/places?q=rimac");
    expect(found.status).toBe(200);
    expect((await found.json()).map((place) => place.name)).toEqual([
      "RIMAC Field",
    ]);
    const refused = await mockFetch("/api/places?q=r");
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({
      detail: MOCK_PLACE_QUERY_TOO_SHORT_DETAIL,
    });
  });
});
