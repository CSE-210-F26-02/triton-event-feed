import { beforeEach, describe, expect, it, vi } from "vitest";
import { findLexiconIssues } from "../src/lexicon/eventIssues.js";
import { validateSubscription } from "../src/lexicon/validateSubscription.js";
import { buildSubscriptionRecord } from "../src/lexicon/subscriptionSchema.js";
import { createMockFetch, eventMatchesQuery } from "../src/stubs/mockApi.js";
import { memoryStorage } from "./helpers.js";

/** Mock event that intentionally breaks the lexicon (no lat/lng). */
const BROKEN_MOCK_URI_SUFFIX = "/mock-sunset";

/**
 * GET a mock endpoint and parse its JSON.
 * @param {(url: string, init?: object) => Promise<Response>} mockFetch
 * @param {string} url
 * @returns {Promise<{status: number, body: any}>}
 */
async function getJson(mockFetch, url) {
  const response = await mockFetch(url);
  return { status: response.status, body: await response.json() };
}

describe("stubs/mockApi (the ?mock demo data, also usable by future e2e tests)", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", memoryStorage());
    return () => vi.unstubAllGlobals();
  });

  it("serves events that match the lexicon, except the one meant to break it", async () => {
    const { body } = await getJson(createMockFetch(), "/api/events");
    expect(body.events.length).toBeGreaterThan(0);
    for (const event of body.events) {
      const issues = findLexiconIssues(event);
      if (event.uri.endsWith(BROKEN_MOCK_URI_SUFFIX))
        expect(issues.map((issue) => issue.path)).toContain("location.lat");
      else expect(issues).toEqual([]);
    }
  });

  it("returns one event by URI from /api/event, and 404 for unknown URIs", async () => {
    const mockFetch = createMockFetch();
    const { body } = await getJson(mockFetch, "/api/events");
    const [firstEvent] = body.events;
    const found = await getJson(
      mockFetch,
      `/api/event?uri=${encodeURIComponent(firstEvent.uri)}`,
    );
    expect(found).toEqual({ status: 200, body: firstEvent });
    const missing = await getJson(
      mockFetch,
      `/api/event?uri=${encodeURIComponent("at://did:plc:x/app.communitymap.event/nope")}`,
    );
    expect(missing.status).toBe(404);
  });

  it("uses strongRef groups and labels the group facets readably", async () => {
    const mockFetch = createMockFetch();
    const { body } = await getJson(mockFetch, "/api/events");
    const grouped = body.events.filter((event) => event.group);
    expect(grouped.length).toBeGreaterThan(0);
    for (const event of grouped) {
      expect(event.group).toEqual({
        uri: expect.stringMatching(
          /^at:\/\/did:[^/]+\/app\.communitymap\.group\/.+/,
        ),
        cid: expect.any(String),
      });
    }
    const groups = await getJson(mockFetch, "/api/groups");
    const labels = groups.body.map((facet) => facet.value);
    expect(labels).toContain("triton-eats");
    expect(labels.every((label) => typeof label === "string")).toBe(true);
  });

  it("gives every event a well-formed CID, so each one can be subscribed to", async () => {
    const { body } = await getJson(createMockFetch(), "/api/events");
    for (const event of body.events) {
      expect(
        validateSubscription(buildSubscriptionRecord(event)),
        event.uri,
      ).toEqual({ ok: true });
    }
  });

  it("no longer serves the old anonymous /api/subscriptions endpoint", async () => {
    const { status } = await getJson(createMockFetch(), "/api/subscriptions");
    expect(status).toBe(404);
  });

  it("filters /api/events by group, like the real backend", async () => {
    const mockFetch = createMockFetch();
    const all = (await getJson(mockFetch, "/api/events")).body.events;
    const recClub = (await getJson(mockFetch, "/api/events?group=rec-club"))
      .body.events;
    expect(recClub.map((event) => event.name)).toEqual([
      "Morning Yoga (already ended)",
    ]);
    expect(recClub.length).toBeLessThan(all.length);
    const unknown = await getJson(mockFetch, "/api/events?group=no-such-club");
    expect(unknown.body.events).toEqual([]);
  });

  it("filters /api/events by any of the tags, and by search text", async () => {
    const mockFetch = createMockFetch();
    const names = async (query) =>
      (await getJson(mockFetch, `/api/events?${query}`)).body.events.map(
        (event) => event.name,
      );
    expect(await names("tag=%23Food")).toEqual([
      "Taco Tuesday at Price Center",
    ]);
    expect(await names("tag=food&tag=hackathon")).toEqual([
      "Taco Tuesday at Price Center",
      "ACM Fall Hack Night",
    ]);
    expect(await names("q=HACK")).toEqual(["ACM Fall Hack Night"]);
    expect(await names("q=scripps")).toEqual([
      "Sunset Walk (meet-up spot TBD)",
    ]); // matches the place name
    expect(await names("q=voigt")).toEqual(["ACM Fall Hack Night"]); // the address
    expect(await names("tag=food&group=acm-at-ucsd")).toEqual([]);
  });

  it("eventMatchesQuery tolerates events without tags, group or text", () => {
    const bareEvent = { uri: "at://x" };
    expect(eventMatchesQuery(bareEvent, new URLSearchParams())).toBe(true);
    expect(eventMatchesQuery(bareEvent, new URLSearchParams("tag=food"))).toBe(
      false,
    );
    expect(
      eventMatchesQuery(bareEvent, new URLSearchParams("group=rec-club")),
    ).toBe(false);
    expect(eventMatchesQuery(bareEvent, new URLSearchParams("q=yoga"))).toBe(
      false,
    );
  });

  it("returns 404 for endpoints it does not know", async () => {
    const { status } = await getJson(createMockFetch(), "/api/unknown");
    expect(status).toBe(404);
  });
});
