/**
 * "Demo mode" writer: same interface as the account writer (accountWriter.js), but
 * needs no account.
 *
 * Normally a host's event is saved in their own AT Protocol account, and the backend
 * hears about it from Jetstream, the live feed of every record change ("commit") on the
 * network. In demo mode this writer skips both: it builds a message shaped exactly like
 * a Jetstream commit and posts it to POST /api/dev/records, which feeds it to the backend
 * as if it came from the network. The fake author is a made-up account id (DID) saved
 * in localStorage. Each record gets the real fingerprint (CID) a PDS would give it, so
 * records that point at it, like subscriptions, validate exactly as they would on the
 * real network.
 *
 * app.js imports this module at startup, so the CID code stays in recordCid.js and is
 * loaded with import() on the first save: merging it here would put the DAG-CBOR and
 * CID libraries (@atproto/lex-cbor, @atproto/lex-data) into the page's first download.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records/devWriter
 */
import { BROWSER_STORAGE_KEY_PREFIX } from "../browserStorageKeyPrefix.js";
import { EVENT_NSID } from "../lexicon/eventSchema.js";
import { GROUP_NSID } from "../lexicon/groupSchema.js";
import { LISTENER_NSID } from "../lexicon/listenerSchema.js";
import {
  createLazyLoader,
  getStorage,
  randomId,
  storageGet,
  storageSet,
} from "../util.js";
import { buildListenerRecord } from "./listenerRecord.js";
import { buildAtUri, generateTimestampRecordKey } from "./recordIdentifiers.js";

/**
 * Where the made-up demo account id is kept, so it survives page reloads: "cm:demo-did".
 */
export const DEMO_DID_STORAGE_KEY = `${BROWSER_STORAGE_KEY_PREFIX}demo-did`;
/** Start of every made-up demo account id. */
export const DEMO_DID_PREFIX = "did:plc:demo-";
/** Random characters after DEMO_DID_PREFIX. */
const DEMO_DID_RANDOM_LENGTH = 12;
/** The handle the demo writer reports. */
const DEMO_HANDLE = "demo";
/** The `kind` that tells the demo writer apart from an account writer. */
const DEV_WRITER_KIND = "dev";
/** Jetstream's `kind` for a record change. */
export const COMMIT_KIND = "commit";
/** Jetstream times are in microseconds. */
const MICROSECONDS_PER_MILLISECOND = 1000;

/** Jetstream's names for the three kinds of record change. */
export const COMMIT_OPERATIONS = Object.freeze({
  create: "create",
  update: "update",
  delete: "delete",
});

/**
 * Build a message shaped like a Jetstream commit: one record created, updated or deleted
 * (see CONTRACTS.md).
 * @param {{did: string, operation: 'create'|'update'|'delete', collection: string,
 *   rkey: string, record?: object, cid?: string, nowMs?: number}} commitFields - field
 *   names follow Jetstream: `did` is the account id of the record's owner,
 *   `collection` the record type (NSID), `rkey` the record key, `cid` the record's
 *   fingerprint (see recordCid; creates and updates only)
 * @returns {object} - the Jetstream-shaped message
 */
export function buildCommit({
  did: repoDid,
  operation,
  collection,
  rkey: recordKey,
  record,
  cid,
  nowMs = Date.now(),
}) {
  const commit = { operation, collection, rkey: recordKey };
  if (operation !== COMMIT_OPERATIONS.delete) {
    commit.cid = cid;
    commit.record = record;
  }
  return {
    did: repoDid,
    time_us: Math.floor(nowMs) * MICROSECONDS_PER_MILLISECOND,
    kind: COMMIT_KIND,
    commit,
  };
}

/** Loads the record fingerprint code (recordCid.js) the first time a record is saved. */
const loadRecordCidModule = createLazyLoader(() => import("./recordCid.js"));

/**
 * Compute a record's fingerprint (CID), loading the code for it on first use (see
 * recordCid.js for how it is computed).
 * @param {object} record - the record's JSON
 * @returns {Promise<string>} - the CID, e.g. "bafyrei..."
 */
export async function recordCid(record) {
  const { recordCid: computeRecordCid } = await loadRecordCidModule();
  return computeRecordCid(record);
}

/**
 * The demo account id saved in storage, or a new one (saved for next time).
 * @param {Storage|null} storage - where the id is kept (null: not kept)
 * @returns {string} - the demo account's DID
 */
function loadOrCreateDemoDid(storage) {
  const savedDemoDid = storageGet(storage, DEMO_DID_STORAGE_KEY);
  if (savedDemoDid) return savedDemoDid;
  const demoDid = `${DEMO_DID_PREFIX}${randomId(DEMO_DID_RANDOM_LENGTH)}`;
  storageSet(storage, DEMO_DID_STORAGE_KEY, demoDid);
  return demoDid;
}

/**
 * A function that posts one record change as a Jetstream-shaped commit.
 * @param {{postDevRecord(commit: object): Promise<unknown>}} api - the backend client
 * @param {string} demoDid - the demo account that owns every record
 * @returns {(operation: string, collection: string, recordKey: string,
 *   record?: object) => Promise<{uri: string, cid: string|undefined}>} - sends the
 *   change and returns the record's address and fingerprint (none for a delete)
 */
function createCommitSender(api, demoDid) {
  return async (operation, collection, recordKey, record) => {
    const isDelete = operation === COMMIT_OPERATIONS.delete;
    const jetstreamCommit = buildCommit({
      did: demoDid,
      operation,
      collection,
      rkey: recordKey,
      record,
      cid: isDelete ? undefined : await recordCid(record),
    });
    await api.postDevRecord(jetstreamCommit);
    return {
      uri: buildAtUri(demoDid, collection, recordKey),
      cid: jetstreamCommit.commit.cid,
    };
  };
}

/**
 * Create the demo-mode writer.
 * @param {{api: {postDevRecord(commit: object): Promise<unknown>},
 *   storage?: Storage|null}} options - the backend client, and where the demo account
 *   id is kept (default: localStorage)
 * @returns {{kind: string, did: string, handle: string, loggedIn: boolean,
 *   createEvent(record: object): Promise<{uri: string, cid: string}>,
 *   updateEvent(recordKey: string, record: object): Promise<{uri: string, cid: string}>,
 *   deleteEvent(recordKey: string): Promise<{uri: string}>,
 *   createGroup(record: object): Promise<{uri: string, cid: string}>,
 *   createListener(eventUri: string, hashtag: string):
 *     Promise<{uri: string, cid: string}>}} - the writer
 * @throws {TypeError} when api has no postDevRecord function
 */
export function createDevWriter({ api, storage = getStorage("localStorage") }) {
  if (typeof api?.postDevRecord !== "function")
    throw new TypeError("createDevWriter needs api.postDevRecord()");
  const demoDid = loadOrCreateDemoDid(storage);
  const sendCommit = createCommitSender(api, demoDid);
  const eventRecord = (record) => ({ ...record, $type: EVENT_NSID });
  return {
    kind: DEV_WRITER_KIND,
    did: demoDid,
    handle: DEMO_HANDLE,
    loggedIn: false,
    createEvent: (record) =>
      sendCommit(
        COMMIT_OPERATIONS.create,
        EVENT_NSID,
        generateTimestampRecordKey(),
        eventRecord(record),
      ),
    updateEvent: (recordKey, record) =>
      sendCommit(
        COMMIT_OPERATIONS.update,
        EVENT_NSID,
        recordKey,
        eventRecord(record),
      ),
    deleteEvent: (recordKey) =>
      sendCommit(COMMIT_OPERATIONS.delete, EVENT_NSID, recordKey),
    createGroup: (record) =>
      sendCommit(
        COMMIT_OPERATIONS.create,
        GROUP_NSID,
        generateTimestampRecordKey(),
        { ...record, $type: GROUP_NSID },
      ),
    createListener: (eventUri, hashtag) =>
      sendCommit(
        COMMIT_OPERATIONS.create,
        LISTENER_NSID,
        generateTimestampRecordKey(),
        buildListenerRecord(eventUri, hashtag),
      ),
  };
}
