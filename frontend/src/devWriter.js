/**
 * "Demo mode" writer: same interface as the atproto writer, but needs no account.
 *
 * Normally a host's event is saved in their own AT Protocol account, and the backend
 * hears about it from Jetstream, the live feed of every record change ("commit") on the
 * network. In demo mode this writer skips both: it builds a message shaped exactly like
 * a Jetstream commit and posts it to POST /api/dev/records, which feeds it to the backend
 * as if it came from the network. The fake author is a made-up account id (DID) saved
 * in localStorage. Each record gets the real fingerprint (CID) a PDS would give it
 * (recordCid.js, loaded on the first save), so records that point at it, like
 * subscriptions, validate exactly as they would on the real network.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module devWriter
 */
import { generateTimestampRecordKey } from "./recordKeys.js";
import { buildAtUri } from "./atUri.js";
import { EVENT_NSID } from "./lexicon/eventSchema.js";
import { LISTENER_NSID } from "./lexicon/listenerSchema.js";
import { buildListenerRecord } from "./records.js";
import {
  createLazyLoader,
  getStorage,
  randomId,
  storageGet,
  storageSet,
} from "./util.js";

const DEMO_DID_STORAGE_KEY = "cm:demo-did";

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
  if (operation !== "delete") {
    commit.cid = cid;
    commit.record = record;
  }
  return {
    did: repoDid,
    time_us: Math.floor(nowMs) * 1000,
    kind: "commit",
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
 * @param {{api: {postDevRecord(commit: object): Promise<any>}, storage?: Storage|null}} options
 */
export function createDevWriter({ api, storage = getStorage("localStorage") }) {
  let demoDid = storageGet(storage, DEMO_DID_STORAGE_KEY);
  if (!demoDid) {
    demoDid = `did:plc:demo-${randomId(12)}`;
    storageSet(storage, DEMO_DID_STORAGE_KEY, demoDid);
  }

  async function commit(operation, collection, recordKey, record) {
    const jetstreamCommit = buildCommit({
      did: demoDid,
      operation,
      collection,
      rkey: recordKey,
      record,
      cid: operation === "delete" ? undefined : await recordCid(record),
    });
    await api.postDevRecord(jetstreamCommit);
    return {
      uri: buildAtUri(demoDid, collection, recordKey),
      cid: jetstreamCommit.commit.cid,
    };
  }

  return {
    kind: "dev",
    did: demoDid,
    handle: "demo",
    loggedIn: false,
    /** @param {object} record @returns {Promise<{uri: string, cid: string}>} */
    createEvent: (record) =>
      commit("create", EVENT_NSID, generateTimestampRecordKey(), {
        ...record,
        $type: EVENT_NSID,
      }),
    /** @param {string} recordKey @param {object} record */
    updateEvent: (recordKey, record) =>
      commit("update", EVENT_NSID, recordKey, { ...record, $type: EVENT_NSID }),
    /** @param {string} recordKey */
    deleteEvent: (recordKey) => commit("delete", EVENT_NSID, recordKey),
    /** @param {string} eventUri @param {string} hashtag */
    createListener: (eventUri, hashtag) =>
      commit(
        "create",
        LISTENER_NSID,
        generateTimestampRecordKey(),
        buildListenerRecord(eventUri, hashtag),
      ),
  };
}
