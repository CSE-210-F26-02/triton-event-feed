import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MOCK_ADDRESS_QUERY_TOO_SHORT_DETAIL,
  mockAddresses,
  searchMockAddresses,
} from "../src/stubs/mockAddresses.js";
import { createMockFetch } from "../src/stubs/mockApi.js";
import { memoryStorage } from "./helpers.js";

/**
 * A sample event at a location, shaped like MOCK_EVENT_DEFINITIONS' entries.
 * @param {object} location - the event's location
 * @returns {{recordFields: {location: object}}} - the sample event
 */
const sampleEventAt = (location) => ({ recordFields: { location } });

/** Sample events: two at one address, some without an address or a position. */
const SAMPLE_EVENT_DEFINITIONS = [
  sampleEventAt({
    name: "Price Center Plaza",
    address: "9500 Gilman Dr",
    lat: "32.8797",
    lng: "-117.2362",
  }),
  sampleEventAt({
    name: "Elsewhere",
    address: "9500 Gilman Dr",
    lat: "1",
    lng: "1",
  }),
  sampleEventAt({ name: "RIMAC Field", lat: "32.8854", lng: "-117.2400" }),
  sampleEventAt({
    name: "Bad position",
    address: "1 Main St",
    lat: "north",
    lng: "-117",
  }),
  { recordFields: {} },
  {},
];

/** The addresses of SAMPLE_EVENT_DEFINITIONS that can be suggested. */
const SAMPLE_ADDRESSES = [
  { address: "9500 Gilman Dr", lat: 32.8797, lng: -117.2362 },
];

describe("stubs/mockAddresses (the ?mock address search)", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    return () => vi.unstubAllGlobals();
  });

  it("offers each sample event's address once, when it has a map position", () => {
    expect(mockAddresses(SAMPLE_EVENT_DEFINITIONS)).toEqual(SAMPLE_ADDRESSES);
    expect(mockAddresses().length).toBeGreaterThan(0);
  });

  it("matches addresses containing the query, ignoring case", () => {
    const search = (query) =>
      searchMockAddresses(new URLSearchParams({ q: query }), SAMPLE_ADDRESSES);
    expect(search("  GILMAN ")).toEqual({
      addresses: SAMPLE_ADDRESSES,
      problem: null,
    });
    expect(search("library")).toEqual({ addresses: [], problem: null });
  });

  it("refuses a query too short to search, as the backend does", () => {
    for (const query of [null, "", " ab "]) {
      const parameters = new URLSearchParams(
        query === null ? {} : { q: query },
      );
      expect(searchMockAddresses(parameters, SAMPLE_ADDRESSES)).toEqual({
        addresses: null,
        problem: MOCK_ADDRESS_QUERY_TOO_SHORT_DETAIL,
      });
    }
  });

  it("answers GET /api/addresses with the matches, or 422 for a short query", async () => {
    const mockFetch = createMockFetch();
    const found = await mockFetch("/api/addresses?q=gilman");
    expect(found.status).toBe(200);
    const addresses = await found.json();
    expect(addresses.length).toBeGreaterThan(0);
    for (const suggestion of addresses)
      expect(suggestion.address.toLowerCase()).toContain("gilman");
    const refused = await mockFetch("/api/addresses?q=gi");
    expect(refused.status).toBe(422);
    expect(await refused.json()).toEqual({
      detail: MOCK_ADDRESS_QUERY_TOO_SHORT_DETAIL,
    });
  });
});
