/**
 * The check of a shown event's record against the app.communitymap.event lexicon (the
 * schema of an event record). The check (lexicon/eventIssues.js) brings the validator
 * (about 90 KB), which the first screen does not need, so it loads the first time an
 * event is shown. The detail pane shows every event first and runs this check after.
 * @module views/detail/eventRecordCheck
 */
import { createLazyLoader } from "../../util.js";

/** Loads the lexicon check the first time an event is shown. */
const loadEventIssueFinder = createLazyLoader(
  () => import("../../lexicon/eventIssues.js"),
);

/**
 * Check an EventView's record against the event lexicon, loading the check on demand.
 * @param {object} event - the EventView shown in the pane
 * @returns {Promise<import('../../lexicon/validateEvent.js').ValidationIssue[]>} - the
 *   problems found (empty when the record matches the lexicon)
 */
export async function findEventIssuesOnDemand(event) {
  const { findLexiconIssues } = await loadEventIssueFinder();
  return findLexiconIssues(event);
}

/**
 * Default handler for records that break the lexicon: log them so developers can see
 * which field is wrong, while users still get the best-effort page.
 * @param {string} uri - the event's AT URI
 * @param {import('../../lexicon/validateEvent.js').ValidationIssue[]} issues - what the
 *   record check found wrong
 * @returns {void} - nothing; the issues are logged
 */
export const warnInvalidRecord = (uri, issues) =>
  console.warn(`Event ${uri} does not match the lexicon:`, issues);

/**
 * Run the record check for one event and report any problems found. When the check
 * cannot load (offline before it was cached), nothing is reported and null comes back,
 * so the caller leaves the event unmarked.
 * @param {object} event - the EventView shown
 * @param {{findEventIssues: (event: object) =>
 *   Promise<import('../../lexicon/validateEvent.js').ValidationIssue[]>,
 *   onInvalidRecord: (uri: string,
 *   issues: import('../../lexicon/validateEvent.js').ValidationIssue[]) => void}}
 *   recordCheckers - runs the check; receives the problems of a record that breaks it
 * @returns {Promise<import('../../lexicon/validateEvent.js').ValidationIssue[]|null>} -
 *   the problems found (empty when valid), or null when the check could not run
 */
export async function checkEventRecord(
  event,
  { findEventIssues, onInvalidRecord },
) {
  let issues;
  try {
    issues = await findEventIssues(event);
  } catch {
    return null;
  }
  if (!Array.isArray(issues)) return null;
  if (issues.length) onInvalidRecord(event.uri, issues);
  return issues;
}
