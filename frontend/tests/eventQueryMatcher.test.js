import { describe, expect, it } from "vitest";
import contract from "../../fixtures/event-query/contract.json";
import { EVENT_NSID } from "../src/lexicon/eventSchema.js";
import { validateEvent } from "../src/lexicon/validateEvent.js";
import { buildAtUri } from "../src/records/recordIdentifiers.js";
import {
  eventCoordinates,
  eventMatchesEventListQuery,
  eventSearchText,
  isEventInsideBoundingBox,
  parseDecimalText,
  parseEventListQuery,
  parseOptionalBoundingBox,
  parseOptionalTimestamp,
  requestedTags,
} from "../src/stubs/eventQueryMatcher.js";
import { lexiconEventView } from "./helpers.js";

/** The backend's default ?after= cutoff in the contract: now (no grace period). */
const CONTRACT_NOW_MILLISECONDS = Date.parse(contract.now);

/** The HTTP status the backend refuses a malformed query with. */
const UNPROCESSABLE_CONTENT = 422;

/**
 * The contract's events as the AppView would serve them, each with its id.
 * @returns {{id: string, event: object}[]} - the EventViews
 */
const contractEvents = () =>
  contract.events.map(({ id, record }) => ({
    id,
    event: lexiconEventView(record, {
      uri: buildAtUri(contract.authorDid, EVENT_NSID, id),
      authorDid: contract.authorDid,
    }),
  }));

/**
 * Parse a query string with the contract's clock.
 * @param {string} queryString - e.g. "tag=food"
 * @returns {{query: object|null, problem: string|null}} - parseEventListQuery's answer
 */
const parseContractQuery = (queryString) =>
  parseEventListQuery(
    new URLSearchParams(queryString),
    CONTRACT_NOW_MILLISECONDS,
  );

/** An event with every field the filters read, for the unit tests below. */
const SAMPLE_EVENT = Object.freeze({
  name: "Taco Night",
  description: "Free tacos",
  startsAt: "2026-06-01T14:00:00.000Z",
  endsAt: "2026-06-01T16:00:00.000Z",
  location: {
    name: "Price Center",
    address: "9500 Gilman Dr",
    lat: "32.8797",
    lng: "-117.2362",
  },
  tags: ["Food"],
  group: { uri: "at://did:plc:owner/app.communitymap.group/eats", cid: "x" },
});

describe("fixtures/event-query/contract.json (the backend's GET /api/events rules)", () => {
  it("holds only events that are valid lexicon records, so the backend can index them", () => {
    for (const { id, record } of contract.events)
      expect(validateEvent(record), id).toEqual({ ok: true });
  });

  it("names only events it defines, and never the same case twice", () => {
    const knownIds = new Set(contract.events.map(({ id }) => id));
    for (const { expectedIds = [] } of contract.cases)
      for (const id of expectedIds) expect(knownIds).toContain(id);
    const queries = contract.cases.map(({ query }) => query);
    expect(new Set(queries).size).toBe(queries.length);
  });

  for (const testCase of contract.cases) {
    it(`${testCase.description} (?${testCase.query})`, () => {
      const { query, problem } = parseContractQuery(testCase.query);
      if (testCase.expectedStatus === UNPROCESSABLE_CONTENT) {
        expect(query).toBeNull();
        expect(problem).toEqual(expect.any(String));
        return;
      }
      expect(problem).toBeNull();
      const matchingIds = contractEvents()
        .filter(({ event }) => eventMatchesEventListQuery(event, query))
        .map(({ id }) => id);
      expect(matchingIds.sort()).toEqual([...testCase.expectedIds].sort());
    });
  }
});

describe("stubs/eventQueryMatcher parsing", () => {
  it("merges ?tag= and comma-separated ?tags=, normalized, empty ones dropped", () => {
    const searchParameters = new URLSearchParams(
      "tag=%23Food&tag=%20&tags=Music,,%20%23art%20&tags=",
    );
    expect(requestedTags(searchParameters)).toEqual(["food", "music", "art"]);
    expect(requestedTags(new URLSearchParams())).toEqual([]);
  });

  it("parses optional timestamps, refusing ones that are not dates", () => {
    expect(parseOptionalTimestamp(null)).toEqual({
      milliseconds: null,
      valid: true,
    });
    expect(parseOptionalTimestamp("2026-06-01T00:00:00Z")).toEqual({
      milliseconds: Date.parse("2026-06-01T00:00:00Z"),
      valid: true,
    });
    for (const unusable of ["", "soon", "2026-13-45T99:00:00Z"])
      expect(parseOptionalTimestamp(unusable).valid, unusable).toBe(false);
  });

  it("parses decimal text like Python's float(), refusing blanks and non-text", () => {
    expect(parseDecimalText(" -117.25 ")).toBe(-117.25);
    expect(parseDecimalText("1e2")).toBe(100);
    for (const unusable of ["", "   ", "12abc", undefined, null, 5])
      expect(parseDecimalText(unusable), String(unusable)).toBeNaN();
  });

  it("parses an optional bounding box, refusing malformed or out-of-range ones", () => {
    expect(parseOptionalBoundingBox(null)).toEqual({
      boundingBox: null,
      valid: true,
    });
    expect(parseOptionalBoundingBox("-180,-90,180,90")).toEqual({
      boundingBox: { west: -180, south: -90, east: 180, north: 90 },
      valid: true,
    });
    const refused = [
      "",
      "1,2,3,4,5",
      "1,,3,4",
      "Infinity,0,1,1",
      "0,-91,1,0",
      "0,0,1,91",
      "0,0,181,1",
    ];
    for (const boundingBoxText of refused)
      expect(
        parseOptionalBoundingBox(boundingBoxText),
        boundingBoxText,
      ).toEqual({ boundingBox: null, valid: false });
  });

  it("applies the default cutoff only when ?after= is absent, and none when it is null", () => {
    const withAfter = parseEventListQuery(
      new URLSearchParams("after=2026-01-01T00:00:00Z"),
      CONTRACT_NOW_MILLISECONDS,
    );
    expect(withAfter.query.endsAfterMilliseconds).toBe(
      Date.parse("2026-01-01T00:00:00Z"),
    );
    const withDefault = parseEventListQuery(new URLSearchParams(), 42);
    expect(withDefault.query.endsAfterMilliseconds).toBe(42);
    const withoutCutoff = parseEventListQuery(new URLSearchParams(), null);
    expect(withoutCutoff.query).toEqual({
      tags: [],
      group: null,
      searchText: null,
      startsBeforeMilliseconds: null,
      endsAfterMilliseconds: null,
      boundingBox: null,
    });
  });

  it("keeps ?q= as sent apart from its case, like the backend (no trimming)", () => {
    const { query } = parseEventListQuery(
      new URLSearchParams("q=%20Taco"),
      null,
    );
    expect(query.searchText).toBe(" taco");
  });
});

describe("stubs/eventQueryMatcher matching", () => {
  it("searches the name, description, place name and address, one per line", () => {
    expect(eventSearchText(SAMPLE_EVENT)).toBe(
      "taco night\nfree tacos\nprice center\n9500 gilman dr",
    );
    expect(eventSearchText({ name: "Only A Name", location: null })).toBe(
      "only a name",
    );
  });

  it("reads coordinates only when both are numbers", () => {
    expect(eventCoordinates(SAMPLE_EVENT)).toEqual({
      latitude: 32.8797,
      longitude: -117.2362,
    });
    expect(eventCoordinates({ location: { lat: "32.8" } })).toBeNull();
    expect(eventCoordinates({ location: { lat: "x", lng: "1" } })).toBeNull();
    expect(eventCoordinates({})).toBeNull();
  });

  it("never places an event without coordinates inside a map area", () => {
    const wholeWorld = { west: -180, south: -90, east: 180, north: 90 };
    expect(isEventInsideBoundingBox(SAMPLE_EVENT, wholeWorld)).toBe(true);
    expect(isEventInsideBoundingBox({ location: {} }, wholeWorld)).toBe(false);
  });

  it("tolerates events without tags, group, text or times", () => {
    const bareEvent = { uri: "at://x" };
    const matches = (queryString, defaultCutoff = null) =>
      eventMatchesEventListQuery(
        bareEvent,
        parseEventListQuery(new URLSearchParams(queryString), defaultCutoff)
          .query,
      );
    expect(matches("")).toBe(true);
    expect(matches("tag=food")).toBe(false);
    expect(matches("group=at://did:plc:x/app.communitymap.group/y")).toBe(
      false,
    );
    expect(matches("q=yoga")).toBe(false);
    expect(matches("before=2026-01-01T00:00:00Z")).toBe(false);
    expect(matches("", CONTRACT_NOW_MILLISECONDS)).toBe(false);
    expect(matches("bbox=-180,-90,180,90")).toBe(false);
  });

  it("ignores tags that are not a list", () => {
    const query = parseEventListQuery(
      new URLSearchParams("tag=food"),
      null,
    ).query;
    expect(eventMatchesEventListQuery({ tags: "food" }, query)).toBe(false);
    expect(eventMatchesEventListQuery(SAMPLE_EVENT, query)).toBe(true);
  });
});
