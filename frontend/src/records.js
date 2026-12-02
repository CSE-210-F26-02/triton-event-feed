/**
 * Building the records this app saves.
 *
 * A "record" is one JSON document saved in a user's AT Protocol account (an event, a
 * listener, ...). Each record type has a schema, its "lexicon", in lexicons/. Event
 * records follow lexicons/app/communitymap/event.json (see
 * docs/projects/triton-event-feed/ADR/Event-Lexicon.md): every event needs map
 * coordinates, and its group is a link (strongRef) to a group record. Checking an event
 * record before it is saved is in eventRecordValidation.js, which only the compose form
 * loads, so this module (used by the router and the list) stays small. Terms:
 * docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * Record addresses (AT URIs) are built and parsed in atUri.js.
 * @module records
 */
import { EVENT_NSID } from "./lexicon/eventSchema.js";
import {
  LISTENER_LIMITS,
  LISTENER_NSID,
  utf8ByteLength,
} from "./lexicon/listenerSchema.js";

/** Leading "#" characters, which a tag may be typed with but is stored without. */
const LEADING_HASH_MARKS = /^#+/;
/** Any whitespace; a hashtag may not contain it. */
const WHITESPACE = /\s/;

/**
 * Turn a tag or hashtag as someone typed it into the form that is stored and compared:
 * no surrounding spaces, no leading "#", lower case. The one place this rule lives on
 * the frontend; the backend's twin is normalize_tag in backend/models.py.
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
    : String(input || "").split(",");
  const normalizedTags = [];
  for (const rawTag of tagCandidates) {
    const tag = normalizeTag(rawTag);
    if (tag && !normalizedTags.includes(tag)) normalizedTags.push(tag);
  }
  return normalizedTags;
}

/**
 * Text with surrounding spaces removed ("" for a missing value).
 * @param {unknown} value - a form value
 * @returns {string} - the trimmed text
 */
const toTrimmedString = (value) => (value == null ? "" : String(value).trim());

/**
 * Build the record's location: map coordinates (decimal strings), plus the place name
 * and address when given. Coordinates the user left out stay out, so the validator
 * reports them as missing.
 * @param {{locationName?: string, address?: string, lat?: string|number,
 *   lng?: string|number}} input - form-ish input
 * @returns {{lat?: string, lng?: string, name?: string, address?: string}} - location
 */
function buildLocation(input) {
  const location = {};
  for (const coordinate of ["lat", "lng"]) {
    const text = toTrimmedString(input[coordinate]);
    if (text !== "") location[coordinate] = String(Number(text));
  }
  if (toTrimmedString(input.locationName))
    location.name = toTrimmedString(input.locationName);
  if (toTrimmedString(input.address))
    location.address = toTrimmedString(input.address);
  return location;
}

/**
 * Build an app.communitymap.event record from form-ish input. Optional empty fields are
 * omitted; lat/lng become strings; `createdAt` defaults to now. `group` is kept as given:
 * it is a link (strongRef) to a group record, which the form cannot create yet (#17), so
 * only an edited event passes its existing group through.
 * @param {{name: string, description?: string, startsAt: string, endsAt: string,
 *   locationName?: string, address?: string, lat?: string|number, lng?: string|number,
 *   tags?: string|string[], group?: {uri: string, cid: string}|null,
 *   createdAt?: string}} input - form-ish input
 * @returns {object} - an app.communitymap.event record
 */
export function buildEventRecord(input) {
  const location = buildLocation(input);
  const record = {
    $type: EVENT_NSID,
    name: toTrimmedString(input.name),
    startsAt: input.startsAt,
    endsAt: input.endsAt,
    location,
    createdAt: input.createdAt || new Date().toISOString(),
  };
  if (toTrimmedString(input.description))
    record.description = toTrimmedString(input.description);
  const tags = parseTags(input.tags || []);
  if (tags.length) record.tags = tags;
  if (input.group?.uri && input.group?.cid)
    record.group = { uri: input.group.uri, cid: input.group.cid };
  return record;
}

/**
 * Build an app.communitymap.listener record.
 * @param {string} subject - at:// URI of the event
 * @param {string} hashtag - with or without leading "#"; stored normalized
 * @param {string} [createdAt] - ISO datetime; defaults to now
 * @returns {object} - the listener record to save
 */
export function buildListenerRecord(
  subject,
  hashtag,
  createdAt = new Date().toISOString(),
) {
  return {
    $type: LISTENER_NSID,
    subject,
    hashtag: normalizeTag(hashtag),
    createdAt,
  };
}

/**
 * Validate a hashtag for a listener record ("" means none, which is valid). The tag is
 * measured as it will be saved (normalized), in UTF-8 bytes as the lexicon counts it.
 * @param {unknown} tag - the hashtag as typed
 * @returns {string|null} - an error message, or null when it is fine
 */
export function validateHashtag(tag) {
  const normalizedTag = normalizeTag(tag);
  if (!normalizedTag) return null;
  if (utf8ByteLength(normalizedTag) > LISTENER_LIMITS.hashtagMaxBytes)
    return `Hashtag is too long (max ${LISTENER_LIMITS.hashtagMaxBytes} bytes).`;
  if (WHITESPACE.test(normalizedTag)) return "Hashtag cannot contain spaces.";
  return null;
}
