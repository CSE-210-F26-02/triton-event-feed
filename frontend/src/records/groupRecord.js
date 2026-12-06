/**
 * Building and checking app.communitymap.group records (#17).
 *
 * A group is a named collection of events, such as a campus club. It follows
 * lexicons/app/communitymap/group.json (limits in lexicon/groupLimits.js); the
 * backend's twin is backend/lexicon/group.py. The "New group" form builds its record
 * here, and checks what was typed here before saving, with messages a person can act
 * on. The full lexicon check (validateGroup.js) runs after, as a safety net.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records/groupRecord
 */
import { countGraphemes } from "../lexicon/eventSchema.js";
import { GROUP_LIMITS } from "../lexicon/groupLimits.js";
import { GROUP_NSID } from "../lexicon/groupSchema.js";

/** Messages shown next to the group form's fields. */
export const GROUP_FORM_MESSAGES = Object.freeze({
  nameRequired: "Name is required.",
  nameTooLong: `Name is too long (max ${GROUP_LIMITS.nameMaxGraphemes} characters).`,
  descriptionTooLong: `Description is too long (max ${GROUP_LIMITS.descriptionMaxGraphemes} characters).`,
});

/**
 * @typedef {object} GroupFormValues
 * @property {string} name - the group's name as typed
 * @property {string} description - the group's description as typed ("" for none)
 */

/**
 * @typedef {object} GroupRecord
 * @property {"app.communitymap.group"} $type
 * @property {string} name - the group's name, trimmed
 * @property {string} [description] - what the group is about; left out when empty
 * @property {string} createdAt - ISO datetime with timezone
 */

/**
 * Text typed into a form field, trimmed; anything that is not a string counts as "".
 * @param {unknown} value - the field's value (untrusted)
 * @returns {string} - the trimmed text
 */
const trimmedText = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * Build an app.communitymap.group record from the group form's values. Does not
 * validate; call validateGroupForm first and validateGroup (validateGroup.js) on the
 * result before publishing it.
 * @param {Partial<GroupFormValues>} values - what was typed into the form
 * @param {string} [createdAt] - ISO datetime; defaults to now
 * @returns {GroupRecord} - the record to save
 */
export function buildGroupRecord(values, createdAt = new Date().toISOString()) {
  const description = trimmedText(values?.description);
  return {
    $type: GROUP_NSID,
    name: trimmedText(values?.name),
    ...(description ? { description } : {}),
    createdAt,
  };
}

/**
 * Check the group form's values, measured as they will be saved (trimmed) and counted
 * the way the lexicon counts (graphemes).
 * @param {Partial<GroupFormValues>} values - what was typed into the form
 * @returns {Partial<Record<keyof GroupFormValues, string>>} - an error message per
 *   field with a problem; empty when every field is fine
 */
export function validateGroupForm(values) {
  const name = trimmedText(values?.name);
  const description = trimmedText(values?.description);
  const errors = {};
  if (!name) errors.name = GROUP_FORM_MESSAGES.nameRequired;
  else if (countGraphemes(name) > GROUP_LIMITS.nameMaxGraphemes)
    errors.name = GROUP_FORM_MESSAGES.nameTooLong;
  if (countGraphemes(description) > GROUP_LIMITS.descriptionMaxGraphemes)
    errors.description = GROUP_FORM_MESSAGES.descriptionTooLong;
  return errors;
}
