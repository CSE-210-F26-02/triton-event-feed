/**
 * The record writer for a logged-in account: saving, replacing, deleting and listing
 * this app's records (events, groups, listeners, subscriptions) in the user's own AT
 * Protocol account. Its demo-mode twin, which needs no account, is devWriter.js;
 * writers.js picks between the two.
 *
 * On the AT Protocol network each user's data lives in their own account (a "repo")
 * on a server they choose (their "PDS"). Every write is an XRPC request, an HTTP call to
 * `<PDS>/xrpc/<method name>`, such as com.atproto.repo.createRecord. Login methods
 * differ only in how they send those requests:
 *   - AppPasswordLogin sends writes through its @atproto/lex-password-session session,
 *     which adds the Bearer token and refreshes it;
 *   - OAuthLogin lets the OAuth session sign every request (DPoP) and refresh its tokens.
 * recordWriterFor(account) wraps any logged-in account (a LoginMethod from src/login/)
 * in the same record operations, using only its `postXrpc` / `getXrpc` transport, so
 * the login code never needs to know which records this app stores.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records/accountWriter
 */
import { NOT_LOGGED_IN_MESSAGE } from "../accountErrors.js";
import { EVENT_NSID } from "../lexicon/eventSchema.js";
import { GROUP_NSID } from "../lexicon/groupSchema.js";
import { LISTENER_NSID } from "../lexicon/listenerSchema.js";
import { SUBSCRIPTION_NSID } from "../lexicon/subscriptionSchema.js";
import { buildListenerRecord } from "./listenerRecord.js";
import { buildAtUri } from "./recordIdentifiers.js";

/** Records requested per com.atproto.repo.listRecords page (the XRPC maximum). */
export const LIST_RECORDS_PAGE_LIMIT = 100;

/**
 * Safety cap on listRecords pages (100 × 50 = 5000 records), so a PDS that keeps
 * returning cursors cannot keep the client looping forever.
 */
export const LIST_RECORDS_MAX_PAGES = 50;

/** XRPC method names (NSIDs) of the record operations. */
const XRPC_METHODS = Object.freeze({
  createRecord: "com.atproto.repo.createRecord",
  putRecord: "com.atproto.repo.putRecord",
  deleteRecord: "com.atproto.repo.deleteRecord",
  listRecords: "com.atproto.repo.listRecords",
});

/** The functions createRecordOperations needs from its transport. */
const TRANSPORT_FUNCTION_NAMES = Object.freeze([
  "getAccountDid",
  "postXrpc",
  "getXrpc",
]);

/** The functions recordWriterFor needs from a logged-in account. */
const ACCOUNT_TRANSPORT_FUNCTION_NAMES = Object.freeze(["postXrpc", "getXrpc"]);

/**
 * @typedef {{uri: string, cid: string, value: object}} ListedRecord
 * One record read back from a user's account (an entry of com.atproto.repo.listRecords):
 * its address (AT URI, at://<DID>/<record type>/<record key>), a fingerprint of this
 * version of it (CID), and its JSON content.
 */

/**
 * How a writer sends XRPC requests to the logged-in user's PDS.
 * @typedef {object} XrpcTransport
 * @property {() => string|null} getAccountDid the logged-in account's permanent id
 *   (DID), or null while logged out
 * @property {(xrpcMethod: string, body: object) => Promise<object>} postXrpc send a
 *   logged-in POST (a write) and return the decoded JSON reply
 * @property {(xrpcMethod: string, params: URLSearchParams) => Promise<object>} getXrpc
 *   send a GET (a read) and return the decoded JSON reply
 */

/**
 * The record operations of one writer.
 * @typedef {object} RecordOperations
 * @property {(record: object) => Promise<{uri: string, cid: string}>} createEvent
 * @property {(recordKey: string, record: object) => Promise<{uri: string, cid: string}>}
 *   updateEvent
 * @property {(recordKey: string) => Promise<{uri: string}>} deleteEvent
 * @property {(record: object) => Promise<{uri: string, cid: string}>} createGroup
 * @property {(eventUri: string, hashtag: string) => Promise<{uri: string, cid: string}>}
 *   createListener
 * @property {(record: object) => Promise<{uri: string, cid: string}>} createSubscription
 * @property {(recordKey: string) => Promise<{uri: string}>} deleteSubscription
 * @property {() => Promise<ListedRecord[]>} listSubscriptions
 */

/**
 * Check that an object has every named function.
 * @param {unknown} candidate - the transport or account to check (untrusted shape)
 * @param {readonly string[]} functionNames - the functions it must have
 * @param {string} description - how the error names it, e.g. "createRecordOperations
 *   needs transport"
 * @returns {void} - nothing; throws when a function is missing
 * @throws {TypeError} naming the first missing function
 */
function assertHasFunctions(candidate, functionNames, description) {
  for (const functionName of functionNames)
    if (typeof candidate?.[functionName] !== "function")
      throw new TypeError(`${description}.${functionName}()`);
}

/**
 * The logged-in account's DID, or an error while nobody is logged in.
 * @param {XrpcTransport} transport - the writer's transport
 * @returns {string} - the logged-in account's DID
 * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out
 */
function requireAccountDid(transport) {
  const accountDid = transport.getAccountDid();
  if (!accountDid) throw new Error(NOT_LOGGED_IN_MESSAGE);
  return accountDid;
}

/**
 * A copy of a record stamped with its record type, whatever $type it came with.
 * @param {object} record - the record's content
 * @param {string} collection - the record type (NSID)
 * @returns {object} - the record with `$type` set to the collection
 */
const withRecordType = (record, collection) => ({
  ...record,
  $type: collection,
});

/**
 * Save a new record of one type in the user's account.
 * @param {XrpcTransport} transport - the writer's transport
 * @param {string} collection - record type (NSID)
 * @param {object} record - the record's content, including its $type
 * @returns {Promise<{uri: string, cid: string}>} - the new record's address and version
 *   fingerprint
 */
async function createRecord(transport, collection, record) {
  return transport.postXrpc(XRPC_METHODS.createRecord, {
    repo: requireAccountDid(transport),
    collection,
    record,
  });
}

/**
 * Replace one record in the user's account with a new version.
 * @param {XrpcTransport} transport - the writer's transport
 * @param {string} collection - record type (NSID)
 * @param {string} recordKey - the record's key (the last part of its AT URI)
 * @param {object} record - the new content, including its $type
 * @returns {Promise<{uri: string, cid: string}>} - its address and new fingerprint
 */
async function putRecord(transport, collection, recordKey, record) {
  return transport.postXrpc(XRPC_METHODS.putRecord, {
    repo: requireAccountDid(transport),
    collection,
    rkey: recordKey,
    record,
  });
}

/**
 * Delete one record from the user's account.
 * @param {XrpcTransport} transport - the writer's transport
 * @param {string} collection - record type (NSID)
 * @param {string} recordKey - the record's key (the last part of its AT URI)
 * @returns {Promise<{uri: string}>} - the deleted record's address
 */
async function deleteRecord(transport, collection, recordKey) {
  await transport.postXrpc(XRPC_METHODS.deleteRecord, {
    repo: requireAccountDid(transport),
    collection,
    rkey: recordKey,
  });
  return {
    uri: buildAtUri(requireAccountDid(transport), collection, recordKey),
  };
}

/**
 * The query parameters of one com.atproto.repo.listRecords page.
 * @param {string} repo - the DID of the account to list
 * @param {string} collection - record type (NSID)
 * @param {string|undefined} cursor - where the previous page ended (none for the first)
 * @returns {URLSearchParams} - the parameters to send
 */
export function listRecordsPageParameters(repo, collection, cursor) {
  const pageParameters = new URLSearchParams({
    repo,
    collection,
    limit: String(LIST_RECORDS_PAGE_LIMIT),
  });
  if (cursor) pageParameters.set("cursor", cursor);
  return pageParameters;
}

/**
 * Every record of one type in the logged-in user's account, following page cursors.
 * Stops at a missing or repeated cursor, or after LIST_RECORDS_MAX_PAGES pages.
 * @param {XrpcTransport} transport - the writer's transport
 * @param {string} collection - record type (NSID)
 * @returns {Promise<ListedRecord[]>} - every record found, in the order listed
 */
async function listAllRecords(transport, collection) {
  const repo = requireAccountDid(transport);
  const records = [];
  const seenCursors = new Set();
  let cursor;
  // A counted loop on purpose: it caps how many pages one listing may fetch.
  for (let pageNumber = 0; pageNumber < LIST_RECORDS_MAX_PAGES; pageNumber++) {
    const listedPage = await transport.getXrpc(
      XRPC_METHODS.listRecords,
      listRecordsPageParameters(repo, collection, cursor),
    );
    if (Array.isArray(listedPage.records)) records.push(...listedPage.records);
    cursor =
      typeof listedPage.cursor === "string" ? listedPage.cursor : undefined;
    if (!cursor || seenCursors.has(cursor)) break;
    seenCursors.add(cursor);
  }
  return records;
}

/**
 * The event operations: a host saves, replaces and deletes their own events.
 * @param {XrpcTransport} transport - the writer's transport
 * @returns {Pick<RecordOperations, "createEvent"|"updateEvent"|"deleteEvent">} - the
 *   event operations
 */
function eventRecordOperations(transport) {
  return {
    createEvent: (record) =>
      createRecord(transport, EVENT_NSID, withRecordType(record, EVENT_NSID)),
    updateEvent: (recordKey, record) =>
      putRecord(
        transport,
        EVENT_NSID,
        recordKey,
        withRecordType(record, EVENT_NSID),
      ),
    deleteEvent: (recordKey) => deleteRecord(transport, EVENT_NSID, recordKey),
  };
}

/**
 * The group operation (#17): a host creates a group (such as a campus club) that their
 * events can then point at. Validate a record with validateGroup before saving it: the
 * PDS does not know our lexicon.
 * @param {XrpcTransport} transport - the writer's transport
 * @returns {Pick<RecordOperations, "createGroup">} - the group operation
 */
function groupRecordOperations(transport) {
  return {
    createGroup: (record) =>
      createRecord(transport, GROUP_NSID, withRecordType(record, GROUP_NSID)),
  };
}

/**
 * The listener operation: "when I post on Bluesky with this hashtag, show the post as
 * an announcement on my event".
 * @param {XrpcTransport} transport - the writer's transport
 * @returns {Pick<RecordOperations, "createListener">} - the listener operation
 */
function listenerRecordOperations(transport) {
  return {
    createListener: async (eventUri, hashtag) =>
      createRecord(
        transport,
        LISTENER_NSID,
        buildListenerRecord(eventUri, hashtag),
      ),
  };
}

/**
 * The subscription operations ("notify me about this event", #19). Validate a record
 * with validateSubscription before saving it: the PDS does not know our lexicon.
 * Listed records come back unvalidated.
 * @param {XrpcTransport} transport - the writer's transport
 * @returns {Pick<RecordOperations,
 *   "createSubscription"|"deleteSubscription"|"listSubscriptions">} - the subscription
 *   operations
 */
function subscriptionRecordOperations(transport) {
  return {
    createSubscription: (record) =>
      createRecord(
        transport,
        SUBSCRIPTION_NSID,
        withRecordType(record, SUBSCRIPTION_NSID),
      ),
    deleteSubscription: (recordKey) =>
      deleteRecord(transport, SUBSCRIPTION_NSID, recordKey),
    listSubscriptions: () => listAllRecords(transport, SUBSCRIPTION_NSID),
  };
}

/**
 * Build the record operations for one writer. The transport's functions are captured
 * now, so changing the transport object later does not change the writer.
 * @param {XrpcTransport} transport - how this writer reaches the user's PDS
 * @returns {RecordOperations} - the record operations, each sent through the transport
 * @throws {TypeError} when a transport function is missing
 */
export function createRecordOperations(transport) {
  assertHasFunctions(
    transport,
    TRANSPORT_FUNCTION_NAMES,
    "createRecordOperations needs transport",
  );
  const { getAccountDid, postXrpc, getXrpc } = transport;
  const capturedTransport = Object.freeze({ getAccountDid, postXrpc, getXrpc });
  return {
    ...eventRecordOperations(capturedTransport),
    ...groupRecordOperations(capturedTransport),
    ...listenerRecordOperations(capturedTransport),
    ...subscriptionRecordOperations(capturedTransport),
  };
}

/**
 * A logged-in account as seen by the record operations: who it is and how to reach
 * its PDS. Every LoginMethod (src/login/) is one.
 * @typedef {object} XrpcAccount
 * @property {string|null} did - the account's permanent id, or null while logged out
 * @property {string|null} handle - the account's username, when known
 * @property {(xrpcMethod: string, body: object) => Promise<object>} postXrpc - sends a
 *   logged-in write
 * @property {(xrpcMethod: string, params: URLSearchParams) => Promise<object>} getXrpc -
 *   sends a read
 */

/** One record writer per account, so repeated calls return the same object. */
const recordWritersByAccount = new WeakMap();

/**
 * Build a new record writer for one account (see recordWriterFor).
 * @param {XrpcAccount} account - a logged-in login method
 * @returns {RecordOperations & {readonly did: string|null,
 *   readonly handle: string|null}} - the frozen writer
 */
function buildAccountRecordWriter(account) {
  const operations = createRecordOperations({
    getAccountDid: () => account.did,
    postXrpc: (xrpcMethod, body) => account.postXrpc(xrpcMethod, body),
    getXrpc: (xrpcMethod, params) => account.getXrpc(xrpcMethod, params),
  });
  return Object.freeze({
    get did() {
      return account.did;
    },
    get handle() {
      return account.handle;
    },
    ...operations,
  });
}

/**
 * The record writer for one account: its identity (did, handle) plus the record
 * operations, sent through the account's own transport.
 * @param {XrpcAccount|null} account - a login method, or null when logged out
 * @returns {(RecordOperations &
 *   {readonly did: string|null, readonly handle: string|null})|null} - the writer
 *   (the same object every time for one account), or null for no account
 * @throws {TypeError} when the account has no postXrpc / getXrpc
 */
export function recordWriterFor(account) {
  if (!account) return null;
  const existingWriter = recordWritersByAccount.get(account);
  if (existingWriter) return existingWriter;
  assertHasFunctions(
    account,
    ACCOUNT_TRANSPORT_FUNCTION_NAMES,
    "recordWriterFor needs account",
  );
  const writer = buildAccountRecordWriter(account);
  recordWritersByAccount.set(account, writer);
  return writer;
}
