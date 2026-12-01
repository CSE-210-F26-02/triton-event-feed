/**
 * Who may change an event: only the account that wrote it, and nobody for events
 * imported from iCal feeds (those come from a calendar, not from anyone's account).
 *
 * An event's author is checked twice over: the `authorDid` our backend reports, and the
 * account id inside the event's AT URI (at://<did>/app.communitymap.event/<key>), which
 * names the repository the record actually lives in. Both must be the writer's own DID.
 * Writes to someone else's repository would be refused by their PDS anyway; checking
 * here gives a clear message instead, and stops a write going to the wrong account if
 * the logged-in account changed while a form was open.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records/eventOwnership
 */

import { parseAtUri } from "./recordIdentifiers.js";

/** `source` of events imported from iCal feeds: nobody can edit those in the app. */
export const ICAL_EVENT_SOURCE = "ical";

/** Messages shown when someone other than the author tries to change an event. */
export const NOT_EVENT_AUTHOR_MESSAGES = Object.freeze({
  edit: "Only the event author can edit this event.",
  delete: "Only the event author can delete this event.",
});

/**
 * Thrown when a write is attempted on an event the writer did not author.
 */
export class NotEventAuthorError extends Error {
  /**
   * Create the error.
   * @param {string} [message] - what went wrong (defaults to the edit message)
   */
  constructor(message = NOT_EVENT_AUTHOR_MESSAGES.edit) {
    super(message);
    this.name = "NotEventAuthorError";
  }
}

/**
 * Whether a writer is the author of an event, and so may edit or delete it.
 * @param {{did?: string}|null|undefined} writer - the account that would write
 *   (untrusted shape)
 * @param {{uri?: string, authorDid?: string, source?: string}|null|undefined} event -
 *   an EventView (untrusted shape)
 * @returns {boolean} - true only when the writer has a DID that matches both the
 *   event's reported author and the repository in its AT URI, and the event is not an
 *   iCal import
 */
export function isEventAuthor(writer, event) {
  const writerDid = writer?.did;
  if (typeof writerDid !== "string" || writerDid === "") return false;
  if (!event || event.source === ICAL_EVENT_SOURCE) return false;
  return (
    event.authorDid === writerDid &&
    parseAtUri(event.uri)?.repoDid === writerDid
  );
}

/**
 * Throw unless the writer is the event's author (see isEventAuthor).
 * @param {{did?: string}|null|undefined} writer - the account that would write
 * @param {object|null|undefined} event - the event to change
 * @param {string} [message] - the error message (one of NOT_EVENT_AUTHOR_MESSAGES)
 * @returns {void}
 * @throws {NotEventAuthorError} when the writer is not the author
 */
export function assertEventAuthor(writer, event, message) {
  if (!isEventAuthor(writer, event)) throw new NotEventAuthorError(message);
}
