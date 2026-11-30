/**
 * Building and validating the records this app saves, shared by both writers.
 *
 * A "record" is one JSON document saved in a user's AT Protocol account (an event, a
 * listener, ...). Each record type has a schema, its "lexicon", in lexicons/*.json; the
 * functions here mirror those schemas. Terms:
 * docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records
 */

import eventLexicon from "../../lexicons/app/communitymap/event.json";

export const EVENT_NSID = "app.communitymap.event";
export const LISTENER_NSID = "app.communitymap.listener";

const bytes = (text) => new TextEncoder().encode(text).length; // lexicon maxLength = UTF-8 bytes
const eventFields = eventLexicon.defs.main.record.properties;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function countCharacters(text) {
  let count = 0;
  for (const segment of segmenter.segment(text)) {
    if (segment.segment) count++;
  }
  return count;
}

function textLengthError(text, { maxLength, maxGraphemes }, label) {
  if (text && countCharacters(text) > maxGraphemes)
    return `${label} must be ${maxGraphemes} characters or fewer.`;
  if (text && bytes(text) > maxLength)
    return `${label} must be ${maxLength} bytes or fewer.`;
}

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
 * Build an app.communitymap.event record from form-ish input. Optional empty fields are
 * omitted; lat/lng become strings; `createdAt` defaults to now.
 * @param {{name: string, description?: string, startsAt: string, endsAt: string,
 *   locationName: string, address?: string, lat?: string|number, lng?: string|number,
 *   tags?: string|string[], group?: string, sourceUrl?: string, createdAt?: string}} input
 * @returns {object}
 */
export function buildEventRecord(input) {
  const toTrimmedString = (value) =>
    value == null ? "" : String(value).trim();
  const location = { name: toTrimmedString(input.locationName) };
  if (toTrimmedString(input.address))
    location.address = toTrimmedString(input.address);
  if (toTrimmedString(input.lat) !== "" && toTrimmedString(input.lng) !== "") {
    location.lat = String(Number(toTrimmedString(input.lat)));
    location.lng = String(Number(toTrimmedString(input.lng)));
  }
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
  if (toTrimmedString(input.group)) record.group = toTrimmedString(input.group);
  if (toTrimmedString(input.sourceUrl))
    record.sourceUrl = toTrimmedString(input.sourceUrl);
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

const isDate = (value) =>
  typeof value === "string" && value !== "" && !Number.isNaN(Date.parse(value));

/**
 * Validate an event record against its schema (lexicon). Returns field → message (empty = valid).
 * Field keys: name, description, startsAt, endsAt, locationName, address, coords, tags, group.
 * @param {object} record event record
 * @returns {Record<string, string>}
 */
export function validateEventRecord(record) {
  const errors = {};
  const titleError = record.name
    ? textLengthError(record.name, eventFields.name, "Title")
    : "Title is required.";
  const descriptionError = textLengthError(
    record.description,
    eventFields.description,
    "Description",
  );
  if (titleError) errors.name = titleError;
  if (descriptionError) errors.description = descriptionError;
  if (!isDate(record.startsAt)) errors.startsAt = "Start time is required.";
  if (!isDate(record.endsAt)) errors.endsAt = "End time is required.";
  else if (
    isDate(record.startsAt) &&
    Date.parse(record.endsAt) <= Date.parse(record.startsAt)
  ) {
    errors.endsAt = "End must be after start.";
  }
  const eventLocation = record.location || {};
  if (!eventLocation.name) errors.locationName = "Location name is required.";
  else if (bytes(eventLocation.name) > 200)
    errors.locationName = "Location name is too long (max 200).";
  if (eventLocation.address && bytes(eventLocation.address) > 300)
    errors.address = "Address is too long (max 300).";
  const coordinatesError = validateCoords(eventLocation.lat, eventLocation.lng);
  if (coordinatesError) errors.coords = coordinatesError;
  const tags = record.tags || [];
  if (tags.length > 10) errors.tags = "At most 10 tags.";
  else if (tags.some((tag) => bytes(tag) > 32))
    errors.tags = "Each tag must be 32 characters or fewer.";
  if (record.group && bytes(record.group) > 100)
    errors.group = "Group is too long (max 100).";
  return errors;
}

function validateCoords(lat, lng) {
  if (lat == null && lng == null) return null;
  if (lat == null || lng == null)
    return "Enter both latitude and longitude, or neither.";
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90)
    return "Latitude must be between -90 and 90.";
  if (!Number.isFinite(longitude) || Math.abs(longitude) > 180)
    return "Longitude must be between -180 and 180.";
  return null;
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
  if (bytes(normalizedTag) > 64) return "Hashtag is too long (max 64).";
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
