import { beforeEach, describe, expect, it, vi } from "vitest";
import { findLexiconIssues } from "../src/lexicon/eventIssues.js";
import { validateSubscription } from "../src/lexicon/validateSubscription.js";
import { buildSubscriptionRecord } from "../src/lexicon/subscriptionSchema.js";
import { buildCommit, DEMO_DID_STORAGE_KEY } from "../src/records/devWriter.js";
import {
  buildMockEvent,
  createMockFetch,
  demoAccountDid,
  eventMatchesQuery,
  groupFacets,
  hoursFrom,
  mockEvents,
} from "../src/stubs/mockApi.js";
import { MOCK_EVENT_DEFINITIONS } from "../src/stubs/mockEventDefinitions.js";
import { MOCK_RECORD_CID } from "../src/stubs/stubConstants.js";
import fullEventFixture from "../../fixtures/event/valid/full.json";
import { memoryStorage } from "./helpers.js";

/** A fixed clock for the tests that check times. */
const FIXED_NOW_MILLISECONDS = Date.parse("2026-06-01T12:00:00.000Z");

/** The AT URI of a mock group, as /api/groups lists it and ?group= takes it. */
const REC_CLUB_GROUP_URI =
  "at://did:plc:mockclub0000000/app.communitymap.group/rec-club";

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
    // The same body as the backend's (FastAPI's HTTPException).
    expect(missing.body).toEqual({ detail: "event not found" });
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
    const labels = groups.body.map((facet) => facet.label);
    // Each mock group has a group record, so its facet shows the group's name.
    expect(labels).toContain("Triton Eats");
    expect(labels.every((label) => typeof label === "string")).toBe(true);
  });

  it("lists groups like the backend: the group record's AT URI, a count and a label", async () => {
    const groups = await getJson(createMockFetch(), "/api/groups");
    expect(groups.body).toContainEqual({
      value: REC_CLUB_GROUP_URI,
      count: 1,
      label: "Sunset Rec Club",
    });
    for (const facet of groups.body)
      expect(facet.value).toMatch(
        /^at:\/\/did:[^/]+\/app\.communitymap\.group\//,
      );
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
    const recClub = (
      await getJson(
        mockFetch,
        `/api/events?group=${encodeURIComponent(REC_CLUB_GROUP_URI)}`,
      )
    ).body.events;
    expect(recClub.map((event) => event.name)).toEqual([
      "Morning Yoga (already ended)",
    ]);
    expect(recClub.length).toBeLessThan(all.length);
    const unknown = await getJson(mockFetch, "/api/events?group=no-such-club");
    expect(unknown.body.events).toEqual([]);
    // Like the backend, ?group= takes the group record's AT URI, not its label.
    const byLabel = await getJson(mockFetch, "/api/events?group=rec-club");
    expect(byLabel.body.events).toEqual([]);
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

  it("keeps listing the ended event when ?after= is absent (the demo previews it)", async () => {
    const { body } = await getJson(createMockFetch(), "/api/events");
    expect(body.events.map((event) => event.name)).toContain(
      "Morning Yoga (already ended)",
    );
    expect(body.cursor).toBeNull();
  });

  it("honours ?after= and ?before= like the backend", async () => {
    const mockFetch = createMockFetch({
      storage: memoryStorage(),
      now: () => FIXED_NOW_MILLISECONDS,
    });
    const names = async (query) =>
      (await getJson(mockFetch, `/api/events?${query}`)).body.events.map(
        (event) => event.name,
      );
    // Hack Night ends 32 hours from now, the Sunset Walk 52 hours from now.
    expect(
      await names(`after=${hoursFrom(FIXED_NOW_MILLISECONDS, 32)}`),
    ).toEqual(["ACM Fall Hack Night", "Sunset Walk (meet-up spot TBD)"]);
    expect(
      await names(`after=${hoursFrom(FIXED_NOW_MILLISECONDS, 0)}`),
    ).toEqual([
      "Taco Tuesday at Price Center",
      "ACM Fall Hack Night",
      "Sunset Walk (meet-up spot TBD)",
    ]);
    // Taco Tuesday starts 2 hours from now: a `before` of exactly then leaves it out.
    expect(
      await names(`before=${hoursFrom(FIXED_NOW_MILLISECONDS, 2)}`),
    ).toEqual(["Morning Yoga (already ended)"]);
    expect(
      await names(
        `after=${hoursFrom(FIXED_NOW_MILLISECONDS, 0)}&before=${hoursFrom(FIXED_NOW_MILLISECONDS, 30)}`,
      ),
    ).toEqual(["Taco Tuesday at Price Center", "ACM Fall Hack Night"]);
  });

  it("honours ?tags= and ?bbox= like the backend", async () => {
    const mockFetch = createMockFetch();
    const names = async (query) =>
      (await getJson(mockFetch, `/api/events?${query}`)).body.events.map(
        (event) => event.name,
      );
    expect(await names("tags=fitness,%23TECH")).toEqual([
      "ACM Fall Hack Night",
      "Morning Yoga (already ended)",
    ]);
    // Around the CSE Building only; the Sunset Walk has no coordinates at all.
    expect(await names("bbox=-117.234,32.881,-117.233,32.882")).toEqual([
      "ACM Fall Hack Night",
    ]);
  });

  it("refuses a malformed query with a 422, like the backend", async () => {
    const mockFetch = createMockFetch();
    for (const query of ["after=soon", "before=", "bbox=1,2,3"]) {
      const { status, body } = await getJson(mockFetch, `/api/events?${query}`);
      expect(status, query).toBe(422);
      expect(body.detail, query).toEqual(expect.any(String));
    }
  });

  it("eventMatchesQuery matches nothing for a query the backend would refuse", () => {
    const [event] = mockEvents({
      demoDid: "did:plc:demo-test",
      nowMilliseconds: FIXED_NOW_MILLISECONDS,
    });
    expect(eventMatchesQuery(event, new URLSearchParams())).toBe(true);
    expect(eventMatchesQuery(event, new URLSearchParams("after=soon"))).toBe(
      false,
    );
    // With the backend's default cutoff, an event that has ended is hidden.
    const ended = mockEvents({
      demoDid: "did:plc:demo-test",
      nowMilliseconds: FIXED_NOW_MILLISECONDS,
    }).find((candidate) => candidate.name.includes("already ended"));
    expect(
      eventMatchesQuery(ended, new URLSearchParams(), FIXED_NOW_MILLISECONDS),
    ).toBe(false);
  });

  it("serves the demo account's event as the DID records/devWriter.js keeps", async () => {
    const storage = memoryStorage();
    storage.setItem(DEMO_DID_STORAGE_KEY, "did:plc:demo-saved");
    const { body } = await getJson(
      createMockFetch({ storage }),
      "/api/events?tag=food",
    );
    expect(body.events[0].authorDid).toBe("did:plc:demo-saved");
  });

  it("returns 404 for endpoints it does not know", async () => {
    const { status } = await getJson(createMockFetch(), "/api/unknown");
    expect(status).toBe(404);
  });
});

describe("stubs/mockApi builders", () => {
  it("hoursFrom places a time hours before or after a moment", () => {
    expect(hoursFrom(FIXED_NOW_MILLISECONDS, 2)).toBe(
      "2026-06-01T14:00:00.000Z",
    );
    expect(hoursFrom(FIXED_NOW_MILLISECONDS, -48)).toBe(
      "2026-05-30T12:00:00.000Z",
    );
  });

  it("demoAccountDid creates the demo DID once, then reuses the saved one", () => {
    const storage = memoryStorage();
    const createdDid = demoAccountDid(storage);
    expect(createdDid).toMatch(/^did:plc:demo-/);
    expect(storage.getItem(DEMO_DID_STORAGE_KEY)).toBe(createdDid);
    storage.setItem(DEMO_DID_STORAGE_KEY, "did:plc:demo-other");
    expect(demoAccountDid(storage)).toBe("did:plc:demo-other");
  });

  it("demoAccountDid still answers when there is no storage", () => {
    expect(demoAccountDid(null)).toMatch(/^did:plc:demo-/);
  });

  it("buildMockEvent turns a definition into a full EventView", () => {
    const [tacoTuesday] = MOCK_EVENT_DEFINITIONS;
    const event = buildMockEvent(tacoTuesday, {
      demoDid: "did:plc:demo-test",
      nowMilliseconds: FIXED_NOW_MILLISECONDS,
    });
    expect(event).toEqual({
      uri: "at://did:plc:demo-test/app.communitymap.event/mock-tacos",
      cid: MOCK_RECORD_CID,
      authorDid: "did:plc:demo-test",
      source: "atproto",
      sourceUrl: "https://example.com/taco-tuesday",
      createdAt: "2026-05-30T12:00:00.000Z",
      indexedAt: "2026-05-30T12:00:00.000Z",
      updatedAt: "2026-06-01T11:00:00.000Z",
      status: "upcoming",
      authorHandle: "you.demo.test",
      name: "Taco Tuesday at Price Center",
      description: tacoTuesday.recordFields.description,
      startsAt: "2026-06-01T14:00:00.000Z",
      endsAt: "2026-06-01T16:00:00.000Z",
      location: tacoTuesday.recordFields.location,
      tags: ["food", "free", "social"],
      group: {
        // Triton Eats is the demo account's own group, like the event.
        uri: "at://did:plc:demo-test/app.communitymap.group/triton-eats",
        cid: MOCK_RECORD_CID,
      },
      updates: [
        {
          text: "We're moving to the east side of the plaza.",
          createdAt: "2026-06-01T11:00:00.000Z",
        },
        { text: "See you there!", createdAt: "2026-05-31T16:00:00.000Z" },
      ],
    });
  });

  it("buildMockEvent leaves out a group the definition does not have", () => {
    const sunsetWalk = MOCK_EVENT_DEFINITIONS.find(
      (definition) => definition.recordKey === "mock-sunset",
    );
    const event = buildMockEvent(sunsetWalk, {
      demoDid: "did:plc:demo-test",
      nowMilliseconds: FIXED_NOW_MILLISECONDS,
    });
    expect(event).not.toHaveProperty("group");
    expect(event.authorDid).toBe("did:plc:mockclub0000000");
    expect(event.updatedAt).toBe(event.createdAt);
    expect(event.updates).toEqual([]);
  });

  it("groupFacets counts each group once per event, skipping events without one", () => {
    const group = {
      uri: "at://did:plc:x/app.communitymap.group/chess",
      cid: MOCK_RECORD_CID,
    };
    expect(groupFacets([{ group }, { group }, {}, { group: "bad" }])).toEqual([
      { value: group.uri, count: 2, label: "chess" },
    ]);
    expect(groupFacets([])).toEqual([]);
  });
});

describe("stubs/mockApi POST /api/dev/records (the fake indexer behind the feed)", () => {
  /** A tag no sample event uses, so /api/tags shows when a new event is indexed. */
  const NEW_EVENT_TAG = "brand-new-tag";

  /**
   * POST a Jetstream-shaped message to the mock dev route.
   * @param {(url: string, init?: object) => Promise<Response>} mockFetch - the mock
   * @param {unknown} body - the request body (strings are sent as they are)
   * @returns {Promise<{status: number, body: any}>} - the answer
   */
  async function postDevRecord(mockFetch, body) {
    const response = await mockFetch("/api/dev/records", {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  /**
   * A commit about an event, keyed by its AT URI's account and record key.
   * @param {string} eventUri - at://<did>/app.communitymap.event/<rkey>
   * @param {"create"|"update"|"delete"} operation - the change
   * @param {object} [record] - the record (creates and updates)
   * @returns {object} - the message
   */
  function commitFor(eventUri, operation, record) {
    const [, , did, collection, rkey] = eventUri.split("/");
    return buildCommit({
      did,
      operation,
      collection,
      rkey,
      record,
      cid: "bafy",
    });
  }

  it("lists a saved edit of a sample event from /api/events and /api/event", async () => {
    const storage = memoryStorage();
    const mockFetch = createMockFetch({ storage });
    const { body } = await getJson(mockFetch, "/api/events");
    const [sample] = body.events;
    const edited = { ...fullEventFixture.record, description: "Edited text" };
    const posted = await postDevRecord(
      mockFetch,
      commitFor(sample.uri, "update", edited),
    );
    expect(posted).toEqual({ status: 200, body: { ok: true } });
    const found = await getJson(
      mockFetch,
      `/api/event?uri=${encodeURIComponent(sample.uri)}`,
    );
    expect(found.body).toMatchObject({
      description: "Edited text",
      indexedAt: sample.indexedAt,
    });
    const reloaded = await getJson(createMockFetch({ storage }), "/api/events");
    const reloadedEvent = reloaded.body.events.find(
      (event) => event.uri === sample.uri,
    );
    expect(reloadedEvent.description).toBe("Edited text");
  });

  it("removes a deleted sample event", async () => {
    const mockFetch = createMockFetch({ storage: memoryStorage() });
    const { body } = await getJson(mockFetch, "/api/events");
    const [sample] = body.events;
    await postDevRecord(mockFetch, commitFor(sample.uri, "delete"));
    const after = await getJson(mockFetch, "/api/events");
    expect(after.body.events.map((event) => event.uri)).not.toContain(
      sample.uri,
    );
  });

  it("adds a created event to the feed and its tags to /api/tags", async () => {
    const mockFetch = createMockFetch({ storage: memoryStorage() });
    const newUri = "at://did:plc:newhost/app.communitymap.event/3knew";
    const record = { ...fullEventFixture.record, tags: [NEW_EVENT_TAG] };
    await postDevRecord(mockFetch, commitFor(newUri, "create", record));
    const { body } = await getJson(mockFetch, "/api/events");
    expect(body.events.map((event) => event.uri)).toContain(newUri);
    const tags = await getJson(mockFetch, "/api/tags");
    expect(tags.body).toContainEqual({ value: NEW_EVENT_TAG, count: 1 });
  });

  it("answers 422 when the body is not a JSON object, and ignores invalid records", async () => {
    const mockFetch = createMockFetch({ storage: memoryStorage() });
    for (const badBody of ["{not json", "[1, 2]", "null"]) {
      const answer = await postDevRecord(mockFetch, badBody);
      expect(answer.status).toBe(422);
      expect(answer.body.detail).toEqual(expect.any(String));
    }
    const before = await getJson(mockFetch, "/api/events");
    const [sample] = before.body.events;
    const invalid = { ...fullEventFixture.record, name: "" };
    const posted = await postDevRecord(
      mockFetch,
      commitFor(sample.uri, "update", invalid),
    );
    expect(posted).toEqual({ status: 200, body: { ok: true } });
    expect(await getJson(mockFetch, "/api/events")).toEqual(before);
  });
});
