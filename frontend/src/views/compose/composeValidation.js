/**
 * Checks the compose form's values: builds the event record and validates it against
 * the lexicon (records/eventRecordValidation.js), then adds the rules only the form
 * knows (time zones, times skipped by a clock change, starting in the past, a required
 * place name, the Bluesky hashtag). Also decides which errors to show while the user is
 * still typing. Pure: no page access.
 * @module views/compose/composeValidation
 */
import {
  DEFAULT_EVENT_TIME_ZONE,
  isEventTimeZone,
  isoToLocalInput,
  localInputToIso,
} from "../../events/eventTimeZones.js";
import { buildEventRecord } from "../../records/eventRecord.js";
import { validateEventRecord } from "../../records/eventRecordValidation.js";
import { validateHashtag } from "../../records/listenerRecord.js";

/** The two time fields, read in the zone chosen in the "timeZone" field. */
const TIME_FIELDS = Object.freeze(["startsAt", "endsAt"]);

/** Form-only rule: the lexicon makes the place name optional, the form asks for it. */
const LOCATION_NAME_REQUIRED = "Location name is required.";

/** Messages for the time zone and time rules the form adds to the lexicon's. */
export const TIME_MESSAGES = Object.freeze({
  invalidTimeZone: "Choose a valid time zone.",
  nonexistentTime:
    "This time does not exist in the selected time zone. Choose another time.",
  startInPast: "Start cannot be in the past.",
});

/**
 * The ISO timestamp for one time field. When editing, a value the user did not change
 * keeps the saved timestamp exactly (in a repeated daylight-saving hour, re-reading the
 * wall-clock time could otherwise move the event by an hour).
 * @param {string} inputValue - the field's datetime-local value
 * @param {string|undefined} savedIsoDateTime - the edited event's saved timestamp
 * @param {string} timeZone - the zone the value is in
 * @returns {string} - the ISO timestamp, or "" when it is empty or does not exist
 */
function resolveEventTime(inputValue, savedIsoDateTime, timeZone) {
  if (!inputValue || !isEventTimeZone(timeZone)) return "";
  const isUnchanged =
    savedIsoDateTime &&
    inputValue === isoToLocalInput(savedIsoDateTime, timeZone);
  return isUnchanged ? savedIsoDateTime : localInputToIso(inputValue, timeZone);
}

/**
 * Problems with the time zone and times that the lexicon cannot know about: an
 * unsupported zone, a time skipped by a daylight saving change, and a new start time in
 * the past (an edited event may keep its saved start, even once it has passed).
 * @param {{values: Record<string, string>, record: object, savedStartsAt?: string,
 *   timeZone: string, now: number}} timeCheck - the form values, the built record, the
 *   edited event's saved start, the chosen zone and the current time
 * @returns {Record<string, string>} - field -> message
 */
function timeRuleErrors({ values, record, savedStartsAt, timeZone, now }) {
  if (!isEventTimeZone(timeZone))
    return { timeZone: TIME_MESSAGES.invalidTimeZone };
  const errors = {};
  for (const fieldName of TIME_FIELDS)
    if (values[fieldName] && !record[fieldName])
      errors[fieldName] = TIME_MESSAGES.nonexistentTime;
  const startsInPast =
    record.startsAt &&
    Date.parse(record.startsAt) < now &&
    record.startsAt !== savedStartsAt;
  if (startsInPast) errors.startsAt = TIME_MESSAGES.startInPast;
  return errors;
}

/**
 * The form-only rules that are not about time: the required place name and the
 * Bluesky hashtag. The record's map position error ("coords") is reported on "lat",
 * the first coordinate field.
 * @param {Record<string, string>} values - the form's values
 * @param {Record<string, string>} errors - the errors found so far (changed in place)
 * @returns {Record<string, string>} - the same errors object
 */
function addFormFieldErrors(values, errors) {
  if (!values.locationName?.trim())
    errors.locationName = LOCATION_NAME_REQUIRED;
  if (errors.coords) {
    errors.lat = errors.coords;
    delete errors.coords;
  }
  const hashtagError = validateHashtag(values.hashtag);
  if (hashtagError) errors.hashtag = hashtagError;
  return errors;
}

/**
 * Turn form values into a record and validate it.
 * Error keys are form field names (coordinate errors are reported on "lat").
 * @param {Record<string, string>} values - the form's values (readForm)
 * @param {{createdAt?: string, group?: {uri: string, cid: string}|null,
 *   startsAt?: string, endsAt?: string}} [base] - fields the record takes from outside
 *   the typed values: an edited event's creation time and saved times (kept exactly
 *   when unchanged), and the chosen group's strongRef (readGroupReference in
 *   composeForm.js; the form's `group` value is only the group's address)
 * @param {number} [now] - the current time in milliseconds (tests pass a fixed one)
 * @returns {{record: object, errors: Record<string, string>}} - the record, and one
 *   message per field that needs fixing
 */
export function validateForm(values, base = {}, now = Date.now()) {
  const timeZone = values.timeZone || DEFAULT_EVENT_TIME_ZONE;
  const record = buildEventRecord({
    ...values,
    startsAt: resolveEventTime(values.startsAt, base.startsAt, timeZone),
    endsAt: resolveEventTime(values.endsAt, base.endsAt, timeZone),
    createdAt: base.createdAt,
    group: base.group,
  });
  const errors = {
    ...validateEventRecord(record),
    ...timeRuleErrors({
      values,
      record,
      savedStartsAt: base.startsAt,
      timeZone,
      now,
    }),
  };
  return { record, errors: addFormFieldErrors(values, errors) };
}

/**
 * The fields an edited event keeps through validateForm (see its `base` parameter).
 * Its group is not one of them: the form's group choice starts on it.
 * @param {object|null} event - the event being edited, or null for a new one
 * @returns {object} - the event's creation time and saved times ({} when new)
 */
export function editBaseFor(event) {
  if (!event) return {};
  return {
    createdAt: event.createdAt ?? event.indexedAt,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
  };
}

/**
 * Whether the times are filled in but wrong (in the past, skipped by a clock change, or
 * ending before they start). Submitting is blocked until they are fixed.
 * @param {Record<string, string>} values - the form's values
 * @param {Record<string, string>} errors - from validateForm
 * @returns {boolean} - true when a filled-in time has a problem
 */
export function hasBlockingTimeError(values, errors) {
  return Boolean(
    (values.startsAt && errors.startsAt) ||
    (values.startsAt && values.endsAt && errors.endsAt),
  );
}

/**
 * The errors to show while the user is still filling in the form: those of fields they
 * have left, plus time errors as soon as the times are entered (so "End must be after
 * start" appears without leaving the field). Empty fields are not flagged early.
 * @param {Record<string, string>} values - the form's values
 * @param {Record<string, string>} errors - from validateForm
 * @param {Set<string>} touchedFields - names of the fields the user has left
 * @returns {Record<string, string>} - the errors to show now
 */
export function visibleLiveErrors(values, errors, touchedFields) {
  return Object.fromEntries(
    Object.entries(errors).filter(
      ([fieldName]) =>
        touchedFields.has(fieldName) ||
        (fieldName === "startsAt" && values.startsAt) ||
        (fieldName === "endsAt" && values.startsAt && values.endsAt),
    ),
  );
}
