/**
 * The record operations every login method shares: saving, replacing, deleting and
 * listing this app's records (events, listeners, subscriptions) in the logged-in user's
 * own AT Protocol account.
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
 * @module repoRecords
 */
import { SUBSCRIPTION_NSID } from "./lexicon/subscriptionSchema.js";
import { buildAtUri } from "./atUri.js";
import { EVENT_NSID } from "./lexicon/eventSchema.js";
import { LISTENER_NSID } from "./lexicon/listenerSchema.js";
import { buildListenerRecord } from "./records.js";
import { NOT_LOGGED_IN_MESSAGE } from "./login/loginMethod.js";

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
 * Build the record operations for one writer.
 * @param {XrpcTransport} transport - how this writer reaches the user's PDS
 * @returns {{createEvent(record: object): Promise<{uri: string, cid: string}>,
 *   updateEvent(recordKey: string, record: object): Promise<{uri: string, cid: string}>,
 *   deleteEvent(recordKey: string): Promise<{uri: string}>,
 *   createListener(eventUri: string, hashtag: string): Promise<{uri: string, cid: string}>,
 *   createSubscription(record: object): Promise<{uri: string, cid: string}>,
 *   deleteSubscription(recordKey: string): Promise<{uri: string}>,
 *   listSubscriptions(): Promise<ListedRecord[]>}} - the record operations, each sent
 *   through the transport
 * @throws {TypeError} when a transport function is missing
 */
export function createRecordOperations(transport) {
  assertTransport(transport);
  const { getAccountDid, postXrpc, getXrpc } = transport;

  /**
   * The logged-in account's DID, or an error while nobody is logged in.
   * @returns {string} - the logged-in account's DID
   * @throws {Error} NOT_LOGGED_IN_MESSAGE while logged out
   */
  function requireAccountDid() {
    const accountDid = getAccountDid();
    if (!accountDid) throw new Error(NOT_LOGGED_IN_MESSAGE);
    return accountDid;
  }

  /**
   * The address (AT URI) of one of the logged-in user's records.
   * @param {string} collection record type (NSID), e.g. "app.communitymap.event"
   * @param {string} recordKey the record's name within that type, like a file name
   * @returns {string} at://<their DID>/<record type>/<record key>
   */
  const recordUri = (collection, recordKey) =>
    buildAtUri(requireAccountDid(), collection, recordKey);

  /**
   * Save a new record of one type in the user's account.
   * @param {string} collection record type (NSID)
   * @param {object} record the record's content, including its $type
   * @returns {Promise<{uri: string, cid: string}>} the new record's address and
   *   version fingerprint
   */
  const createRecord = async (collection, record) =>
    postXrpc(XRPC_METHODS.createRecord, {
      repo: requireAccountDid(),
      collection,
      record,
    });

  /**
   * Delete one record from the user's account.
   * @param {string} collection record type (NSID)
   * @param {string} recordKey the record's key (the last part of its AT URI)
   * @returns {Promise<{uri: string}>} the deleted record's address
   */
  async function deleteRecord(collection, recordKey) {
    await postXrpc(XRPC_METHODS.deleteRecord, {
      repo: requireAccountDid(),
      collection,
      rkey: recordKey,
    });
    return { uri: recordUri(collection, recordKey) };
  }

  /**
   * Every record of one type in the logged-in user's account, following page cursors.
   * @param {string} collection - record type (NSID)
   * @returns {Promise<ListedRecord[]>} - every record found, in the order listed
   */
  async function listAllRecords(collection) {
    const repo = requireAccountDid();
    const records = [];
    const seenCursors = new Set();
    let cursor;
    for (let page = 0; page < LIST_RECORDS_MAX_PAGES; page++) {
      const params = new URLSearchParams({
        repo,
        collection,
        limit: String(LIST_RECORDS_PAGE_LIMIT),
      });
      if (cursor) params.set("cursor", cursor);
      const listedPage = await getXrpc(XRPC_METHODS.listRecords, params);
      if (Array.isArray(listedPage.records))
        records.push(...listedPage.records);
      cursor =
        typeof listedPage.cursor === "string" ? listedPage.cursor : undefined;
      if (!cursor || seenCursors.has(cursor)) break;
      seenCursors.add(cursor);
    }
    return records;
  }

  return {
    /**
     * Save a new event in the logged-in host's account.
     * @param {object} record app.communitymap.event record
     * @returns {Promise<{uri: string, cid: string}>} its address and fingerprint
     */
    createEvent: (record) =>
      createRecord(EVENT_NSID, { ...record, $type: EVENT_NSID }),
    /**
     * Replace one of the host's events with a new version.
     * @param {string} recordKey the event record's key (the last part of its AT URI)
     * @param {object} record the new app.communitymap.event record
     * @returns {Promise<{uri: string, cid: string}>} its address and new fingerprint
     */
    updateEvent: async (recordKey, record) =>
      postXrpc(XRPC_METHODS.putRecord, {
        repo: requireAccountDid(),
        collection: EVENT_NSID,
        rkey: recordKey,
        record: { ...record, $type: EVENT_NSID },
      }),
    /**
     * Delete one of the host's events from their account.
     * @param {string} recordKey the event record's key
     * @returns {Promise<{uri: string}>} the deleted record's address
     */
    deleteEvent: (recordKey) => deleteRecord(EVENT_NSID, recordKey),
    /**
     * Save a listener: "when I post on Bluesky with this hashtag, show the post as an
     * announcement on my event".
     * @param {string} eventUri the host's own event (its AT URI)
     * @param {string} hashtag the hashtag to listen for
     * @returns {Promise<{uri: string, cid: string}>} the listener record's address
     */
    createListener: (eventUri, hashtag) =>
      createRecord(LISTENER_NSID, buildListenerRecord(eventUri, hashtag)),
    /**
     * Save a subscription ("notify me about this event", #19). Validate it first with
     * validateSubscription: the PDS does not know our record schema (lexicon).
     * @param {object} record app.communitymap.subscription record
     * @returns {Promise<{uri: string, cid: string}>} the subscription's address
     */
    createSubscription: (record) =>
      createRecord(SUBSCRIPTION_NSID, { ...record, $type: SUBSCRIPTION_NSID }),
    /**
     * Delete one of the user's subscriptions (unsubscribe).
     * @param {string} recordKey the subscription record's key
     * @returns {Promise<{uri: string}>} the deleted record's address
     */
    deleteSubscription: (recordKey) =>
      deleteRecord(SUBSCRIPTION_NSID, recordKey),
    /**
     * Every subscription record in the logged-in user's account, unvalidated.
     * @returns {Promise<ListedRecord[]>} - the subscription records
     */
    listSubscriptions: () => listAllRecords(SUBSCRIPTION_NSID),
  };
}

/**
 * Check that a transport has every function the record operations call.
 * @param {unknown} transport - the transport to check
 * @returns {void} - nothing; throws when a function is missing
 * @throws {TypeError} naming the first missing function
 */
function assertTransport(transport) {
  for (const functionName of ["getAccountDid", "postXrpc", "getXrpc"])
    if (typeof transport?.[functionName] !== "function")
      throw new TypeError(
        `createRecordOperations needs transport.${functionName}()`,
      );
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
 * The record writer for one account: its identity (did, handle) plus the record
 * operations, sent through the account's own transport.
 * @param {XrpcAccount|null} account - a login method, or null when logged out
 * @returns {(ReturnType<typeof createRecordOperations> &
 *   {readonly did: string|null, readonly handle: string|null})|null} - the writer
 *   (the same object every time for one account), or null for no account
 * @throws {TypeError} when the account has no postXrpc / getXrpc
 */
export function recordWriterFor(account) {
  if (!account) return null;
  const existingWriter = recordWritersByAccount.get(account);
  if (existingWriter) return existingWriter;
  for (const functionName of ["postXrpc", "getXrpc"])
    if (typeof account[functionName] !== "function")
      throw new TypeError(`recordWriterFor needs account.${functionName}()`);
  const operations = createRecordOperations({
    getAccountDid: () => account.did,
    postXrpc: (xrpcMethod, body) => account.postXrpc(xrpcMethod, body),
    getXrpc: (xrpcMethod, params) => account.getXrpc(xrpcMethod, params),
  });
  const writer = Object.freeze({
    get did() {
      return account.did;
    },
    get handle() {
      return account.handle;
    },
    ...operations,
  });
  recordWritersByAccount.set(account, writer);
  return writer;
}
