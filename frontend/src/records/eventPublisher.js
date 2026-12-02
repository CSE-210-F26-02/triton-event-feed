/**
 * Saves and deletes a host's events in their own account, independent of any form.
 *
 * A host's event is a record in their own AT Protocol account (on their PDS), plus an
 * optional "listener" record ("show my Bluesky posts with this hashtag on my event").
 * Saving them is two writes, and the second can fail after the first succeeded; the
 * WriteState remembers what is already saved, so a retry never creates a duplicate.
 * The compose form (src/views/compose/composeView.js) only collects and checks the input. Editing
 * or deleting an existing event is refused unless the writer is its author
 * (eventOwnership.js), whatever the caller already checked.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records/eventPublisher
 */
import { parseAtUri } from "./recordIdentifiers.js";
import {
  NOT_EVENT_AUTHOR_MESSAGES,
  NotEventAuthorError,
  assertEventAuthor,
} from "./eventOwnership.js";
import { NOT_LOGGED_IN_MESSAGE } from "../login/loginMethod.js";

/**
 * XRPC error names (XrpcError.error) meaning the user's login session is no longer
 * valid, so they must log in again before the write can succeed.
 */
const SESSION_ERROR_NAMES = new Set([
  "ExpiredToken",
  "InvalidToken",
  "AuthenticationRequired",
]);

/** Readable reasons a save failed. */
export const SAVE_ERROR_MESSAGES = Object.freeze({
  sessionExpired: "Your session expired. Log in again, then retry.",
  networkError: "Network error: check your connection and retry.",
  unknownError: "unknown error",
});

/**
 * What one compose dialog has already written, so a retry never repeats a write.
 * @typedef {object} WriteState
 * @property {boolean} saving - true while a submit is in flight (blocks double submits)
 * @property {{uri: string, cid?: string}|null} savedEvent - the event write's result,
 *   once it reached the user's account
 * @property {boolean} listenerSaved - true once the hashtag listener was saved
 */

/**
 * A WriteState for a form that has not written anything yet.
 * @returns {WriteState} - nothing saved, not saving
 */
export const createWriteState = () => ({
  saving: false,
  savedEvent: null,
  listenerSaved: false,
});

/**
 * User-facing message for a failed write to the user's account (on their PDS).
 * @param {Error & {status?: number, error?: string}} error - what the writer threw
 * @returns {string} - the reason, phrased for the user
 */
export function saveErrorMessage(error) {
  if (error instanceof NotEventAuthorError) return error.message;
  if (
    error?.message === NOT_LOGGED_IN_MESSAGE ||
    SESSION_ERROR_NAMES.has(error?.error)
  )
    return SAVE_ERROR_MESSAGES.sessionExpired;
  // fetch() rejects with a TypeError when the network is unreachable.
  if (error instanceof TypeError) return SAVE_ERROR_MESSAGES.networkError;
  return `Could not save: ${error?.message || SAVE_ERROR_MESSAGES.unknownError}`;
}

/**
 * The record key (the last part of the AT URI) of an event, checked.
 * @param {{uri: string}} event - an EventView
 * @returns {string} - its record key
 * @throws {TypeError} when the event has no valid AT URI
 */
function recordKeyOf(event) {
  const recordKey = parseAtUri(event?.uri)?.recordKey;
  if (!recordKey) throw new TypeError(`Not an event address: ${event?.uri}`);
  return recordKey;
}

/**
 * Save the event record and its listener, skipping any write that already succeeded on
 * an earlier attempt (e.g. when only the listener failed), so a retry never creates a
 * duplicate event.
 * @param {{writer: object, event: object|null, record: object, hashtag: string,
 *   writeState: WriteState}} save - the account writer (createEvent, updateEvent,
 *   createListener), the event being edited (null for a new one), the validated
 *   app.communitymap.event record, the listener hashtag ("" for none), and what this
 *   form has saved so far (updated in place)
 * @returns {Promise<{uri: string, cid?: string, record: object, isNew: boolean}>} -
 *   the saved event's address and fingerprint, its record, and whether it is new
 * @throws {import('./eventOwnership.js').NotEventAuthorError} when editing an event
 *   the writer did not author
 */
export async function publishEvent({
  writer,
  event,
  record,
  hashtag,
  writeState,
}) {
  if (event) assertEventAuthor(writer, event, NOT_EVENT_AUTHOR_MESSAGES.edit);
  writeState.savedEvent ??= event
    ? await writer.updateEvent(recordKeyOf(event), record)
    : await writer.createEvent(record);
  if (hashtag?.trim() && !writeState.listenerSaved) {
    await writer.createListener(writeState.savedEvent.uri, hashtag);
    writeState.listenerSaved = true;
  }
  return { ...writeState.savedEvent, record, isNew: !event };
}

/**
 * Delete one of the host's events from their account.
 * @param {{deleteEvent(recordKey: string): Promise<object>}} writer - the account writer
 * @param {{uri: string}} event - the event to delete
 * @returns {Promise<void>} - resolves once the record is deleted
 * @throws {import('./eventOwnership.js').NotEventAuthorError} when the writer did not
 *   author the event
 */
export async function unpublishEvent(writer, event) {
  assertEventAuthor(writer, event, NOT_EVENT_AUTHOR_MESSAGES.delete);
  await writer.deleteEvent(recordKeyOf(event));
}
