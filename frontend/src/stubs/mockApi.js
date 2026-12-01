/**
 * TEST INFRASTRUCTURE (permanent): an in-browser fake of the AppView API (our backend's
 * /api/*, which serves the index of events collected from the network), for the offline
 * demo and the `?mock` e2e stories. Enabled only by adding `?mock` to the page URL
 * (e.g. http://localhost:5173/?mock); never loaded otherwise. It must answer like the
 * real backend (backend/api/), e.g. its ?q= search covers the same fields.
 * @module stubs/mockApi
 */
import { describeGroup } from "../lexicon/eventView.js";
import { buildAtUri } from "../records/recordIdentifiers.js";
import { EVENT_NSID } from "../lexicon/eventSchema.js";
import { storageGet, storageSet, getStorage } from "../util.js";

/** Collection the mock groups live in (the group lexicon itself is still #17). */
const GROUP_NSID = "app.communitymap.group";
/**
 * A well-formed CID for every mock event and group strongRef (the lexicon validates the
 * format, and subscriptions copy the event's CID); the same value as
 * fixtures/event/valid/full.json. The mock never resolves it.
 */
const MOCK_CID = "bafyreihooyosut5ztb3xty23uwoyij5ovnqr5qldanntxmah33quatfwoy";
const DEMO_DID_STORAGE_KEY = "cm:demo-did"; // same key records/devWriter.js uses, so you "own" one event

/**
 * ISO timestamp `hours` from now (negative = in the past).
 * @param {number} hours - how far from now (negative: ago)
 * @returns {string} - the ISO timestamp
 */
const hoursFromNow = (hours) =>
  new Date(Date.now() + hours * 3600e3).toISOString();

/**
 * Get (or create) the demo DID so one mock event is editable by you in Demo mode.
 * @returns {string} - the demo account's DID
 */
function demoDid() {
  const storage = getStorage("localStorage");
  let storedDid = storageGet(storage, DEMO_DID_STORAGE_KEY);
  if (!storedDid) {
    storedDid = "did:plc:demo-mockhost0000";
    storageSet(storage, DEMO_DID_STORAGE_KEY, storedDid);
  }
  return storedDid;
}

/**
 * Build a com.atproto.repo.strongRef to a mock group record, matching the lexicon's
 * `group` field.
 * @param {string} ownerDid DID of the group's owner
 * @param {string} groupRecordKey record key of the group (shown as the placeholder label, see #17)
 * @returns {{uri: string, cid: string}} - the link to the group record
 */
const mockGroupRef = (ownerDid, groupRecordKey) => ({
  uri: buildAtUri(ownerDid, GROUP_NSID, groupRecordKey),
  cid: MOCK_CID,
});

/**
 * Build one mock EventView (lexicon record fields + AppView metadata).
 * @param {object} fields - overrides; must include `authorDid` and `recordKey`
 * @param {string} fields.authorDid - the host's DID
 * @param {string} fields.recordKey - the event record's key
 * @returns {object} - the EventView
 */
function mockEvent({ authorDid, recordKey, ...fields }) {
  return {
    uri: buildAtUri(authorDid, EVENT_NSID, recordKey),
    cid: MOCK_CID,
    authorDid,
    source: "atproto",
    sourceUrl: null,
    createdAt: hoursFromNow(-48),
    indexedAt: hoursFromNow(-48),
    updatedAt: hoursFromNow(-48),
    status: "upcoming",
    tags: [],
    updates: [],
    ...fields,
  };
}

/**
 * The mock event set: one you host (edited, with announcements), one by someone else,
 * one whose record breaks the lexicon (no lat/lng, to preview the best-effort warning),
 * and one that has already ended.
 * @returns {object[]} - the mock EventViews
 */
function mockEvents() {
  return [
    mockEvent({
      authorDid: demoDid(),
      recordKey: "mock-tacos",
      authorHandle: "you.demo.test",
      name: "Taco Tuesday at Price Center",
      description:
        "Free tacos for the first 200 students!\nBring your student ID.\n\nVegetarian and vegan options available.",
      startsAt: hoursFromNow(2),
      endsAt: hoursFromNow(4),
      location: {
        name: "Price Center Plaza",
        address: "9500 Gilman Dr, La Jolla, CA 92093",
        lat: "32.8797",
        lng: "-117.2362",
      },
      tags: ["food", "free", "social"],
      group: mockGroupRef("did:plc:mockeats0000000", "triton-eats"),
      sourceUrl: "https://example.com/taco-tuesday",
      updatedAt: hoursFromNow(-1), // edited → shows "Updated <time>"
      updates: [
        {
          text: "We're moving to the east side of the plaza.",
          createdAt: hoursFromNow(-1),
        },
        { text: "See you there!", createdAt: hoursFromNow(-20) },
      ],
    }),
    mockEvent({
      authorDid: "did:plc:mockacm0000000",
      recordKey: "mock-hackathon",
      authorHandle: "acm.ucsd.edu",
      name: "ACM Fall Hack Night",
      description: "Build something cool in 6 hours. Pizza provided.",
      startsAt: hoursFromNow(26),
      endsAt: hoursFromNow(32),
      location: {
        name: "CSE Building, Room 1202",
        address: "3235 Voigt Dr, La Jolla, CA 92093",
        lat: "32.8818",
        lng: "-117.2335",
      },
      tags: ["tech", "hackathon"],
      group: mockGroupRef("did:plc:mockacm0000000", "acm-at-ucsd"),
    }),
    mockEvent({
      authorDid: "did:plc:mockclub0000000",
      recordKey: "mock-sunset",
      authorHandle: "sunsetclub.bsky.social",
      name: "Sunset Walk (meet-up spot TBD)",
      description:
        "Its record has no lat/lng, which the lexicon requires, to preview the " +
        "best-effort “some details may be missing” warning and the no-pin map state.",
      startsAt: hoursFromNow(50),
      endsAt: hoursFromNow(52),
      location: { name: "Somewhere near Scripps Pier" },
      tags: ["outdoors"],
    }),
    mockEvent({
      authorDid: "did:plc:mockclub0000000",
      recordKey: "mock-ended",
      authorHandle: "sunsetclub.bsky.social",
      name: "Morning Yoga (already ended)",
      description: "Previews the “This event has ended” state.",
      startsAt: hoursFromNow(-5),
      endsAt: hoursFromNow(-4),
      location: {
        name: "RIMAC Field",
        address: "9730 Hopkins Dr, La Jolla, CA 92093",
        lat: "32.8854",
        lng: "-117.2400",
      },
      tags: ["fitness"],
      group: mockGroupRef("did:plc:mockclub0000000", "rec-club"),
    }),
  ];
}

/**
 * Count values for /api/tags and /api/groups.
 * @param {string[]} values - every tag (or group) of every event, repeats included
 * @returns {{value: string, count: number}[]} - each value with how often it occurs
 */
function facetCounts(values) {
  const counts = new Map();
  values.forEach((value) => counts.set(value, (counts.get(value) ?? 0) + 1));
  return [...counts].map(([value, count]) => ({ value, count }));
}

/** Leading "#"s a user may type on a tag; stored tags have none (like the backend). */
const LEADING_HASHTAGS = /^#+/;

/**
 * A tag as the backend stores and compares it: trimmed, no leading "#", lower case
 * (`_normalize_tag` in backend/store/sqlite.py).
 * @param {unknown} tag - the tag as typed
 * @returns {string} - the normalized tag ("" for anything that is not text)
 */
const normalizeTag = (tag) =>
  typeof tag === "string"
    ? tag.trim().replace(LEADING_HASHTAGS, "").toLowerCase()
    : "";

/**
 * The text ?q= searches, like the backend's: name, description, place name and address,
 * in lower case (`_search_text` in backend/store/sqlite.py).
 * @param {object} event - an EventView
 * @returns {string} - the searchable text
 */
const searchText = (event) =>
  [event.name, event.description, event.location?.name, event.location?.address]
    .filter((field) => typeof field === "string")
    .join("\n")
    .toLowerCase();

/**
 * Whether an event passes the /api/events filters, with the backend's rules
 * (`_filter_clauses` in backend/store/sqlite.py): any of the ?tag= values, exactly the
 * ?group=, and ?q= as a case-insensitive substring.
 * @param {object} event - an EventView
 * @param {URLSearchParams} params - the request's query
 * @returns {boolean} - true when the event should be listed
 */
export function eventMatchesQuery(event, params) {
  const wantedTags = params.getAll("tag").map(normalizeTag).filter(Boolean);
  const eventTags = (event.tags ?? []).map(normalizeTag);
  if (wantedTags.length && !wantedTags.some((tag) => eventTags.includes(tag)))
    return false;
  const group = params.get("group");
  if (group && describeGroup(event.group)?.label !== group) return false;
  const text = params.get("q")?.trim().toLowerCase();
  if (text && !searchText(event).includes(text)) return false;
  return true;
}

/**
 * Minimal Response stand-in understood by createApi.
 * @param {any} body - the JSON body (undefined: no body)
 * @param {number} [status] - the HTTP status (default 200)
 * @returns {Response} - the response
 */
const respond = (body, status = 200) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * Create a fetch replacement that answers /api/* from mock data (in memory, per page load).
 * @returns {(url: string, init?: RequestInit) => Promise<Response>} - the fake fetch
 */
export function createMockFetch() {
  const events = mockEvents();

  const handlers = {
    "/api/config": () =>
      respond({
        devMode: true,
        jetstreamEnabled: false,
        eventNsid: EVENT_NSID,
        // Same shape as the real backend's (GET /api/config in backend/api/meta.py).
        notificationsAudience: "did:web:localhost#triton_notifications",
        notificationsMethod: "app.communitymap.getNotifications",
      }),
    "/api/events": (params) =>
      respond({
        events: events.filter((event) => eventMatchesQuery(event, params)),
        cursor: null,
      }),
    "/api/event": (params) => {
      const event = events.find(
        (candidate) => candidate.uri === params.get("uri"),
      );
      return event ? respond(event) : respond({ error: "NotFound" }, 404);
    },
    "/api/tags": () =>
      respond(facetCounts(events.flatMap((event) => event.tags))),
    "/api/groups": () =>
      respond(
        facetCounts(
          events
            .map((event) => describeGroup(event.group)?.label)
            .filter(Boolean),
        ),
      ),
    "/api/notifications": () => respond([]),
    // The mock backend never streams, so any ticket will do.
    "/api/notifications/stream-ticket": () =>
      respond({ ticket: "mock-stream-ticket", expiresInSeconds: 30 }),
    "/api/dev/records": () => respond({ ok: true }),
  };

  return async (url, requestInit) => {
    const parsed = new URL(url, globalThis.location.origin);
    const handler = handlers[parsed.pathname];
    return handler
      ? handler(parsed.searchParams, requestInit)
      : respond({ error: "NotFound" }, 404);
  };
}
