/**
 * Warn before an open form dialog with unsaved changes is closed or left (#6): Cancel,
 * Escape, reloading or closing the tab, and in-app navigation (a hash change, which is
 * how this app routes) all ask first. Answering "no" keeps the draft exactly as typed.
 *
 * Every listener is tied to one AbortController, so release() removes them all at once
 * when the dialog closes, however it closes.
 * @module views/unsavedChangesGuard
 */

/** The question asked before unsaved changes are thrown away. */
export const DISCARD_CHANGES_PROMPT = "Discard unsaved changes?";

/**
 * @typedef {object} UnsavedChangesOptions
 * @property {HTMLDialogElement} dialog - the dialog holding the form
 * @property {() => boolean} hasUnsavedChanges - true when the form differs from how it
 *   was opened
 * @property {() => boolean} isSaving - true while a save is in flight (closing then
 *   would lose track of the write, so it is refused)
 * @property {(message: string) => boolean} confirmDiscard - asks the user; true = discard
 * @property {() => void} closeDialog - closes the dialog
 * @property {Window} [browserWindow] - the window to listen on (tests pass a stand-in)
 * @property {History} [browserHistory] - used to put the URL back after a refused
 *   navigation
 */

/**
 * @typedef {object} UnsavedChangesGuard
 * @property {() => void} requestClose - close the dialog if the user agrees (or there
 *   is nothing to lose)
 * @property {() => void} dismiss - close the dialog without asking (after a save)
 * @property {() => void} release - stop guarding (removes every listener)
 */

/**
 * Whether the dialog may close now: never mid-save, and only after the user agrees to
 * discard any unsaved changes.
 * @param {UnsavedChangesOptions} options - the guard's options
 * @returns {boolean} - true when closing is allowed
 */
function mayClose({ hasUnsavedChanges, isSaving, confirmDiscard }) {
  if (isSaving()) return false;
  return !hasUnsavedChanges() || confirmDiscard(DISCARD_CHANGES_PROMPT);
}

/**
 * Route Escape (the dialog's "cancel" event) through the guard instead of closing.
 * @param {HTMLDialogElement} dialog - the guarded dialog
 * @param {() => void} requestClose - closes it if allowed
 * @param {AbortSignal} signal - removes the listener when aborted
 * @returns {void}
 */
function guardEscapeKey(dialog, requestClose, signal) {
  dialog.addEventListener(
    "cancel",
    (cancelEvent) => {
      cancelEvent.preventDefault();
      requestClose();
    },
    { signal },
  );
}

/**
 * Ask the browser to confirm leaving the page while the open form has unsaved changes.
 * @param {UnsavedChangesOptions} options - the guard's options
 * @param {AbortSignal} signal - removes the listener when aborted
 * @returns {void}
 */
function guardPageUnload(options, signal) {
  const { dialog, hasUnsavedChanges, browserWindow } = options;
  browserWindow.addEventListener(
    "beforeunload",
    (unloadEvent) => {
      if (!dialog.isConnected || !dialog.open || !hasUnsavedChanges()) return;
      unloadEvent.preventDefault();
      // Older browsers only prompt when returnValue is set as well.
      unloadEvent.returnValue = true;
    },
    { signal },
  );
}

/**
 * Check in-app navigation (a hash change) with the guard before the router sees it. The
 * listener runs in the capture phase so it can stop the router's listener; a refused
 * navigation puts the previous URL back without adding a history entry.
 * @param {UnsavedChangesOptions} options - the guard's options
 * @param {() => void} dismiss - closes the dialog without asking again
 * @param {AbortSignal} signal - removes the listener when aborted
 * @returns {void}
 */
function guardHashNavigation(options, dismiss, signal) {
  const { dialog, browserWindow, browserHistory } = options;
  browserWindow.addEventListener(
    "hashchange",
    (navigation) => {
      if (!dialog.isConnected || !dialog.open || !navigation.oldURL) return;
      if (mayClose(options)) {
        dismiss();
        return;
      }
      navigation.stopImmediatePropagation();
      browserHistory.replaceState(browserHistory.state, "", navigation.oldURL);
    },
    { capture: true, signal },
  );
}

/**
 * Start guarding a just-opened form dialog against losing unsaved changes.
 * @param {UnsavedChangesOptions} options - the dialog, how to tell whether it has
 *   unsaved changes or is saving, how to ask, and how to close it
 * @returns {UnsavedChangesGuard} - closes the dialog (asking first, or not) and stops
 *   the guard
 * @throws {TypeError} when a required option is missing
 */
export function guardUnsavedChanges(options) {
  const guardOptions = {
    browserWindow: globalThis.window,
    browserHistory: globalThis.history,
    ...options,
  };
  for (const required of ["hasUnsavedChanges", "isSaving", "confirmDiscard"])
    if (typeof guardOptions[required] !== "function")
      throw new TypeError(`guardUnsavedChanges needs ${required}()`);
  if (!guardOptions.dialog || typeof guardOptions.closeDialog !== "function")
    throw new TypeError("guardUnsavedChanges needs a dialog and closeDialog()");
  const listeners = new AbortController();
  const release = () => listeners.abort();
  const dismiss = () => {
    release();
    guardOptions.closeDialog();
  };
  const requestClose = () => {
    if (mayClose(guardOptions)) dismiss();
  };
  const { signal } = listeners;
  guardEscapeKey(guardOptions.dialog, requestClose, signal);
  guardPageUnload(guardOptions, signal);
  guardHashNavigation(guardOptions, dismiss, signal);
  guardOptions.dialog.addEventListener("close", release, { signal });
  return { requestClose, dismiss, release };
}
