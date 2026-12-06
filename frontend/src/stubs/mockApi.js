/**
 * TEST INFRASTRUCTURE (permanent): an in-browser fake of the AppView API (our backend's
 * /api/*, which serves the index of events collected from the network), for the offline
 * demo and the `?mock` e2e stories. Enabled only by adding `?mock` to the page URL
 * (e.g. http://localhost:5173/?mock); never loaded otherwise. It must answer like the
 * real backend (backend/api/): GET /api/events filters with stubs/eventQueryMatcher.js,
 * which fixtures/event-query/contract.json pins to the backend's rules.
 *
 * Its events and groups are the samples of stubs/mockEventDefinitions.js with every
 * saved change applied: records saved in the fake PDS (stubs/mockPds.js) and commits
 * posted to POST /api/dev/records both reach stubs/mockIndexer.js, the stand-in for
 * Jetstream and the backend's indexer, so a created, edited or deleted event (or a new
 * group) shows the way it does for real. The group routes live in stubs/mockGroups.js.
 *
 * One deliberate difference: with no ?after=, the backend hides events that have
 * ended, but the demo keeps listing its ended event (and counting it in /api/tags and
 * /api/groups) so the "This event has ended" state can be previewed from the list.
 * @module stubs/mockApi
 */
import { describeGroup, isPlainObject } from "../lexicon/eventView.js";
import { EVENT_NSID } from "../lexicon/eventSchema.js";
import { GROUP_NSID } from "../lexicon/groupSchema.js";
import { buildAtUri } from "../records/recordIdentifiers.js";
import { DEMO_DID_PREFIX, DEMO_DID_STORAGE_KEY } from "../records/devWriter.js";
import { getStorage, storageGet, storageSet } from "../util.js";
import {
  eventMatchesEventListQuery,
  parseEventListQuery,
} from "./eventQueryMatcher.js";
import { searchMockAddresses } from "./mockAddresses.js";
import { MOCK_EVENT_DEFINITIONS } from "./mockEventDefinitions.js";
import {
  findGroupView,
  listGroupRecordViews,
  mockGroupReference,
  mockGroups,
  withGroupNames,
} from "./mockGroups.js";
import { createMockIndex } from "./mockIndexer.js";
import { searchMockPlaces } from "./mockPlaces.js";
import {
  HTTP_STATUS,
  MILLISECONDS_PER_HOUR,
  MOCK_EVENT_SOURCE,
  MOCK_EVENT_STATUS,
  MOCK_RECORD_CID,
} from "./stubConstants.js";

/**
 * The demo account's DID when none is saved yet: shaped like the ones
 * records/devWriter.js makes, so the demo writer and the mock agree on who "you" are.
 */
const MOCK_DEMO_DID = `${DEMO_DID_PREFIX}mockhost0000`;

/**
 * The ?after= cutoff the mock applies when a request sends none. The backend uses "now"
 * (hiding ended events); the demo applies none, see the module comment.
 */
const MOCK_DEFAULT_ENDS_AFTER_MILLISECONDS = null;

/** How long before now every mock event was created and indexed. */
const MOCK_EVENT_AGE_HOURS = 48;

/** The error name the mock answers unknown paths with. */
const NOT_FOUND_ERROR = "NotFound";

/** POST /api/dev/records' 422 detail when the body is not a JSON object. */
const DEV_RECORD_BODY_DETAIL =
  "the body must be a Jetstream-shaped JSON object";

/** GET /api/event's 404 detail, as the backend words it (backend/api/events.py). */
const EVENT_NOT_FOUND_DETAIL = "event not found";

/** GET /api/group's 404 detail, as the backend words it (backend/api/groups.py). */
const GROUP_NOT_FOUND_DETAIL = "group not found";

/** GET /api/config, shaped like the real backend's (backend/api/meta.py). */
const MOCK_APP_CONFIG = Object.freeze({
  devMode: true,
  jetstreamEnabled: false,
  eventNsid: EVENT_NSID,
  groupNsid: GROUP_NSID,
  notificationsAudience: "did:web:localhost#triton_notifications",
  notificationsMethod: "app.communitymap.getNotifications",
});

/** The mock backend never streams, so any notification stream ticket will do. */
const MOCK_STREAM_TICKET = Object.freeze({
  ticket: "mock-stream-ticket",
  expiresInSeconds: 30,
});

/**
 * ISO timestamp a number of hours away from a moment.
 * @param {number} nowMilliseconds - the moment, in milliseconds since 1970
 * @param {number} hours - how far from it (negative: before it)
 * @returns {string} - the ISO timestamp
 */
export const hoursFrom = (nowMilliseconds, hours) =>
  new Date(nowMilliseconds + hours * MILLISECONDS_PER_HOUR).toISOString();

/**
 * Get (or create) the demo DID, so one mock event is editable by you in Demo mode.
 * @param {Storage|null} storage - where records/devWriter.js keeps the demo DID
 * @returns {string} - the demo account's DID
 */
export function demoAccountDid(storage) {
  const savedDid = storageGet(storage, DEMO_DID_STORAGE_KEY);
  if (savedDid) return savedDid;
  storageSet(storage, DEMO_DID_STORAGE_KEY, MOCK_DEMO_DID);
  return MOCK_DEMO_DID;
}

/**
 * The fields every mock EventView shares (AppView metadata and defaults).
 * @param {string} authorDid - the host's DID
 * @param {string} recordKey - the event record's key
 * @param {number} nowMilliseconds - the moment mock times are relative to
 * @returns {object} - the shared fields
 */
function baseEventView(authorDid, recordKey, nowMilliseconds) {
  const createdAt = hoursFrom(nowMilliseconds, -MOCK_EVENT_AGE_HOURS);
  return {
    uri: buildAtUri(authorDid, EVENT_NSID, recordKey),
    cid: MOCK_RECORD_CID,
    authorDid,
    source: MOCK_EVENT_SOURCE,
    sourceUrl: null,
    createdAt,
    indexedAt: createdAt,
    updatedAt: createdAt,
    status: MOCK_EVENT_STATUS,
    tags: [],
    updates: [],
  };
}

/**
 * The fields of a mock event that are timed relative to now.
 * @param {import('./mockEventDefinitions.js').MockEventTiming} timing - when the event
 *   starts and ends, and when it was edited and announced, in hours from now
 * @param {number} nowMilliseconds - the moment mock times are relative to
 * @returns {object} - startsAt and endsAt, plus updatedAt and updates when defined
 */
function timedEventFields(timing, nowMilliseconds) {
  const { startsInHours, endsInHours, updatedInHours, updates } = timing;
  const timedFields = {
    startsAt: hoursFrom(nowMilliseconds, startsInHours),
    endsAt: hoursFrom(nowMilliseconds, endsInHours),
  };
  if (updatedInHours !== undefined)
    timedFields.updatedAt = hoursFrom(nowMilliseconds, updatedInHours);
  if (updates)
    timedFields.updates = updates.map(({ text, postedInHours }) => ({
      text,
      createdAt: hoursFrom(nowMilliseconds, postedInHours),
    }));
  return timedFields;
}

/**
 * Build one mock EventView (lexicon record fields + AppView metadata).
 * @param {import('./mockEventDefinitions.js').MockEventDefinition} definition - one
 *   MOCK_EVENT_DEFINITIONS entry
 * @param {{demoDid: string, nowMilliseconds: number}} context - the demo account's
 *   DID (the host of events marked hostedByDemoAccount) and the current time
 * @returns {object} - the EventView
 */
export function buildMockEvent(definition, { demoDid, nowMilliseconds }) {
  const hostDid = definition.hostedByDemoAccount
    ? demoDid
    : definition.authorDid;
  const group = mockGroupReference(definition.groupRecordKey, demoDid);
  return {
    ...baseEventView(hostDid, definition.recordKey, nowMilliseconds),
    ...definition.recordFields,
    ...(group ? { group } : {}),
    ...timedEventFields(definition.timing, nowMilliseconds),
  };
}

/**
 * The mock event set (see stubs/mockEventDefinitions.js for what each one previews).
 * @param {{demoDid: string, nowMilliseconds: number}} context - the demo account's
 *   DID and the current time
 * @returns {object[]} - the mock EventViews
 */
export const mockEvents = (context) =>
  MOCK_EVENT_DEFINITIONS.map((definition) =>
    buildMockEvent(definition, context),
  );

/**
 * Count values for /api/tags, in first-seen order.
 * @param {string[]} values - every tag of every event, repeats included
 * @returns {{value: string, count: number}[]} - each value with how often it occurs
 */
export function facetCounts(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count }));
}

/**
 * Count the events per group for /api/groups, shaped like the backend's: the value is
 * the group record's AT URI (what ?group= takes), the label the name to show (the
 * group's name, else its record key when the group record is not indexed).
 * @param {object[]} events - the EventViews, with their groupName
 * @returns {{value: string, count: number, label: string}[]} - one entry per group
 */
export function groupFacets(events) {
  const groups = events
    .map((event) => describeGroup(event.group, event.groupName))
    .filter(Boolean);
  const labelsByUri = new Map(groups.map(({ uri, label }) => [uri, label]));
  return facetCounts(groups.map(({ uri }) => uri)).map((facet) => ({
    ...facet,
    label: labelsByUri.get(facet.value),
  }));
}

/**
 * Whether an event passes the /api/events filters, with the backend's rules
 * (stubs/eventQueryMatcher.js). A query the backend would refuse matches nothing.
 * @param {object} event - an EventView
 * @param {URLSearchParams} searchParameters - the request's query string
 * @param {number|null} [defaultEndsAfterMilliseconds] - the cutoff when ?after= is
 *   absent (default: none, like the demo)
 * @returns {boolean} - true when the event should be listed
 */
export function eventMatchesQuery(
  event,
  searchParameters,
  defaultEndsAfterMilliseconds = MOCK_DEFAULT_ENDS_AFTER_MILLISECONDS,
) {
  const { query } = parseEventListQuery(
    searchParameters,
    defaultEndsAfterMilliseconds,
  );
  return query !== null && eventMatchesEventListQuery(event, query);
}

/**
 * Minimal Response stand-in understood by createApi.
 * @param {any} body - the JSON body (undefined: no body)
 * @param {number} [status] - the HTTP status (default 200)
 * @returns {Response} - the response
 */
const respond = (body, status = HTTP_STATUS.OK) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * Answer GET /api/events: the events matching the query, all on one page; a query the
 * backend would refuse gets its 422 with the reason in `detail`, like FastAPI's.
 * @param {object[]} events - every mock event
 * @param {URLSearchParams} searchParameters - the request's query string
 * @returns {Response} - {events, cursor: null}, or the 422
 */
export function listEventsResponse(events, searchParameters) {
  const { query, problem } = parseEventListQuery(
    searchParameters,
    MOCK_DEFAULT_ENDS_AFTER_MILLISECONDS,
  );
  if (!query)
    return respond({ detail: problem }, HTTP_STATUS.UNPROCESSABLE_CONTENT);
  return respond({
    events: events.filter((event) => eventMatchesEventListQuery(event, query)),
    cursor: null,
  });
}

/**
 * Answer GET /api/event: one event by its AT URI.
 * @param {object[]} events - every mock event
 * @param {URLSearchParams} searchParameters - the request's query string (?uri=)
 * @returns {Response} - the event, or a 404 with the backend's {detail} body
 */
function getEventResponse(events, searchParameters) {
  const requestedUri = searchParameters.get("uri");
  const event = events.find((candidate) => candidate.uri === requestedUri);
  return event
    ? respond(event)
    : respond({ detail: EVENT_NOT_FOUND_DETAIL }, HTTP_STATUS.NOT_FOUND);
}

/**
 * Answer GET /api/group: one group by its AT URI, with its event count.
 * @param {{groups: object[], events: object[]}} current - every group and event now
 * @param {URLSearchParams} searchParameters - the request's query string (?uri=)
 * @returns {Response} - the group view, or a 404 with the backend's {detail} body
 */
function getGroupResponse({ groups, events }, searchParameters) {
  const group = findGroupView(groups, events, searchParameters.get("uri"));
  return group
    ? respond(group)
    : respond({ detail: GROUP_NOT_FOUND_DETAIL }, HTTP_STATUS.NOT_FOUND);
}

/**
 * Read a request's JSON body.
 * @param {RequestInit|undefined} requestInit - the request's options
 * @returns {object|null} - the body when it is a JSON object, otherwise null
 */
function jsonObjectBody(requestInit) {
  try {
    const body = JSON.parse(requestInit?.body ?? "");
    return isPlainObject(body) ? body : null;
  } catch {
    return null;
  }
}

/**
 * Answer POST /api/dev/records like the backend's dev route: index the Jetstream-shaped
 * message as if it came from the network. The answer is {ok: true} whether or not the
 * record was valid, as the backend's (it skips an invalid record and logs it).
 * @param {RequestInit|undefined} requestInit - the request, with the message as body
 * @param {ReturnType<typeof createMockIndex>} index - the fake indexer
 * @returns {Response} - {ok: true}, or a 422 when the body is not a JSON object
 */
function devRecordResponse(requestInit, index) {
  const message = jsonObjectBody(requestInit);
  if (!message)
    return respond(
      { detail: DEV_RECORD_BODY_DETAIL },
      HTTP_STATUS.UNPROCESSABLE_CONTENT,
    );
  index.applyCommit(message);
  return respond({ ok: true });
}

/**
 * Answer GET /api/places: the sample places matching ?q= (stubs/mockPlaces.js), or the
 * backend's 422 for a query too short to search.
 * @param {URLSearchParams} searchParameters - the request's query string
 * @returns {Response} - the matching places, or the 422
 */
function placesResponse(searchParameters) {
  const { places, problem } = searchMockPlaces(searchParameters);
  return places
    ? respond(places)
    : respond({ detail: problem }, HTTP_STATUS.UNPROCESSABLE_CONTENT);
}

/**
 * Answer GET /api/addresses: the sample addresses matching ?q=
 * (stubs/mockAddresses.js), or the backend's 422 for a query too short to search.
 * @param {URLSearchParams} searchParameters - the request's query string
 * @returns {Response} - the matching addresses, or the 422
 */
function addressesResponse(searchParameters) {
  const { addresses, problem } = searchMockAddresses(searchParameters);
  return addresses
    ? respond(addresses)
    : respond({ detail: problem }, HTTP_STATUS.UNPROCESSABLE_CONTENT);
}

/**
 * The mock's answer for each /api/* path.
 * @param {() => {events: object[], groups: object[]}} currentRecords - lists every
 *   event (with its group name) and group, saved changes included
 * @param {ReturnType<typeof createMockIndex>} index - the fake indexer
 * @returns {Record<string, (searchParameters: URLSearchParams, requestInit?:
 *   RequestInit) => Response>} - the handlers, by path
 */
function apiHandlers(currentRecords, index) {
  const currentEvents = () => currentRecords().events;
  return {
    "/api/config": () => respond(MOCK_APP_CONFIG),
    "/api/events": (searchParameters) =>
      listEventsResponse(currentEvents(), searchParameters),
    "/api/event": (searchParameters) =>
      getEventResponse(currentEvents(), searchParameters),
    "/api/tags": () =>
      respond(facetCounts(currentEvents().flatMap((event) => event.tags))),
    "/api/groups": () => respond(groupFacets(currentEvents())),
    "/api/groups/records": (searchParameters) => {
      const { groups, events } = currentRecords();
      const authorDid = searchParameters.get("author");
      return respond(listGroupRecordViews(groups, events, authorDid));
    },
    "/api/group": (searchParameters) =>
      getGroupResponse(currentRecords(), searchParameters),
    "/api/places": (searchParameters) => placesResponse(searchParameters),
    "/api/addresses": (searchParameters) => addressesResponse(searchParameters),
    "/api/notifications": () => respond([]),
    "/api/notifications/stream-ticket": () => respond(MOCK_STREAM_TICKET),
    "/api/dev/records": (_searchParameters, requestInit) =>
      devRecordResponse(requestInit, index),
  };
}

/**
 * Create a fetch replacement that answers /api/* from the sample events (timed relative
 * to the page load) with every indexed change applied.
 * @param {{storage?: Storage|null, now?: () => number,
 *   index?: ReturnType<typeof createMockIndex>}} [dependencies] - where the demo DID
 *   is kept (localStorage by default), the clock mock times are relative to, and the
 *   fake indexer, shared with the fake PDS by mockMode.js (injected for tests)
 * @returns {(url: string, init?: RequestInit) => Promise<Response>} - the fake fetch
 */
export function createMockFetch({
  storage = getStorage("localStorage"),
  now = Date.now,
  index = createMockIndex({ storage, now }),
} = {}) {
  const demoDid = demoAccountDid(storage);
  const nowMilliseconds = now();
  const sampleEvents = mockEvents({ demoDid, nowMilliseconds });
  const sampleGroups = mockGroups({
    demoDid,
    createdAt: hoursFrom(nowMilliseconds, -MOCK_EVENT_AGE_HOURS),
  });
  const currentRecords = () => {
    const groups = index.groupsWith(sampleGroups);
    const events = withGroupNames(index.eventsWith(sampleEvents), groups);
    return { groups, events };
  };
  const handlers = apiHandlers(currentRecords, index);
  return async (url, requestInit) => {
    const parsedUrl = new URL(url, globalThis.location.origin);
    const handler = handlers[parsedUrl.pathname];
    return handler
      ? handler(parsedUrl.searchParams, requestInit)
      : respond({ error: NOT_FOUND_ERROR }, HTTP_STATUS.NOT_FOUND);
  };
}
