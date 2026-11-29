/**
 * Checking an event record before the compose form saves it.
 *
 * Every form rule is checked first, so each field gets a message the user understands;
 * the record is then checked by the lexicon validator itself (validateEvent), so the
 * form can never accept a record the lexicon refuses. The limits are read from the
 * lexicon (EVENT_LIMITS). This module loads the validator (@atproto/lexicon and zod),
 * so only the compose form, itself loaded on first use, imports it.
 * @module eventRecordValidation
 */
import { EVENT_LIMITS, countGraphemes } from "./lexicon/eventSchema.js";
import { validateEvent } from "./lexicon/validateEvent.js";

/** Coordinate ranges, in decimal degrees. */
const MAX_LATITUDE_DEGREES = 90;
const MAX_LONGITUDE_DEGREES = 180;

/** Form messages, keyed by the form field they are shown next to. */
const MESSAGES = Object.freeze({
  nameRequired: "Name is required.",
  nameTooLong: `Name is too long (max ${EVENT_LIMITS.nameMaxGraphemes} characters).`,
  descriptionTooLong: `Description is too long (max ${EVENT_LIMITS.descriptionMaxGraphemes} characters).`,
  startRequired: "Start time is required.",
  endRequired: "End time is required.",
  endBeforeStart: "End must be after start.",
  locationNameTooLong: `Location name is too long (max ${EVENT_LIMITS.locationNameMaxGraphemes} characters).`,
  addressTooLong: `Address is too long (max ${EVENT_LIMITS.addressMaxGraphemes} characters).`,
  coordsRequired:
    "Add the event's map position: enter latitude and longitude, or use “Use my location”.",
  latitudeRange: `Latitude must be a number between -${MAX_LATITUDE_DEGREES} and ${MAX_LATITUDE_DEGREES}.`,
  longitudeRange: `Longitude must be a number between -${MAX_LONGITUDE_DEGREES} and ${MAX_LONGITUDE_DEGREES}.`,
  tooManyTags: `At most ${EVENT_LIMITS.tagsMaxCount} tags.`,
  tagTooLong: `Each tag must be ${EVENT_LIMITS.tagMaxGraphemes} characters or fewer.`,
  invalidRecord: "This event can't be saved: ",
});

/** Which form field a lexicon problem belongs to, by its path's first part. */
const FIELD_FOR_PATH = Object.freeze({
  name: "name",
  description: "description",
  startsAt: "startsAt",
  endsAt: "endsAt",
  "location.name": "locationName",
  "location.address": "address",
  "location.lat": "coords",
  "location.lng": "coords",
  location: "coords",
  tags: "tags",
});

/**
 * Check that a value is a date-time string the browser can read.
 * @param {unknown} value - a record field
 * @returns {boolean} - true for a non-empty, parseable date string
 */
const isDate = (value) =>
  typeof value === "string" && value !== "" && !Number.isNaN(Date.parse(value));

/**
 * The problem with a record's name, description and times, keyed by form field.
 * @param {object} record - an event record
 * @returns {Record<string, string>} - field -> message
 */
function textAndTimeErrors(record) {
  const errors = {};
  if (!record.name) errors.name = MESSAGES.nameRequired;
  else if (countGraphemes(record.name) > EVENT_LIMITS.nameMaxGraphemes)
    errors.name = MESSAGES.nameTooLong;
  if (
    record.description &&
    countGraphemes(record.description) > EVENT_LIMITS.descriptionMaxGraphemes
  )
    errors.description = MESSAGES.descriptionTooLong;
  if (!isDate(record.startsAt)) errors.startsAt = MESSAGES.startRequired;
  if (!isDate(record.endsAt)) errors.endsAt = MESSAGES.endRequired;
  else if (
    isDate(record.startsAt) &&
    Date.parse(record.endsAt) <= Date.parse(record.startsAt)
  )
    errors.endsAt = MESSAGES.endBeforeStart;
  return errors;
}

/**
 * The problem with a record's map coordinates, or null: both are required.
 * @param {{lat?: string, lng?: string}} location - the record's location
 * @returns {string|null} - the message for the coordinates
 */
function coordinatesError({ lat, lng }) {
  if (lat == null || lng == null) return MESSAGES.coordsRequired;
  if (!(Math.abs(Number(lat)) <= MAX_LATITUDE_DEGREES))
    return MESSAGES.latitudeRange;
  if (!(Math.abs(Number(lng)) <= MAX_LONGITUDE_DEGREES))
    return MESSAGES.longitudeRange;
  return null;
}

/**
 * The problem with a record's location and tags, keyed by form field.
 * @param {object} record - an event record
 * @returns {Record<string, string>} - field -> message
 */
function locationAndTagErrors(record) {
  const errors = {};
  const eventLocation = record.location || {};
  if (
    eventLocation.name &&
    countGraphemes(eventLocation.name) > EVENT_LIMITS.locationNameMaxGraphemes
  )
    errors.locationName = MESSAGES.locationNameTooLong;
  if (
    eventLocation.address &&
    countGraphemes(eventLocation.address) > EVENT_LIMITS.addressMaxGraphemes
  )
    errors.address = MESSAGES.addressTooLong;
  const coords = coordinatesError(eventLocation);
  if (coords) errors.coords = coords;
  const tags = record.tags || [];
  if (tags.length > EVENT_LIMITS.tagsMaxCount)
    errors.tags = MESSAGES.tooManyTags;
  else if (
    tags.some((tag) => countGraphemes(tag) > EVENT_LIMITS.tagMaxGraphemes)
  )
    errors.tags = MESSAGES.tagTooLong;
  return errors;
}

/**
 * Report a problem only the lexicon validator found, on the field it belongs to (or on
 * the name field when it is about something the form does not show, such as $type).
 * @param {{path: string, message: string}} issue - from validateEvent
 * @returns {Record<string, string>} - field -> message
 */
function lexiconIssueError(issue) {
  const pathStart = issue.path.split(/[.[]/)[0];
  const formField =
    FIELD_FOR_PATH[issue.path] ?? FIELD_FOR_PATH[pathStart] ?? "name";
  return { [formField]: `${MESSAGES.invalidRecord}${issue.message}` };
}

/**
 * Validate an event record for the compose form. Returns field -> message (empty means
 * valid). Field keys: name, description, startsAt, endsAt, locationName, address, coords,
 * tags. Every problem is reported at once; anything else the lexicon refuses is reported
 * too, so a record that passes here always passes the lexicon.
 * @param {object} record - an event record (from buildEventRecord)
 * @returns {Record<string, string>} - field -> message
 */
export function validateEventRecord(record) {
  const errors = {
    ...textAndTimeErrors(record),
    ...locationAndTagErrors(record),
  };
  if (Object.keys(errors).length) return errors;
  const result = validateEvent(record);
  return result.ok ? {} : lexiconIssueError(result.errors[0]);
}
