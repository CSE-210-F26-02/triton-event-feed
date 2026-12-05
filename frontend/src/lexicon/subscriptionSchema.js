/**
 * What the app needs to know about app.communitymap.subscription records (#19) without
 * validating them: their record type (NSID) and how to build one.
 *
 * Kept apart from validateSubscription.js, which needs @atproto/lexicon and zod, so
 * modules that only save or list subscriptions (records/accountWriter.js) do not put the
 * validator into the page's first download (see lexicon/eventSchema.js).
 * @module lexicon/subscriptionSchema
 */

/** The record type of a subscription (its NSID). */
export const SUBSCRIPTION_NSID = "app.communitymap.subscription";

/**
 * @typedef {import('./validateEvent.js').StrongRef} StrongRef
 */

/**
 * @typedef {object} SubscriptionRecord
 * @property {"app.communitymap.subscription"} $type
 * @property {StrongRef} subject The app.communitymap.event being followed.
 * @property {string} createdAt ISO datetime with timezone.
 */

/**
 * Build a subscription record for an event. Does not validate; call
 * validateSubscription (validateSubscription.js) on the result before publishing it.
 * @param {{uri?: unknown, cid?: unknown}} event - the EventView being subscribed to
 * @param {string} [createdAt] - ISO datetime; defaults to now
 * @returns {SubscriptionRecord} - the record to save
 */
export function buildSubscriptionRecord(
  event,
  createdAt = new Date().toISOString(),
) {
  return {
    $type: SUBSCRIPTION_NSID,
    subject: { uri: event?.uri, cid: event?.cid },
    createdAt,
  };
}
