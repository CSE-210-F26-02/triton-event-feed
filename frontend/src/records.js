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
 * @module records
 */
import { EVENT_NSID } from "./lexicon/eventSchema.js";

export { EVENT_NSID };
export const LISTENER_NSID = "app.communitymap.listener";

/** Longest listener hashtag, in UTF-8 bytes (lexicons/app.communitymap.listener.json). */
const MAX_HASHTAG_BYTES = 64;

/**
 * Length of text in UTF-8 bytes, which is what a lexicon's maxLength measures.
 * @param {string} text - the text to measure
 * @returns {number} - its size in bytes
 */
const utf8Bytes = (text) => new TextEncoder().encode(text).length;

/**
 * Normalize a comma-separated tag string (strip "#", lowercase, dedupe), like the backend.
 * @param {string|string[]} input
 * @returns {string[]}
 */
export function parseTags(input) {
  const tagCandidates = Array.isArray(input)
    ? input
    : String(input || "").split(",");
  const normalizedTags = [];
  for (const rawTag of tagCandidates) {
    const tag = rawTag.trim().replace(/^#+/, "").toLowerCase();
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
 * @param {string} subject at:// URI of the event
 * @param {string} hashtag with or without leading "#"
 * @returns {object}
 */
export function buildListenerRecord(subject, hashtag) {
  return {
    $type: LISTENER_NSID,
    subject,
    hashtag: String(hashtag).trim().replace(/^#+/, "").toLowerCase(),
    createdAt: new Date().toISOString(),
  };
}

/**
 * Validate a hashtag for a listener record ("" means none, which is valid).
 * @param {string} tag
 * @returns {string|null} error message
 */
export function validateHashtag(tag) {
  const normalizedTag = String(tag || "")
    .trim()
    .replace(/^#+/, "");
  if (!normalizedTag) return null;
  if (utf8Bytes(normalizedTag) > MAX_HASHTAG_BYTES)
    return `Hashtag is too long (max ${MAX_HASHTAG_BYTES}).`;
  if (/\s/.test(normalizedTag)) return "Hashtag cannot contain spaces.";
  return null;
}

/**
 * Split a record's address, its AT URI, into its three parts:
 * at://<owner's account DID>/<record type NSID>/<record key>.
 * @param {string} uri
 * @returns {{repoDid: string, collection: string, recordKey: string}|null}
 *   repoDid: the DID of the account whose repository holds the record;
 *   collection: the record type, e.g. "app.communitymap.event";
 *   recordKey: the record's key within that collection (AT Protocol "rkey")
 */
export function parseAtUri(uri) {
  const match = /^at:\/\/([^/]+)\/([^/]+)\/([^/?#]+)$/.exec(uri || "");
  return match
    ? { repoDid: match[1], collection: match[2], recordKey: match[3] }
    : null;
}
