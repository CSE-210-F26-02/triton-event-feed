/**
 * The app.communitymap.subscription records in a user's own account: building a valid
 * one for an event, and reading the listed ones back into "which events, which record
 * keys". Records that break the schema (lexicon), e.g. written by another app, are
 * ignored here and by the backend's indexer.
 *
 * The schema check (validateSubscription) needs the lexicon validator (about 90 KB), so
 * it is loaded the first time it is needed, which is only once someone is logged in.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module subscriptions/subscriptionRecords
 */
import { isEnded } from "../events/eventStatus.js";
import { isPlainObject } from "../lexicon/eventView.js";
import { buildSubscriptionRecord } from "../lexicon/subscriptionSchema.js";
import { parseAtUri } from "../records/recordIdentifiers.js";
import { createLazyLoader } from "../util.js";
import { SUBSCRIPTION_ERROR, SubscriptionError } from "./subscriptionErrors.js";

/**
 * @typedef {(record: unknown) => ({ok: true}|{ok: false,
 *   errors: import('../lexicon/registry.js').ValidationIssue[]})} SubscriptionValidator
 */

/** Shown when the event to subscribe to is not an event at all. */
const EVENT_NOT_FOUND_MESSAGE = "That event could not be found.";
/** Shown when the event already ended. */
const EVENT_ENDED_MESSAGE =
  "This event has ended, so it can't be subscribed to.";
/** Shown when the built record fails the schema check. */
const RECORD_INVALID_MESSAGE = "This event can't be subscribed to right now.";

/** Loads lexicon/validateSubscription.js on first use (see the module comment). */
const loadValidateSubscriptionModule = createLazyLoader(
  () => import("../lexicon/validateSubscription.js"),
);

/**
 * Load the subscription record check on demand.
 * @returns {Promise<SubscriptionValidator>} - validateSubscription
 */
export async function loadSubscriptionValidator() {
  const { validateSubscription } = await loadValidateSubscriptionModule();
  return validateSubscription;
}

/**
 * Pure: turn listed subscription records into eventUri → [subscription record keys].
 * An event can have several records (e.g. subscribed from two tabs at once); all are
 * kept so unsubscribing removes every one. Invalid records are counted, not kept.
 * @param {unknown} listed - the subscription records read back from the user's account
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
 * @param {unknown} event - the EventView to subscribe to
 * @param {Date} now - the current time (the record's createdAt)
 * @param {SubscriptionValidator} validateSubscription - checks the record's schema
 * @returns {object} - the app.communitymap.subscription record
 * @throws {SubscriptionError} eventEnded or invalidEvent
 */
export function subscriptionRecordFor(event, now, validateSubscription) {
  if (!isPlainObject(event))
    throw new SubscriptionError(
      SUBSCRIPTION_ERROR.invalidEvent,
      EVENT_NOT_FOUND_MESSAGE,
    );
  if (isEnded(event, now))
    throw new SubscriptionError(
      SUBSCRIPTION_ERROR.eventEnded,
      EVENT_ENDED_MESSAGE,
    );
  const record = buildSubscriptionRecord(event, now.toISOString());
  const result = validateSubscription(record);
  if (!result.ok)
    throw new SubscriptionError(
      SUBSCRIPTION_ERROR.invalidEvent,
      RECORD_INVALID_MESSAGE,
      result.errors,
    );
  return record;
}

/**
 * The record key of a record the PDS just created.
 * @param {unknown} created - createRecord's reply ({uri, cid})
 * @returns {string|null} - the record key, or null when the reply has no usable URI
 */
export const createdRecordKey = (created) =>
  parseAtUri(created?.uri)?.recordKey ?? null;
