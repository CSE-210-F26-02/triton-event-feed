import { describe, expect, it } from "vitest";
import { toQueryString } from "../src/api.js";
import {
  DEFAULT_EVENT_PAGE_SIZE,
  DEFAULT_SORT_ORDER,
  EMPTY_FILTERS,
  SORT_ORDERS,
  buildEventQuery,
  dateRangeParameters,
  formatBoundingBox,
  normalizeSortOrder,
  toggleTag,
} from "../src/events/eventQuery.js";

describe("buildEventQuery", () => {
  it("drops empty values and never sends nearMe", () => {
    expect(buildEventQuery({ ...EMPTY_FILTERS, nearMe: true })).toEqual({
      limit: 20,
    });
  });

  it("includes tags (repeatable), group, trimmed search text (sent as q) and cursor", () => {
    const params = buildEventQuery(
      {
        tags: ["food", "music"],
        group: "ACM",
        searchText: "  tacos ",
        nearMe: false,
      },
      { cursor: "c1", limit: 5 },
    );
    expect(params).toEqual({
      limit: 5,
      tag: ["food", "music"],
      group: "ACM",
      q: "tacos",
      cursor: "c1",
    });
    expect(toQueryString(params)).toBe(
      "?limit=5&tag=food&tag=music&group=ACM&q=tacos&cursor=c1",
    );
  });

  it("toggleTag adds and removes", () => {
    expect(toggleTag(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleTag(["a", "b"], "a")).toEqual(["b"]);
  });
});

describe("buildEventQuery sort (#sorting)", () => {
  it("defaults to soonest, which is the server default and never sent", () => {
    expect(EMPTY_FILTERS.sort).toBe(DEFAULT_SORT_ORDER);
    expect(DEFAULT_SORT_ORDER).toBe(SORT_ORDERS.SOONEST);
    expect(buildEventQuery({ ...EMPTY_FILTERS })).not.toHaveProperty("sort");
  });

  it("sends a non-default sort order", () => {
    expect(
      buildEventQuery({ ...EMPTY_FILTERS, sort: SORT_ORDERS.NEWEST }).sort,
    ).toBe("newest");
  });

  it("never sends an unknown or malformed sort order", () => {
    for (const sort of ["bogus", "", null, undefined, 7, { evil: true }]) {
      expect(buildEventQuery({ ...EMPTY_FILTERS, sort })).not.toHaveProperty(
        "sort",
      );
    }
  });
});

describe("normalizeSortOrder", () => {
  it("keeps known orders and falls back to the default for anything else", () => {
    expect(normalizeSortOrder("soonest")).toBe("soonest");
    expect(normalizeSortOrder("newest")).toBe("newest");
    expect(normalizeSortOrder("NEWEST")).toBe(DEFAULT_SORT_ORDER);
    expect(normalizeSortOrder(undefined)).toBe(DEFAULT_SORT_ORDER);
    expect(normalizeSortOrder(["newest"])).toBe(DEFAULT_SORT_ORDER);
  });
});

describe("buildEventQuery bbox", () => {
  it("formats a bounding box as west,south,east,north", () => {
    expect(
      buildEventQuery(EMPTY_FILTERS, {
        bbox: { west: -117.3, south: 32.8, east: -117.2, north: 32.9 },
      }).bbox,
    ).toBe("-117.3,32.8,-117.2,32.9");
  });

  it("passes a preformatted bbox string through (trimmed)", () => {
    expect(buildEventQuery(EMPTY_FILTERS, { bbox: " 1,2,3,4 " }).bbox).toBe(
      "1,2,3,4",
    );
  });

  it("omits bbox when absent", () => {
    expect(buildEventQuery(EMPTY_FILTERS)).not.toHaveProperty("bbox");
    expect(buildEventQuery(EMPTY_FILTERS, { bbox: null })).not.toHaveProperty(
      "bbox",
    );
  });
});

describe("formatBoundingBox", () => {
  it("rejects boxes with missing, non-numeric or non-finite edges", () => {
    expect(formatBoundingBox({ west: 1, south: 2, east: 3 })).toBeNull();
    expect(
      formatBoundingBox({ west: "1", south: 2, east: 3, north: 4 }),
    ).toBeNull();
    expect(
      formatBoundingBox({ west: NaN, south: 2, east: 3, north: 4 }),
    ).toBeNull();
    expect(
      formatBoundingBox({ west: 1, south: 2, east: Infinity, north: 4 }),
    ).toBeNull();
    expect(formatBoundingBox("   ")).toBeNull();
    expect(formatBoundingBox(undefined)).toBeNull();
  });
});

describe("buildEventQuery date range", () => {
  it("asks for DEFAULT_EVENT_PAGE_SIZE events by default", () => {
    expect(buildEventQuery(EMPTY_FILTERS).limit).toBe(DEFAULT_EVENT_PAGE_SIZE);
  });

  it("sends after and before, before the cursor", () => {
    const params = buildEventQuery(EMPTY_FILTERS, {
      cursor: "c1",
      dateRange: {
        after: "2026-11-21T08:00:00.000Z",
        before: "2026-11-24T08:00:00.000Z",
      },
    });
    expect(toQueryString(params)).toBe(
      "?limit=20&after=2026-11-21T08%3A00%3A00.000Z&before=2026-11-24T08%3A00%3A00.000Z&cursor=c1",
    );
  });

  it("omits a missing range or a missing limit", () => {
    expect(buildEventQuery(EMPTY_FILTERS, { dateRange: null })).toEqual({
      limit: 20,
    });
    expect(
      buildEventQuery(EMPTY_FILTERS, {
        dateRange: { after: null, before: "2026-11-24T08:00:00.000Z" },
      }),
    ).toEqual({ limit: 20, before: "2026-11-24T08:00:00.000Z" });
  });
});

describe("dateRangeParameters", () => {
  it("drops limits that are not readable timestamps", () => {
    for (const unusable of [undefined, null, "", "soon", 1_700_000_000_000, {}])
      expect(
        dateRangeParameters({ after: unusable, before: unusable }),
      ).toEqual({});
    expect(dateRangeParameters(undefined)).toEqual({});
    expect(dateRangeParameters("2026-11-21")).toEqual({});
  });
});

describe("buildEventQuery with a picked search suggestion (#13)", () => {
  const club = "at://did:plc:club/app.communitymap.group/triton-eats";
  it("sends a picked club as the group filter instead of text", () => {
    expect(
      buildEventQuery({
        ...EMPTY_FILTERS,
        searchText: "Triton Eats",
        searchChoice: { type: "club", value: club, label: "Triton Eats" },
      }),
    ).toEqual({ limit: 20, group: club });
  });

  it("keeps an explicit group filter, and sends other picks as text", () => {
    expect(
      buildEventQuery({
        ...EMPTY_FILTERS,
        group: "at://other",
        searchChoice: { type: "club", value: club, label: "Triton Eats" },
      }).group,
    ).toBe("at://other");
    expect(
      buildEventQuery({
        ...EMPTY_FILTERS,
        searchText: "Price Center",
        searchChoice: {
          type: "place",
          value: "price center",
          label: "Price Center",
        },
      }).q,
    ).toBe("Price Center");
  });
});
