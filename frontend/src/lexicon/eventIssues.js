/**
 * Checking an EventView's record against the event lexicon, for the detail view's
 * "this record may be missing or incorrect" notice.
 *
 * This needs the validator (validateEvent.js: @atproto/lexicon and zod, about 90 KB),
 * so it is its own module: the detail view loads it with import() after showing an
 * event (see loadEventIssueFinder), and the page's first download stays small.
 * @module lexicon/eventIssues
 */
import { extractEventRecord } from "./eventView.js";
import { validateEvent } from "./validateEvent.js";

/**
 * @typedef {import('./validateEvent.js').ValidationIssue} ValidationIssue
 */

/** Issue reported when the value handed to this module is not an object at all. */
const NOT_AN_OBJECT_ISSUE = Object.freeze({
  path: "",
  message: "Event must be an object",
});

/**
 * Validate the lexicon record inside an EventView.
 * @param {unknown} eventView - an EventView from the AppView (untrusted)
 * @returns {ValidationIssue[]} - empty when the record matches the lexicon
 */
export function findLexiconIssues(eventView) {
  const record = extractEventRecord(eventView);
  if (!record) return [{ ...NOT_AN_OBJECT_ISSUE }];
  const result = validateEvent(record);
  return result.ok ? [] : result.errors;
}
