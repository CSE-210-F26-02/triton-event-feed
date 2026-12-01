/**
 * Building app.communitymap.event records from what the compose form collected.
 *
 * A "record" is one JSON document saved in a user's AT Protocol account (an event, a
 * listener, ...). Each record type has a schema, its "lexicon", in lexicons/. Event
 * records follow lexicons/app/communitymap/event.json (see
 * docs/projects/triton-event-feed/ADR/Event-Lexicon.md): every event needs map
 * coordinates, and its group is a link (strongRef) to a group record. Checking an event
 * record before it is saved is in eventRecordValidation.js, kept apart because it loads
 * the lexicon validator; tags are normalized in tags.js. Terms:
 * docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records/eventRecord
 */
import { EVENT_NSID } from "../lexicon/eventSchema.js";
import { parseTags } from "./tags.js";

/** The location fields that hold map coordinates (decimal strings in the record). */
const COORDINATE_FIELDS = Object.freeze(["lat", "lng"]);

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
  for (const coordinate of COORDINATE_FIELDS) {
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
