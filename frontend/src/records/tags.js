/**
 * Tags and hashtags as this app stores them.
 *
 * An event record carries tags ("food", "music") and a listener record carries one
 * hashtag; both are typed by people with or without a leading "#" and in any case, and
 * both are stored the same normalized way so they compare equal. This is the one place
 * that rule lives on the frontend; the backend's twin is normalize_tag in
 * backend/models.py. Imports nothing, so any module (including the ?mock stand-ins in
 * src/stubs/) can use it without loading anything else.
 * @module records/tags
 */

/** Leading "#" characters, which a tag may be typed with but is stored without. */
const LEADING_HASH_MARKS = /^#+/;

/** What separates the tags typed into one text field: "food, #music". */
const TAG_LIST_SEPARATOR = ",";

/**
 * Turn a tag or hashtag as someone typed it into the form that is stored and compared:
 * no surrounding spaces, no leading "#", lower case.
 * @param {unknown} rawTag - the tag as typed, e.g. " #FreeFood"
 * @returns {string} - e.g. "freefood" ("" when nothing is left)
 */
export const normalizeTag = (rawTag) =>
  String(rawTag ?? "")
    .trim()
    .replace(LEADING_HASH_MARKS, "")
    .toLowerCase();

/**
 * Normalize a comma-separated tag string (strip "#", lowercase, dedupe), like the backend.
 * @param {string|string[]} input - "a, #B" or ["a", "#B"]
 * @returns {string[]} - the distinct non-empty normalized tags, in first-seen order
 */
export function parseTags(input) {
  const tagCandidates = Array.isArray(input)
    ? input
    : String(input || "").split(TAG_LIST_SEPARATOR);
  const normalizedTags = [];
  for (const rawTag of tagCandidates) {
    const tag = normalizeTag(rawTag);
    if (tag && !normalizedTags.includes(tag)) normalizedTags.push(tag);
  }
  return normalizedTags;
}
