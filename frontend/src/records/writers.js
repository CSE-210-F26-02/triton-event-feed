/**
 * Who saves the records the user creates, and which events they may change.
 *
 * Normally that is the login method the user is logged in with: it writes to their
 * own account (their PDS). In demo mode (the backend's dev mode) a logged-out user can
 * still post, through the dev writer (devWriter.js), which sends records straight
 * to our backend. Views ask this module instead of knowing about either.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module records/writers
 */

import { isEventAuthor } from "./eventOwnership.js";
import { recordWriterFor } from "./accountWriter.js";

/**
 * @typedef {object} Writer
 * @property {string} did - the account id records are written as
 * @property {string|null} [handle] - the account's username, when known
 */

/**
 * Create the writer access for the app.
 * @param {{getAccount: () => (import('./accountWriter.js').XrpcAccount|null)}}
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
  /**
   * The logged-in account's writer, never the demo writer.
   * @returns {Writer|null} - the account writer, or null while logged out
   */
  const accountWriter = () => recordWriterFor(getAccount());
  /**
   * The writer for new events: the logged-in account's, else the demo writer.
   * @returns {Writer|null} - the writer, or null when neither is available
   */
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
    /**
     * Turn demo posting on with the given dev writer (null turns it off).
     * @param {Writer|null} writer - the dev writer (devWriter.js)
     * @returns {void}
     */
    enableDemoMode(writer) {
      devWriter = writer ?? null;
    },
    /**
     * Whether demo posting is on.
     * @returns {boolean} - true once enableDemoMode got a writer
     */
    get isDemoMode() {
      return devWriter !== null;
    },
  };
}
