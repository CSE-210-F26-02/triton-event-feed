/**
 * TEST INFRASTRUCTURE (permanent): the `?mock` stand-in for Jetstream and the backend's
 * indexer, so a saved event or group shows up the way it does for real.
 *
 * For real, a host's event is saved in their own account (their PDS); Jetstream, the
 * network's live feed of record changes ("commits"), delivers the change to the
 * backend, which validates the record and indexes it; the feed then lists the indexed
 * copy. In `?mock` mode the fake PDS (stubs/mockPds.js) and the fake dev route of
 * stubs/mockApi.js hand their commits to this index instead, and stubs/mockApi.js lists
 * the sample events with every indexed change applied:
 *   - an edit replaces the sample's record, keeping when it was first indexed and its
 *     announcements, like the backend's upsert;
 *   - a delete removes the event;
 *   - a new event is added.
 * Group records (#17) are indexed the same way and listed by groupsWith. Like the
 * backend (backend/ingest/processor.py), it skips records their lexicon rejects and
 * every other record type, and an event keeps its group only when the event's author
 * also owns the group. Fake-PDS commits reach it through createJetstreamRelay, about a
 * second late, as real Jetstream delivers them; the dev route's are indexed at once.
 * Changes are kept in localStorage, so they survive a reload like the fake PDS's
 * records do. Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module stubs/mockIndexer
 */
import { BROWSER_STORAGE_KEY_PREFIX } from "../browserStorageKeyPrefix.js";
import { EVENT_NSID } from "../lexicon/eventSchema.js";
import { isPlainObject } from "../lexicon/eventView.js";
import { GROUP_NSID } from "../lexicon/groupSchema.js";
import { validateEvent } from "../lexicon/validateEvent.js";
import { validateGroup } from "../lexicon/validateGroup.js";
import { COMMIT_KIND, COMMIT_OPERATIONS } from "../records/devWriter.js";
import { buildAtUri, parseAtUri } from "../records/recordIdentifiers.js";
import { getStorage, storageGet, storageSet } from "../util.js";
import { MOCK_EVENT_SOURCE, MOCK_EVENT_STATUS } from "./stubConstants.js";

/** Where the indexed changes are kept: "cm:mock-index". */
export const MOCK_INDEX_STORAGE_KEY = `${BROWSER_STORAGE_KEY_PREFIX}mock-index`;

/** The commit operations that store a record (a delete stores none). */
const RECORD_OPERATIONS = new Set([
  COMMIT_OPERATIONS.create,
  COMMIT_OPERATIONS.update,
]);

/**
 * The record types the index stores, each with the validator the backend applies to
 * it before indexing.
 */
const VALIDATORS_BY_COLLECTION = Object.freeze({
  [EVENT_NSID]: validateEvent,
  [GROUP_NSID]: validateGroup,
});

/**
 * @typedef {object} IndexedEntry - the index's copy of one event or group
 * @property {Record<string, unknown>|null} record - the latest record; null once the
 *   record was deleted
 * @property {string|null} cid - the record version's fingerprint
 * @property {string} authorDid - the account id of the record's owner
 * @property {string|null} authorHandle - the host's username, when known
 * @property {string} indexedAt - when the index first stored the record (ISO)
 * @property {string} updatedAt - when the index last stored a change to it (ISO)
 */

/**
 * Read every indexed entry, by record URI.
 * @param {Storage|null} storage - where the index is kept
 * @returns {Record<string, IndexedEntry>} - the entries ({} when none or unreadable)
 */
function readEntries(storage) {
  try {
    const entries = JSON.parse(
      storageGet(storage, MOCK_INDEX_STORAGE_KEY) || "{}",
    );
    return isPlainObject(entries) ? entries : {};
  } catch {
    return {};
  }
}

/**
 * Whether a message is a commit about a record type the index stores (an event or a
 * group), with the fields the index needs.
 * @param {unknown} message - a Jetstream-shaped message (untrusted)
 * @returns {boolean} - true for an indexed commit naming its account and record key
 */
const isIndexedCommit = (message) =>
  isPlainObject(message) &&
  message.kind === COMMIT_KIND &&
  typeof message.did === "string" &&
  isPlainObject(message.commit) &&
  Object.hasOwn(VALIDATORS_BY_COLLECTION, message.commit.collection) &&
  typeof message.commit.rkey === "string" &&
  message.commit.rkey !== "";

/**
 * Whether a group link points at a group record that the given account owns. Only a
 * group's owner may add events to it, so the backend drops any other group link.
 * @param {unknown} groupLink - the event record's `group` strongRef (untrusted)
 * @param {string} authorDid - the event author's account id
 * @returns {boolean} - true when the link names one of the author's group records
 */
function isOwnGroupLink(groupLink, authorDid) {
  const parsedGroupUri = parseAtUri(
    isPlainObject(groupLink) ? groupLink.uri : null,
  );
  return (
    parsedGroupUri?.repoDid === authorDid &&
    parsedGroupUri.collection === GROUP_NSID
  );
}

/**
 * An event record without a group its author does not own, like the backend's
 * _without_foreign_group (backend/ingest/processor.py); other records are unchanged.
 * @param {Record<string, unknown>} record - the validated record
 * @param {string} collection - its record type (NSID)
 * @param {string} authorDid - the account the commit came from
 * @returns {Record<string, unknown>} - the record to index
 */
function withoutForeignGroup(record, collection, authorDid) {
  if (collection !== EVENT_NSID || record.group === undefined) return record;
  if (isOwnGroupLink(record.group, authorDid)) return record;
  const { group: _foreignGroup, ...recordWithoutGroup } = record;
  return recordWithoutGroup;
}

/**
 * The record a commit leaves behind, or why the index skips the commit.
 * @param {{operation: string, collection: string, record?: unknown}} commit - the
 *   message's commit
 * @returns {{skip: boolean, record: Record<string, unknown>|null}} - skip for an
 *   unknown operation or a record its lexicon rejects; record null for a delete
 */
function recordAfter(commit) {
  if (commit.operation === COMMIT_OPERATIONS.delete)
    return { skip: false, record: null };
  const validateRecord = VALIDATORS_BY_COLLECTION[commit.collection];
  if (
    !RECORD_OPERATIONS.has(commit.operation) ||
    !validateRecord(commit.record).ok
  )
    return { skip: true, record: null };
  return { skip: false, record: commit.record };
}

/**
 * Work out what one message changes in the index.
 * @param {unknown} message - a Jetstream-shaped message (untrusted)
 * @param {{nowIso: string, authorHandle: string|null,
 *   previous: (uri: string) => IndexedEntry|undefined}} context - the current time,
 *   the author's handle when the sender knows it, and the entry already indexed
 * @returns {{uri: string, entry: IndexedEntry}|null} - the record's URI and its new
 *   entry, or null when the index ignores the message
 */
export function indexChange(message, { nowIso, authorHandle, previous }) {
  if (!isIndexedCommit(message)) return null;
  const { skip, record } = recordAfter(message.commit);
  if (skip) return null;
  const { collection, rkey: recordKey } = message.commit;
  const uri = buildAtUri(message.did, collection, recordKey);
  const earlier = previous(uri);
  return {
    uri,
    entry: {
      record: record && withoutForeignGroup(record, collection, message.did),
      cid: record ? (message.commit.cid ?? null) : null,
      authorDid: message.did,
      authorHandle: authorHandle ?? earlier?.authorHandle ?? null,
      indexedAt: earlier?.indexedAt ?? nowIso,
      updatedAt: nowIso,
    },
  };
}

/**
 * The EventView of an indexed record: the record's fields beside the index metadata,
 * like the backend's event_view. A sample event it replaces keeps its first-indexed
 * time, its announcements and its known handle.
 * @param {string} uri - the event's AT URI
 * @param {IndexedEntry} entry - the index's copy (with a record)
 * @param {object|undefined} replacedView - the sample EventView it replaces, if any
 * @returns {object} - the EventView
 */
export function indexedEventView(uri, entry, replacedView) {
  const { $type: _recordType, ...recordFields } = entry.record;
  return {
    uri,
    cid: entry.cid,
    authorDid: entry.authorDid,
    authorHandle: entry.authorHandle ?? replacedView?.authorHandle ?? null,
    source: MOCK_EVENT_SOURCE,
    sourceUrl: null,
    indexedAt: replacedView?.indexedAt ?? entry.indexedAt,
    updatedAt: entry.updatedAt,
    status: MOCK_EVENT_STATUS,
    tags: [],
    ...recordFields,
    updates: replacedView?.updates ?? [],
  };
}

/**
 * The view of an indexed group record, like the backend's group_view without its
 * event count (stubs/mockGroups.js adds that). A sample group it replaces keeps its
 * first-indexed time and its known handle.
 * @param {string} uri - the group's AT URI
 * @param {IndexedEntry} entry - the index's copy (with a record)
 * @param {object|undefined} replacedView - the sample group view it replaces, if any
 * @returns {object} - the group view
 */
export function indexedGroupView(uri, entry, replacedView) {
  const { name, description, createdAt } = entry.record;
  return {
    uri,
    cid: entry.cid,
    authorDid: entry.authorDid,
    authorHandle: entry.authorHandle ?? replacedView?.authorHandle ?? null,
    name: String(name).trim(),
    description: typeof description === "string" ? description.trim() : "",
    createdAt,
    indexedAt: replacedView?.indexedAt ?? entry.indexedAt,
    updatedAt: entry.updatedAt,
  };
}

/**
 * The sample views of one record type with every indexed change of that type applied:
 * edits replace, deletes remove, new records follow the samples.
 * @param {object[]} sampleViews - the sample views of this type (each with a `uri`)
 * @param {Record<string, IndexedEntry>} entries - every indexed change, by URI
 * @param {{collection: string, toView: (uri: string, entry: IndexedEntry,
 *   replacedView: object|undefined) => object}} recordType - the record type (NSID)
 *   and how an indexed entry of it becomes a view
 * @returns {object[]} - the views the fake AppView lists
 */
function applyChangesOfType(sampleViews, entries, { collection, toView }) {
  const sampleUris = new Set(sampleViews.map((sample) => sample.uri));
  const samples = sampleViews.flatMap((sample) => {
    const entry = entries[sample.uri];
    if (!entry) return [sample];
    return entry.record ? [toView(sample.uri, entry, sample)] : [];
  });
  const added = Object.entries(entries)
    .filter(([uri]) => parseAtUri(uri)?.collection === collection)
    .filter(([uri, entry]) => !sampleUris.has(uri) && entry.record)
    .map(([uri, entry]) => toView(uri, entry, undefined));
  return [...samples, ...added];
}

/**
 * The sample events with every indexed event change applied.
 * @param {object[]} sampleEvents - the mock EventViews (stubs/mockEventDefinitions.js)
 * @param {Record<string, IndexedEntry>} entries - the indexed changes, by URI
 * @returns {object[]} - the events the fake AppView lists
 */
export const applyIndexedChanges = (sampleEvents, entries) =>
  applyChangesOfType(sampleEvents, entries, {
    collection: EVENT_NSID,
    toView: indexedEventView,
  });

/**
 * The sample groups with every indexed group change applied.
 * @param {object[]} sampleGroups - the mock group views (stubs/mockGroups.js)
 * @param {Record<string, IndexedEntry>} entries - the indexed changes, by URI
 * @returns {object[]} - the groups the fake AppView lists
 */
export const applyIndexedGroupChanges = (sampleGroups, entries) =>
  applyChangesOfType(sampleGroups, entries, {
    collection: GROUP_NSID,
    toView: indexedGroupView,
  });

/**
 * Create the fake indexer.
 * @param {{storage?: Storage|null, now?: () => number}} [dependencies] - where the
 *   index is kept (localStorage by default) and the clock (injected for tests)
 * @returns {{applyCommit(message: unknown, details?: {authorHandle?: string|null}):
 *   boolean, eventsWith(sampleEvents: object[]): object[],
 *   groupsWith(sampleGroups: object[]): object[]}} - applyCommit indexes one message
 *   (true when it changed the index); eventsWith lists the events, groupsWith the groups
 */
export function createMockIndex({
  storage = getStorage("localStorage"),
  now = Date.now,
} = {}) {
  const applyCommit = (message, { authorHandle = null } = {}) => {
    const entries = readEntries(storage);
    const change = indexChange(message, {
      nowIso: new Date(now()).toISOString(),
      authorHandle,
      previous: (uri) => entries[uri],
    });
    if (!change) return false;
    entries[change.uri] = change.entry;
    storageSet(storage, MOCK_INDEX_STORAGE_KEY, JSON.stringify(entries));
    return true;
  };
  const eventsWith = (sampleEvents) =>
    applyIndexedChanges(sampleEvents, readEntries(storage));
  const groupsWith = (sampleGroups) =>
    applyIndexedGroupChanges(sampleGroups, readEntries(storage));
  return { applyCommit, eventsWith, groupsWith };
}

/**
 * How long the fake Jetstream takes to deliver a fake-PDS commit to the index. Real
 * Jetstream takes about a second, so right after a save the event is "posted but not
 * indexed yet" (#8). Shorter than the app's INDEXER_RECONCILE_DELAY_MS (1500 ms,
 * appConnections.js), so the app's re-read finds the indexed copy, as it does for real.
 */
export const MOCK_JETSTREAM_DELIVERY_DELAY_MS = 1000;

/**
 * Create the fake Jetstream: it hands each commit to the index after a delay. Unlike a
 * plain timer, nothing is lost when the page goes away first: flush delivers every
 * commit still waiting (mockMode.js calls it on pagehide), as real Jetstream delivers
 * a commit whether or not the page that wrote it is still open.
 * @param {{applyCommit: (message: object, details: object) => boolean,
 *   delayMilliseconds?: number, schedule?: typeof setTimeout,
 *   cancel?: typeof clearTimeout}} options - where commits go (the index's
 *   applyCommit), the delay, and the timer functions (injected for tests)
 * @returns {{deliver(message: object, details: object): void, flush(): void}} -
 *   deliver queues one commit; flush delivers every queued commit now
 */
export function createJetstreamRelay({
  applyCommit,
  delayMilliseconds = MOCK_JETSTREAM_DELIVERY_DELAY_MS,
  schedule = setTimeout,
  cancel = clearTimeout,
}) {
  if (typeof applyCommit !== "function")
    throw new TypeError("createJetstreamRelay needs an applyCommit function");
  const waitingDeliveries = new Map();
  const deliverNow = (timerId) => {
    const delivery = waitingDeliveries.get(timerId);
    waitingDeliveries.delete(timerId);
    applyCommit(delivery.message, delivery.details);
  };
  const deliver = (message, details) => {
    const timerId = schedule(() => deliverNow(timerId), delayMilliseconds);
    waitingDeliveries.set(timerId, { message, details });
  };
  const flush = () => {
    for (const timerId of [...waitingDeliveries.keys()]) {
      cancel(timerId);
      deliverNow(timerId);
    }
  };
  return { deliver, flush };
}
