/**
 * The size limits of app.communitymap.group records (#17), read from
 * lexicons/app/communitymap/group.json itself, so they can never drift from the schema.
 * The backend reads the same file (backend/lexicon/group.py).
 *
 * Kept apart from groupSchema.js (the NSID, needed at startup): only the "New group"
 * form uses the limits, and it is loaded on first use, so the lexicon document stays
 * out of the page's first download.
 * @module lexicon/groupLimits
 */
import groupLexicon from "../../../lexicons/app/communitymap/group.json";

/** The group lexicon document (lexicons/app/communitymap/group.json). */
export { groupLexicon };

const groupProps = groupLexicon.defs.main.record.properties;

/**
 * Size limits read from the lexicon, for the group form. "Graphemes" are characters as
 * a person sees them (one emoji = 1), counted by countGraphemes in eventSchema.js.
 */
export const GROUP_LIMITS = Object.freeze({
  nameMaxGraphemes: groupProps.name.maxGraphemes,
  descriptionMaxGraphemes: groupProps.description.maxGraphemes,
});
