/**
 * Event subscriptions (#19): "notify me when this event changes".
 *
 * On the AT Protocol network each user's data lives in their own account, stored on a
 * server they choose (their "PDS"). So a subscription is not a row in our database: it
 * is an app.communitymap.subscription record (a small JSON document) saved in the
 * subscriber's own account. Subscribing saves one (createRecord), unsubscribing deletes
 * it (deleteRecord), and the list is read back with com.atproto.repo.listRecords.
 * Because the records live in the user's account, subscriptions survive reloads and
 * follow the user to other devices and apps. Like every AT Protocol record, they are
 * public. Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 *
 * The backend's indexer reads the same records from the network (Jetstream), so it
 * knows to notify this account (by its DID) when a subscribed event changes; see
 * notifications.js. Records that break the schema (lexicon), e.g. written by another
 * app, are ignored here and by the indexer. The schema check (validateSubscription)
 * needs the lexicon validator (about 90 KB), so it is loaded the first time it is
 * needed, which is only once someone is logged in.
 * @module subscriptions
 */
import { isEnded } from "./events/eventStatus.js";
import { isPlainObject } from "./lexicon/eventView.js";
import { buildSubscriptionRecord } from "./lexicon/subscriptionSchema.js";
import { parseAtUri } from "./records/recordIdentifiers.js";
import { createLazyLoader } from "./util.js";

/**
 * @typedef {(record: unknown) => ({ok: true}|{ok: false,
 *   errors: import('./lexicon/registry.js').ValidationIssue[]})} SubscriptionValidator
 */

/** Loads lexicon/validateSubscription.js on first use (see the module comment). */
const loadValidateSubscriptionModule = createLazyLoader(
  () => import("./lexicon/validateSubscription.js"),
);

/**
 * Load the subscription record check on demand.
 * @returns {Promise<SubscriptionValidator>} - validateSubscription
 */
export async function loadSubscriptionValidator() {
  const { validateSubscription } = await loadValidateSubscriptionModule();
  return validateSubscription;
}

/** Why a subscribe / unsubscribe request was refused before reaching the user's PDS. */
export const SUBSCRIPTION_ERROR = Object.freeze({
  loginRequired: "login-required",
  eventEnded: "event-ended",
  invalidEvent: "invalid-event",
});

/** Error with a SUBSCRIPTION_ERROR `code`, so the UI can pick the right message. */
export class SubscriptionError extends Error {
  /**
   * Create the error.
   * @param {string} code - one of SUBSCRIPTION_ERROR
   * @param {string} message - what went wrong, for the user
   * @param {import('./lexicon/registry.js').ValidationIssue[]} [issues] - the schema
   *   problems, when the record failed validation
   */
  constructor(code, message, issues = []) {
    super(message);
    this.name = "SubscriptionError";
    this.code = code;
    this.issues = issues;
  }
}

/**
 * The part of the account writer (it saves records in the user's account, on their PDS)
 * this module needs. Every LoginMethod (src/login/) implements it.
 * @typedef {object} SubscriptionRepo
 * @property {string} did the logged-in user's permanent account id (DID)
 * @property {() => Promise<import('./records/accountWriter.js').ListedRecord[]>} listSubscriptions
 * @property {(record: object) => Promise<{uri: string, cid: string}>} createSubscription
 * @property {(recordKey: string) => Promise<unknown>} deleteSubscription
 */

/**
 * Pure: turn listed subscription records into eventUri → [subscription record keys].
 * An event can have several records (e.g. subscribed from two tabs at once); all are
 * kept so unsubscribing removes every one. Invalid records are counted, not kept.
 * @param {unknown} listed the subscription records read back from the user's account
 *   (com.atproto.repo.listRecords entries)
 * @param {SubscriptionValidator} validateSubscription - checks one record's schema
 * @returns {{recordKeysByEvent: Map<string, string[]>, skippedCount: number}} - the
 *   record keys of each subscribed event, and how many invalid records were skipped
 */
export function indexSubscriptionRecords(listed, validateSubscription) {
  const recordKeysByEvent = new Map();
  let skippedCount = 0;
  for (const entry of Array.isArray(listed) ? listed : []) {
    const recordKey = parseAtUri(entry?.uri)?.recordKey;
    if (!recordKey || !validateSubscription(entry.value).ok) {
      skippedCount++;
      continue;
    }
    const eventUri = entry.value.subject.uri;
    recordKeysByEvent.set(eventUri, [
      ...(recordKeysByEvent.get(eventUri) ?? []),
      recordKey,
    ]);
  }
  return { recordKeysByEvent, skippedCount };
}

/**
 * Check an event can be subscribed to and build its validated record.
 * @param {unknown} event EventView
 * @param {Date} now - the current time (the record's createdAt)
 * @param {SubscriptionValidator} validateSubscription - checks the record's schema
 * @returns {object} app.communitymap.subscription record
 * @throws {SubscriptionError} eventEnded or invalidEvent
 */
function subscriptionRecordFor(event, now, validateSubscription) {
  if (!isPlainObject(event))
    throw new SubscriptionError(
      SUBSCRIPTION_ERROR.invalidEvent,
      "That event could not be found.",
    );
  if (isEnded(event, now))
    throw new SubscriptionError(
      SUBSCRIPTION_ERROR.eventEnded,
      "This event has ended, so it can't be subscribed to.",
    );
  const record = buildSubscriptionRecord(event, now.toISOString());
  const result = validateSubscription(record);
  if (!result.ok)
    throw new SubscriptionError(
      SUBSCRIPTION_ERROR.invalidEvent,
      "This event can't be subscribed to right now.",
      result.errors,
    );
  return record;
}

/**
 * Create the subscription store.
 * @param {{getRepo: () => SubscriptionRepo|null, onChange?: (subscribed: Set<string>) => void,
 *   now?: () => Date, loadValidator?: () => Promise<SubscriptionValidator>}} deps
 *   `getRepo` returns the logged-in account writer, or null when logged out;
 *   `loadValidator` gives the record check (default: loaded on first use)
 * @returns {{load(): Promise<void>, subscribe(event: object): Promise<boolean>,
 *   unsubscribe(uri: string): Promise<boolean>, toggle(event: object): Promise<boolean>,
 *   clear(): void, has(uri: string): boolean, readonly subscribed: Set<string>,
 *   readonly ownerDid: string|null}} - the subscription store
 */
export function createSubscriptions({
  getRepo,
  onChange = () => {},
  now = () => new Date(),
  loadValidator = loadSubscriptionValidator,
}) {
  let recordKeysByEvent = new Map();
  let ownerDid = null;
  let loadSequence = 0;
  const pending = new Set(); // event URIs with a request in flight

  const changed = () => onChange(new Set(recordKeysByEvent.keys()));

  /**
   * The logged-in account writer, or an error asking the user to log in.
   * @returns {SubscriptionRepo} - the account writer
   * @throws {SubscriptionError} loginRequired while logged out
   */
  function requireRepo() {
    const repo = getRepo();
    if (repo) return repo;
    throw new SubscriptionError(
      SUBSCRIPTION_ERROR.loginRequired,
      "Log in to subscribe to events.",
    );
  }

  /** Replace local state with the logged-in user's records (empty when logged out). */
  async function load() {
    const sequence = ++loadSequence;
    const repo = getRepo();
    const [listed, validateSubscription] = repo
      ? await Promise.all([repo.listSubscriptions(), loadValidator()])
      : [[], null];
    if (sequence !== loadSequence) return; // a newer load / clear won
    recordKeysByEvent = repo
      ? indexSubscriptionRecords(listed, validateSubscription).recordKeysByEvent
      : new Map();
    ownerDid = repo?.did ?? null;
    changed();
  }

  /**
   * Subscribe to `event` (no-op when already subscribed).
   * @param {object} event - the EventView to subscribe to
   * @returns {Promise<boolean>} - true (subscribed)
   */
  async function subscribe(event) {
    const repo = requireRepo();
    const uri = event?.uri;
    if (recordKeysByEvent.has(uri) || pending.has(uri)) return true;
    // Marked pending before the first await, so a second click while the record check
    // loads cannot save a second record.
    pending.add(uri);
    try {
      const record = subscriptionRecordFor(event, now(), await loadValidator());
      const created = await repo.createSubscription(record);
      const recordKey = parseAtUri(created?.uri)?.recordKey;
      if (recordKey) recordKeysByEvent.set(uri, [recordKey]);
      else await load(); // created, but the PDS gave no URI: re-list to learn its record key
    } finally {
      pending.delete(uri);
    }
    changed();
    return true;
  }

  /**
   * Delete every subscription record for `uri`.
   * @param {string} uri - the event's AT URI
   * @returns {Promise<boolean>} - false (not subscribed), or the current state while
   *   another request for the same event is in flight
   */
  async function unsubscribe(uri) {
    const repo = requireRepo();
    if (pending.has(uri)) return recordKeysByEvent.has(uri);
    pending.add(uri);
    try {
      for (const recordKey of [...(recordKeysByEvent.get(uri) ?? [])]) {
        await repo.deleteSubscription(recordKey);
        const remainingKeys =
          recordKeysByEvent.get(uri)?.filter((key) => key !== recordKey) ?? [];
        if (remainingKeys.length) recordKeysByEvent.set(uri, remainingKeys);
        else recordKeysByEvent.delete(uri);
      }
    } finally {
      pending.delete(uri);
      changed();
    }
    return false;
  }

  return {
    load,
    subscribe,
    unsubscribe,
    /**
     * Subscribe, or unsubscribe when already subscribed.
     * @param {object} event - the EventView
     * @returns {Promise<boolean>} - the new state (true: subscribed)
     */
    toggle: (event) =>
      recordKeysByEvent.has(event?.uri)
        ? unsubscribe(event.uri)
        : subscribe(event),
    /** Forget everything (on logout); cancels an in-flight load. */
    clear() {
      loadSequence++;
      recordKeysByEvent = new Map();
      ownerDid = null;
      changed();
    },
    has: (uri) => recordKeysByEvent.has(uri),
    get subscribed() {
      return new Set(recordKeysByEvent.keys());
    },
    get ownerDid() {
      return ownerDid;
    },
  };
}
