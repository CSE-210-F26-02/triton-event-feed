/**
 * Validator for app.communitymap.event records.
 *
 * An event "record" is the JSON a host saves in their own AT Protocol account when
 * they create an event. The servers that store accounts (PDSes) do not know our schema
 * and store whatever they are sent, so every record we read must be checked here.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 *
 * The schema itself, the "lexicon", lives in lexicons/app/communitymap/event.json at
 * the repo root. This file reads that JSON directly, so the validator can never drift
 * from the schema. The reasoning is in
 * docs/projects/triton-event-feed/ADR/Event-Lexicon.md.
 *
 * Validation happens in two stages:
 *   1. Lexicon rules (required fields, types, lengths, datetime format) are
 *      checked by @atproto/lexicon.
 *   2. Rules the lexicon language can't express are checked here by hand:
 *      endsAt must be after startsAt, and lat/lng must be in range.
 *
 * "Start can't be in the past" is intentionally NOT checked here. It is a
 * create-event form rule (issue #6); otherwise every event that has already
 * happened would become invalid.
 */
import {
  LATITUDE_RANGE,
  LONGITUDE_RANGE,
  isWithinRange,
} from "../coordinates.js";
import { lexiconIssues } from "./registry.js";
import { EVENT_NSID } from "./eventSchema.js";

/**
 * @typedef {object} Location
 * @property {string} lat Decimal degrees as a string, e.g. "32.8801" (LATITUDE_RANGE).
 * @property {string} lng Decimal degrees as a string (LONGITUDE_RANGE).
 * @property {string} [name] Place name, e.g. "Price Center".
 * @property {string} [address] Street address.
 */

/**
 * A pointer to one exact version of another record (AT Protocol "strongRef").
 * @typedef {object} StrongRef
 * @property {string} uri at:// address of the record (its AT URI).
 * @property {string} cid Fingerprint of one exact version of the record.
 */

/**
 * An event record. Size limits are not repeated here: they live in the lexicon
 * (lexicons/app/communitymap/event.json) and are read into EVENT_LIMITS (eventSchema.js).
 * @typedef {object} EventRecord
 * @property {"app.communitymap.event"} $type
 * @property {string} name Event title (required, non-empty).
 * @property {string} [description] Longer text about the event.
 * @property {string} startsAt ISO datetime with timezone, e.g. "2026-12-01T18:00:00.000Z".
 * @property {string} endsAt ISO datetime with timezone. Must be after startsAt.
 * @property {Location} location
 * @property {string[]} [tags] Lower-case tags without "#".
 * @property {StrongRef} [group] The app.communitymap.group record this event belongs to.
 * @property {string} createdAt ISO datetime with timezone.
 */

/**
 * @typedef {import('./registry.js').ValidationIssue} ValidationIssue
 */

/**
 * @typedef {{ ok: true } | { ok: false, errors: ValidationIssue[] }} ValidationResult
 */

// A plain decimal number such as "32.8801" or "-117.2375". Stricter than
// Number(), which would also accept "", "0x20" or "1e2".
const DECIMAL_RE = /^-?\d+(\.\d+)?$/;

/**
 * Checks that a lat/lng string is a decimal number within its range.
 * @param {unknown} value - the coordinate from the record (untrusted)
 * @param {string} field - "lat" or "lng", used in the path and message
 * @param {{min: number, max: number}} range - LATITUDE_RANGE or LONGITUDE_RANGE
 * @returns {ValidationIssue|null} - the problem, or null when it is fine
 */
function checkCoordinate(value, field, range) {
  const path = `location.${field}`;
  if (typeof value !== "string" || !DECIMAL_RE.test(value)) {
    return { path, message: `${field} must be a decimal number` };
  }
  if (!isWithinRange(Number(value), range)) {
    return {
      path,
      message: `${field} must be between ${range.min} and ${range.max}`,
    };
  }
  return null;
}

/**
 * Validates an app.communitymap.event record.
 *
 * @param {unknown} record The record to check (for example, a form's output
 *   before publishing, or a record read back from a host's account).
 * @returns {ValidationResult} { ok: true } if valid; otherwise
 *   { ok: false, errors } where each error has a path and a message.
 *
 * @example
 * const result = validateEvent(record);
 * if (!result.ok) console.log(result.errors[0].message);
 */
export function validateEvent(record) {
  /** @type {ValidationIssue[]} */
  const errors = [];

  // Stage 1: lexicon rules (stops at the first problem).
  errors.push(...lexiconIssues(EVENT_NSID, record));

  // Stage 2: rules the lexicon can't express. These check their own inputs,
  // so they're safe to run even when stage 1 found a problem.
  if (record && typeof record === "object") {
    const { startsAt, endsAt, location } = /** @type {any} */ (record);

    const start =
      typeof startsAt === "string" ? Date.parse(startsAt) : Number.NaN;
    const end = typeof endsAt === "string" ? Date.parse(endsAt) : Number.NaN;
    if (!Number.isNaN(start) && !Number.isNaN(end) && end <= start) {
      errors.push({ path: "endsAt", message: "endsAt must be after startsAt" });
    }

    if (location && typeof location === "object") {
      // Missing lat/lng is already reported by stage 1.
      if (location.lat !== undefined) {
        const issue = checkCoordinate(location.lat, "lat", LATITUDE_RANGE);
        if (issue) errors.push(issue);
      }
      if (location.lng !== undefined) {
        const issue = checkCoordinate(location.lng, "lng", LONGITUDE_RANGE);
        if (issue) errors.push(issue);
      }
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
