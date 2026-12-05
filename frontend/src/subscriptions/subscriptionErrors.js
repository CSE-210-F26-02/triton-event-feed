/**
 * Why a subscribe / unsubscribe request was refused before reaching the user's PDS, as
 * an error the UI can turn into the right message (subscriptionController.js).
 * @module subscriptions/subscriptionErrors
 */

/** The reasons, as SubscriptionError `code`s. */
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
   * @param {import('../lexicon/registry.js').ValidationIssue[]} [issues] - the schema
   *   problems, when the record failed validation
   */
  constructor(code, message, issues = []) {
    super(message);
    this.name = "SubscriptionError";
    this.code = code;
    this.issues = issues;
  }
}
