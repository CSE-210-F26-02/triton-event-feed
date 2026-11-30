/**
 * Who saves the records the user creates, and which events they may change.
 *
 * Normally that is the login method the user is logged in with: it writes to their
 * own account (their PDS). In demo mode (the backend's dev mode) a logged-out user can
 * still post, through the dev writer (src/devWriter.js), which sends records straight
 * to our backend. Views ask this module instead of knowing about either.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module writers
 */

import { isEventAuthor } from "./eventOwnership.js";
import { recordWriterFor } from "./repoRecords.js";

/**
 * @typedef {object} Writer
 * @property {string} did - the account id records are written as
 * @property {string|null} [handle] - the account's username, when known
 */

/**
 * Create the writer access for the app.
 * @param {{getAccount: () => (import('./repoRecords.js').XrpcAccount|null)}}
 *   dependencies - getAccount returns the logged-in login method, or null when logged out
 * @returns {{current(): (Writer|null), accountWriter(): (Writer|null),
 *   canEdit(event: object): boolean, enableDemoMode(devWriter: Writer): void,
 *   readonly isDemoMode: boolean}} - the writer for new events (account or demo), the
 *   logged-in account's writer only (subscriptions), edit rights, and the switch that
 *   turns demo posting on
 */
export function createWriters({ getAccount }) {
  if (typeof getAccount !== "function")
    throw new TypeError("createWriters needs a getAccount function");
  let devWriter = null;
  const accountWriter = () => recordWriterFor(getAccount());
  const current = () => accountWriter() ?? devWriter;
  return {
    current,
    accountWriter,
    /**
     * Whether the current writer may edit or delete an event: only its own author
     * can, and never for imported iCal events (see eventOwnership.js).
     * @param {object} event - an EventView
     * @returns {boolean} - true when the edit and delete buttons should show
     */
    canEdit(event) {
      return isEventAuthor(current(), event);
    },
    enableDemoMode(writer) {
      devWriter = writer ?? null;
    },
    get isDemoMode() {
      return devWriter !== null;
    },
  };
}
