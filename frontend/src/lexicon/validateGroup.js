/**
 * Validator for app.communitymap.group records (#17). The NSID lives in groupSchema.js
 * and the limits in groupLimits.js, which do not load the validator.
 *
 * A group is a named collection of events, such as a campus club. It is saved in its
 * creator's own AT Protocol account (on their PDS), and an event joins it by pointing
 * at it with a strongRef. Its schema, its "lexicon", lives in
 * lexicons/app/communitymap/group.json at the repo root and is read through the shared
 * registry (registry.js), so this can never drift from it.
 *
 * Validation happens in two stages, like validateEvent.js:
 *   1. Lexicon rules (required fields, types, length limits, the createdAt datetime
 *      format) are checked by @atproto/lexicon.
 *   2. A rule the lexicon language can't express is checked by hand: the name must
 *      contain more than whitespace (minLength 1 still allows "   ").
 *
 * The backend's twin is backend/lexicon/group.py (its blank-name rule is
 * check_group_name_is_not_blank in backend/lexicon/extra_rules.py); both run
 * fixtures/group/.
 * @module lexicon/validateGroup
 */
import { GROUP_NSID } from "./groupSchema.js";
import { lexiconIssues } from "./registry.js";

/**
 * @typedef {import('./registry.js').ValidationIssue} ValidationIssue
 */

/**
 * @typedef {{ ok: true } | { ok: false, errors: ValidationIssue[] }} ValidationResult
 */

/** Issue reported when the name is only whitespace (the backend says the same). */
const BLANK_NAME_ISSUE = Object.freeze({
  path: "name",
  message: "name must contain more than spaces",
});

/**
 * Stage 2: the name must contain more than whitespace. Skipped when the name is
 * missing or not a string, because stage 1 already reports that.
 * @param {unknown} record - the group record (untrusted)
 * @returns {ValidationIssue[]} - empty when the name has visible text
 */
function blankNameIssues(record) {
  const name = /** @type {any} */ (record)?.name;
  if (typeof name !== "string") return [];
  return name.trim() === "" ? [{ ...BLANK_NAME_ISSUE }] : [];
}

/**
 * Validates an app.communitymap.group record.
 *
 * @param {unknown} record - the record to check (before saving it with createRecord,
 *   or one read back from a user's account)
 * @returns {ValidationResult} - { ok: true } if valid; otherwise { ok: false, errors }
 *
 * @example
 * const result = validateGroup(record);
 * if (!result.ok) console.log(result.errors[0].message);
 */
export function validateGroup(record) {
  const errors = [
    ...lexiconIssues(GROUP_NSID, record),
    ...(record && typeof record === "object" ? blankNameIssues(record) : []),
  ];
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
