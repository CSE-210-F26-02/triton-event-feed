/**
 * "Add to calendar" (#22): turns an event into an iCalendar (.ics) file, for Apple
 * Calendar and Outlook, or into a pre-filled Google Calendar link. Everything runs in the
 * browser; no backend is involved.
 *
 * Why no iCalendar library: we write exactly one VEVENT with a handful of text fields,
 * and the parts of RFC 5545 that matter for that (UTC date-times, text escaping, folding
 * lines longer than 75 octets) fit in this module and are covered by its tests. The team
 * chose not to add a library (and its runtime dependencies) for that.
 * @module events/calendarExport
 */

import { safeHttpUrl } from "../dom.js";
import { PRODUCT_NAME } from "../productName.js";

/** MIME type of the downloaded file. */
export const ICS_MIME_TYPE = "text/calendar;charset=utf-8";
/** RFC 5545 line ending, and the longest line in octets before it must be folded. */
const ICS_LINE_ENDING = "\r\n";
const ICS_MAX_LINE_OCTETS = 75;
/** A folded line continues on the next line after one leading space. */
const ICS_FOLD_PREFIX = " ";
/** Identifies the app that wrote the file (PRODID); UIDs end with this domain part. */
const ICS_PRODUCT_ID = `-//${PRODUCT_NAME}//Events//EN`;
const ICS_UID_DOMAIN = "triton-event-feed";
/** Longest file-name stem taken from the event name, and the fallback stem. */
const FILENAME_MAX_LENGTH = 60;
const FALLBACK_FILENAME = "event";

/** Characters a file name may not contain, in runs (each run becomes one dash). */
const UNSAFE_FILENAME_CHARACTERS = /[^a-z0-9]+/g;
/** The separator that replaces each run of unsafe characters in a file name. */
const FILENAME_WORD_SEPARATOR = "-";
/**
 * Dashes at the start or end of a file name. The lookbehind starts the trailing match
 * only at the first dash of a run, so the dashes are not rescanned from each one
 * (linear, not quadratic, time).
 */
const EDGE_DASHES = /^-+|(?<!-)-+$/g;
/** Dashes at the end of a file name (left when cutting it short splits a word gap). */
const TRAILING_DASHES = /(?<!-)-+$/;
/** Google Calendar's "create event" page. */
const GOOGLE_CALENDAR_BASE_URL = "https://calendar.google.com/calendar/render";
/** How long the download's object URL stays valid before it is released. */
const OBJECT_URL_LIFETIME_MS = 1000;
/** Blank line between the description and the link back to the event. */
const PARAGRAPH_BREAK = "\n\n";

const utf8Encoder = new TextEncoder();

/**
 * Format a timestamp as an iCalendar UTC date-time, e.g. "20261112T180000Z".
 * @param {unknown} isoDateTime - an ISO 8601 timestamp (untrusted)
 * @returns {string|null} - the date-time, or null when it is not a valid date
 */
export function toIcsUtc(isoDateTime) {
  if (typeof isoDateTime !== "string" || isoDateTime === "") return null;
  const date = new Date(isoDateTime);
  if (Number.isNaN(date.getTime())) return null;
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replaceAll(/[-:]/g, "");
}

/**
 * Escape text for an iCalendar TEXT value: backslash, semicolon, comma and newlines.
 * @param {unknown} text - the text (anything but a string becomes "")
 * @returns {string} - the escaped text
 */
export function escapeIcsText(text) {
  if (typeof text !== "string") return "";
  return text
    .replaceAll("\\", "\\\\")
    .replaceAll(/\r\n|\r|\n/g, "\\n")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,");
}

/**
 * Fold one content line so no physical line is longer than 75 octets (RFC 5545 3.1).
 * Lines are split between characters, never inside a multi-byte UTF-8 character.
 * @param {string} line - one unfolded content line
 * @returns {string} - the line, with CRLF + space inserted where it was folded
 */
export function foldIcsLine(line) {
  const physicalLines = [];
  let currentLine = "";
  let currentOctets = 0;
  for (const character of line) {
    const characterOctets = utf8Encoder.encode(character).length;
    const limit = physicalLines.length
      ? ICS_MAX_LINE_OCTETS - ICS_FOLD_PREFIX.length
      : ICS_MAX_LINE_OCTETS;
    if (currentOctets + characterOctets > limit) {
      physicalLines.push(currentLine);
      currentLine = "";
      currentOctets = 0;
    }
    currentLine += character;
    currentOctets += characterOctets;
  }
  physicalLines.push(currentLine);
  return physicalLines.join(`${ICS_LINE_ENDING}${ICS_FOLD_PREFIX}`);
}

/**
 * The event's place as one line of text: its name and address, when present.
 * @param {{location?: {name?: string, address?: string}}} event - a display event
 * @returns {string} - e.g. "Price Center, 9500 Gilman Dr" ("" when neither is known)
 */
export function eventLocationText(event) {
  return [event?.location?.name, event?.location?.address]
    .filter((part) => typeof part === "string" && part.trim() !== "")
    .join(", ");
}

/**
 * The description to export: the event's own text, then the link back to the event.
 * @param {{description?: string}} event - a display event
 * @param {string|null} pageUrl - the event's page in this app, already checked
 * @returns {string} - the combined text ("" when there is neither)
 */
function exportDescription(event, pageUrl) {
  return [event?.description, pageUrl]
    .filter((part) => typeof part === "string" && part !== "")
    .join(PARAGRAPH_BREAK);
}

/**
 * A stable, globally unique id for the event in calendars (UID), so importing the same
 * event twice updates it instead of adding a copy.
 * @param {{uri?: string, name?: string}} event - a display event
 * @returns {string} - e.g. "at---did-plc-abc-app.communitymap.event-3kabc@triton-event-feed"
 */
function eventUid(event) {
  const source = event?.uri || event?.name || FALLBACK_FILENAME;
  return `${source.replaceAll(/[^A-Za-z0-9@._-]/g, "-")}@${ICS_UID_DOMAIN}`;
}

/**
 * Keep only an http(s) link; anything else (javascript:, junk, non-strings) is dropped.
 * @param {unknown} url - the candidate link
 * @returns {string|null} - the link, or null
 */
const checkedHttpUrl = (url) =>
  typeof url === "string" ? safeHttpUrl(url) : null;

/**
 * Build the .ics file for one event (UTC times, CRLF line endings, folded lines).
 * @param {{uri?: string, name: string, description?: string, startsAt: string,
 *   endsAt: string, location?: {name?: string, address?: string}}} event - a display
 *   event (lexicon/eventView.js)
 * @param {{now?: Date, pageUrl?: string|null}} [exportOptions] - the time the file is
 *   made (DTSTAMP), and the event's page in this app (linked from the calendar entry)
 * @returns {string} - the file's contents
 * @throws {TypeError} when the event has no valid start or end time
 */
export function buildIcs(event, { now = new Date(), pageUrl = null } = {}) {
  const startsAt = toIcsUtc(event?.startsAt);
  const endsAt = toIcsUtc(event?.endsAt);
  if (!startsAt || !endsAt)
    throw new TypeError("An event needs a valid start and end time.");
  const checkedPageUrl = checkedHttpUrl(pageUrl);
  const location = eventLocationText(event);
  const description = exportDescription(event, checkedPageUrl);
  const contentLines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${ICS_PRODUCT_ID}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${eventUid(event)}`,
    `DTSTAMP:${toIcsUtc(now.toISOString())}`,
    `DTSTART:${startsAt}`,
    `DTEND:${endsAt}`,
    `SUMMARY:${escapeIcsText(event.name)}`,
    location && `LOCATION:${escapeIcsText(location)}`,
    description && `DESCRIPTION:${escapeIcsText(description)}`,
    checkedPageUrl && `URL:${checkedPageUrl}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].filter(Boolean);
  return contentLines.map(foldIcsLine).join(ICS_LINE_ENDING) + ICS_LINE_ENDING;
}

/**
 * A safe file name from the event's name, e.g. "taco-night.ics".
 * @param {{name?: string}} event - a display event
 * @returns {string} - lowercase letters, digits and dashes, ending in ".ics"
 */
export function icsFilename(event) {
  const stem = String(event?.name ?? "")
    .toLowerCase()
    .replaceAll(UNSAFE_FILENAME_CHARACTERS, FILENAME_WORD_SEPARATOR)
    .replaceAll(EDGE_DASHES, "")
    .slice(0, FILENAME_MAX_LENGTH)
    .replace(TRAILING_DASHES, "");
  return `${stem || FALLBACK_FILENAME}.ics`;
}

/**
 * A Google Calendar link that opens the "create event" page already filled in.
 * @param {object} event - a display event (see buildIcs)
 * @param {{pageUrl?: string|null}} [linkOptions] - the event's page in this app
 * @returns {string|null} - the link, or null when the event has no valid times
 */
export function googleCalendarUrl(event, { pageUrl = null } = {}) {
  const startsAt = toIcsUtc(event?.startsAt);
  const endsAt = toIcsUtc(event?.endsAt);
  if (!startsAt || !endsAt) return null;
  const parameters = new URLSearchParams({
    action: "TEMPLATE",
    text: typeof event.name === "string" ? event.name : "",
    dates: `${startsAt}/${endsAt}`,
  });
  const description = exportDescription(event, checkedHttpUrl(pageUrl));
  if (description) parameters.set("details", description);
  const location = eventLocationText(event);
  if (location) parameters.set("location", location);
  return `${GOOGLE_CALENDAR_BASE_URL}?${parameters}`;
}

/**
 * Whether an event can be added to a calendar: it has valid times and has not ended.
 * @param {{startsAt?: string, endsAt?: string}} event - a display event
 * @param {boolean} ended - true when the event is over (eventStatus.isEnded)
 * @returns {boolean} - true when "Add to calendar" should be offered
 */
export function canAddToCalendar(event, ended) {
  return (
    !ended &&
    toIcsUtc(event?.startsAt) !== null &&
    toIcsUtc(event?.endsAt) !== null
  );
}

/**
 * Download the event as an .ics file, through a temporary link the browser "clicks".
 * @param {object} event - a display event (see buildIcs)
 * @param {{pageUrl?: string|null, now?: Date, documentRef?: Document,
 *   urlApi?: {createObjectURL(blob: Blob): string, revokeObjectURL(url: string): void},
 *   schedule?: (callback: () => void, delayMs: number) => unknown}} [downloadOptions] -
 *   the event's page in this app and the export time; the document, URL API and timer
 *   are injected for tests
 * @returns {string} - the file name it was saved under
 * @throws {TypeError} when the event has no valid start or end time
 */
export function downloadIcsFile(
  event,
  {
    pageUrl = null,
    now = new Date(),
    documentRef = globalThis.document,
    urlApi = globalThis.URL,
    schedule = globalThis.setTimeout,
  } = {},
) {
  const contents = buildIcs(event, { now, pageUrl });
  const filename = icsFilename(event);
  const objectUrl = urlApi.createObjectURL(
    new Blob([contents], { type: ICS_MIME_TYPE }),
  );
  const link = documentRef.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  link.hidden = true;
  documentRef.body.append(link);
  link.click();
  link.remove();
  // Revoking right away can cancel the download in some browsers; wait a moment.
  schedule(() => urlApi.revokeObjectURL(objectUrl), OBJECT_URL_LIFETIME_MS);
  return filename;
}
