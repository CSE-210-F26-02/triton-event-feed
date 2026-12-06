/**
 * Bridge between the AppView's EventView (what GET /api/event and GET /api/events return)
 * and the app.communitymap.event lexicon (lexicons/app/communitymap/event.json).
 *
 * "AppView" is the AT Protocol name for our backend: it collects the event records hosts
 * save in their own accounts and serves them back as an index. The "lexicon" is the
 * schema of an event record. Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 *
 * An EventView is the record's fields flattened next to what the AppView knows about it
 * (uri: its address, cid: its version fingerprint, authorDid: the host's account id,
 * authorHandle: their username, indexedAt, updatedAt, status, updates, ...).
 * This module:
 *   1. pulls the lexicon record back out of an EventView (extractEventRecord), so it
 *      can be checked against the schema by lexicon/eventIssues.js; and
 *   2. turns an EventView, valid or not, into a "display event" whose every field has a
 *      safe, known type, so a malformed record renders best-effort instead of crashing.
 * The check itself lives in eventIssues.js because it needs the validator (about
 * 90 KB); the list imports this module, so it must not load the validator itself.
 *
 * Nothing here talks to the network; every function is pure.
 * @module lexicon/eventView
 */
import { parseAtUri } from "../records/recordIdentifiers.js";
import { EVENT_NSID } from "./eventSchema.js";

/** The record fields defined by the lexicon (everything else on an EventView is metadata). */
export const LEXICON_RECORD_FIELDS = Object.freeze([
  "name",
  "description",
  "startsAt",
  "endsAt",
  "location",
  "tags",
  "group",
  "createdAt",
]);

/** Title shown when a record has no usable name. */
export const UNTITLED_EVENT_NAME = "Untitled event";

/**
 * @typedef {object} DisplayGroup
 * @property {string} label Human-readable text for the group: its name, or its record
 *   key while the group record is not indexed.
 * @property {string} uri at:// URI of the group record.
 */

/**
 * @typedef {object} DisplayLocation
 * @property {string} name Place name ("" when missing).
 * @property {string} address Street address ("" when missing).
 * @property {string|null} lat Latitude string as stored in the record, or null.
 * @property {string|null} lng Longitude string as stored in the record, or null.
 */

/**
 * @typedef {object} DisplayUpdate
 * @property {string} text Announcement text.
 * @property {string} createdAt ISO datetime the announcement was posted.
 */

/**
 * @typedef {object} DisplayEvent
 * @property {string|null} uri
 * @property {string} name Never empty (falls back to UNTITLED_EVENT_NAME).
 * @property {string} description
 * @property {string|null} startsAt Parseable datetime string, or null.
 * @property {string|null} endsAt Parseable datetime string, or null.
 * @property {DisplayLocation} location
 * @property {string[]} tags
 * @property {DisplayGroup|null} group
 * @property {string|null} authorDid
 * @property {string|null} authorHandle
 * @property {string|null} status AppView status (upcoming / live / ending_soon / ended).
 * @property {string|null} indexedAt
 * @property {string|null} updatedAt
 * @property {string|null} sourceUrl
 * @property {DisplayUpdate[]} updates Only well-formed announcements.
 * @property {boolean} pending True for an event this browser just posted that the
 *   AppView has not indexed yet (see pendingEventView in events/eventList.js).
 */

/**
 * True for plain objects (not null, not arrays).
 * @param {unknown} value - the untrusted value
 * @returns {value is Record<string, any>} - true for a plain object
 */
export const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The value when it is a string, otherwise "".
 * @param {unknown} value - the untrusted value
 * @returns {string} - the string, or ""
 */
const stringOrEmpty = (value) => (typeof value === "string" ? value : "");

/**
 * The value when it is a non-empty string, otherwise null.
 * @param {unknown} value - the untrusted value
 * @returns {string|null} - the string, or null
 */
const stringOrNull = (value) =>
  typeof value === "string" && value !== "" ? value : null;

/**
 * The value when it is a string that Date can parse, otherwise null.
 * @param {unknown} value - the untrusted value
 * @returns {string|null} - the date string, or null
 */
const parseableDateOrNull = (value) =>
  typeof value === "string" && Number.isFinite(Date.parse(value))
    ? value
    : null;

/**
 * True when `uri` is an at:// URI that points at an app.communitymap.event record.
 * @param {unknown} uri - the untrusted value
 * @returns {boolean} - true for an event record's address
 */
export function isEventUri(uri) {
  if (typeof uri !== "string") return false;
  return parseAtUri(uri)?.collection === EVENT_NSID;
}

/**
 * Pull the lexicon record out of an EventView. Only lexicon fields that are present are
 * copied. `$type` is added when the AppView left it off, so the validator can run.
 * @param {unknown} eventView - an EventView from the AppView (untrusted)
 * @returns {Record<string, unknown>|null} - the record, or null when `eventView` is not
 *   an object
 */
export function extractEventRecord(eventView) {
  if (!isPlainObject(eventView)) return null;
  const record = { $type: eventView.$type ?? EVENT_NSID };
  for (const field of LEXICON_RECORD_FIELDS) {
    if (eventView[field] !== undefined) record[field] = eventView[field];
  }
  return record;
}

/**
 * Describe an event's group for display.
 *
 * The lexicon stores `group` as a com.atproto.repo.strongRef ({uri, cid}) pointing at an
 * app.communitymap.group record (#17). The AppView adds the latest name of that record
 * as the EventView's `groupName`; while the group record is not indexed (groupName is
 * null), the group's record key stands in as its label.
 * @param {unknown} group - the event's group value (untrusted)
 * @param {unknown} [groupName] - the EventView's groupName (untrusted)
 * @returns {DisplayGroup|null} - null when there is no usable group
 */
export function describeGroup(group, groupName) {
  if (!isPlainObject(group) || typeof group.uri !== "string") return null;
  const parsed = parseAtUri(group.uri);
  if (!parsed) return null;
  const indexedName = stringOrEmpty(groupName).trim();
  return { label: indexedName || parsed.recordKey, uri: group.uri };
}

/**
 * Keep only string tags that are not empty.
 * @param {unknown} tags - the event's tags (untrusted)
 * @returns {string[]} - the usable tags
 */
function sanitizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return tags.filter((tag) => typeof tag === "string" && tag.trim() !== "");
}

/**
 * Copy the location's fields, keeping only values of the expected type.
 * @param {unknown} location - the event's location (untrusted)
 * @returns {DisplayLocation} - the location, safe to display
 */
function sanitizeLocation(location) {
  const safeLocation = isPlainObject(location) ? location : {};
  return {
    name: stringOrEmpty(safeLocation.name).trim(),
    address: stringOrEmpty(safeLocation.address).trim(),
    lat: stringOrNull(safeLocation.lat),
    lng: stringOrNull(safeLocation.lng),
  };
}

/**
 * Keep only announcements with text and a parseable timestamp.
 * @param {unknown} updates - the event's announcements (untrusted)
 * @returns {DisplayUpdate[]} - the usable announcements
 */
function sanitizeUpdates(updates) {
  if (!Array.isArray(updates)) return [];
  return updates
    .filter(isPlainObject)
    .filter((update) => stringOrEmpty(update.text).trim() !== "")
    .filter((update) => parseableDateOrNull(update.createdAt) !== null)
    .map((update) => ({ text: update.text, createdAt: update.createdAt }));
}

/**
 * Turn an EventView into a DisplayEvent: every field has a safe type, so views can
 * render it without further checks. Whether the record matches the lexicon is a
 * separate, on-demand check (findLexiconIssues in eventIssues.js).
 * @param {unknown} eventView - an EventView from the AppView (untrusted)
 * @returns {DisplayEvent} - the event, safe to display
 */
export function toDisplayEvent(eventView) {
  const safeEventView = isPlainObject(eventView) ? eventView : {};
  return {
    uri: stringOrNull(safeEventView.uri),
    name: stringOrEmpty(safeEventView.name).trim() || UNTITLED_EVENT_NAME,
    description: stringOrEmpty(safeEventView.description),
    startsAt: parseableDateOrNull(safeEventView.startsAt),
    endsAt: parseableDateOrNull(safeEventView.endsAt),
    location: sanitizeLocation(safeEventView.location),
    tags: sanitizeTags(safeEventView.tags),
    group: describeGroup(safeEventView.group, safeEventView.groupName),
    authorDid: stringOrNull(safeEventView.authorDid),
    authorHandle: stringOrNull(safeEventView.authorHandle),
    status: stringOrNull(safeEventView.status),
    indexedAt: parseableDateOrNull(safeEventView.indexedAt),
    updatedAt: parseableDateOrNull(safeEventView.updatedAt),
    sourceUrl: stringOrNull(safeEventView.sourceUrl),
    updates: sanitizeUpdates(safeEventView.updates),
    pending: safeEventView.pending === true,
  };
}
