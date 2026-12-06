/**
 * The compose form's save status: the status-line texts, the "saving" state of the
 * submit button, and the Retry button shown after a failed write.
 * @module views/compose/composeStatus
 */
import { createElementTree } from "../../dom.js";
import { SAVE_ERROR_MESSAGES } from "../../records/eventPublisher.js";

/** Status-line texts of the compose form. */
export const COMPOSE_MESSAGES = Object.freeze({
  loginRequired: "Log in to post events.",
  ...SAVE_ERROR_MESSAGES,
  posting: "Posting to your Bluesky repository…",
  saving: "Saving…",
});

/** Submit-button labels while a write is in flight, and the Retry button's label. */
export const COMPOSE_BUTTON_LABELS = Object.freeze({
  posting: "Posting…",
  saving: "Saving…",
  retry: "Retry",
});

/** The status line's roles: errors interrupt (alert), progress waits (status). */
const STATUS_ROLE = "status";
const ALERT_ROLE = "alert";

/** Selector of the form's submit button. */
const SUBMIT_BUTTON_SELECTOR = "[type=submit]";

/**
 * Show a status message; errors are announced immediately (role="alert").
 * @param {HTMLElement} status - the form's status line
 * @param {string} message - the text to show
 * @param {boolean} [isError] - true for a failure
 * @returns {void}
 */
export function setStatus(status, message, isError = false) {
  if (!status) return;
  status.setAttribute("role", isError ? ALERT_ROLE : STATUS_ROLE);
  status.textContent = String(message ?? "");
}

/**
 * Put the form in its "saving" state: disabled submit button, busy label and status.
 * @param {HTMLFormElement} form - the compose form
 * @param {HTMLElement} status - the form's status line
 * @param {boolean} isEdit - true when an existing event is being edited
 * @returns {() => void} - restores the form once the write has finished
 */
export function showBusyState(form, status, isEdit) {
  const submitButton = form.querySelector(SUBMIT_BUTTON_SELECTOR);
  const idleLabel = submitButton?.textContent ?? "";
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.textContent = isEdit
      ? COMPOSE_BUTTON_LABELS.saving
      : COMPOSE_BUTTON_LABELS.posting;
  }
  form.setAttribute("aria-busy", "true");
  setStatus(
    status,
    isEdit ? COMPOSE_MESSAGES.saving : COMPOSE_MESSAGES.posting,
  );
  return () => {
    if (submitButton) {
      submitButton.disabled = false;
      submitButton.textContent = idleLabel;
    }
    form.removeAttribute("aria-busy");
  };
}

/**
 * A Retry button that submits the form again (shown after a failed write).
 * @param {HTMLFormElement} form - the compose form
 * @returns {HTMLButtonElement} - the button
 */
export function createRetryButton(form) {
  return createElementTree(
    "button",
    {
      type: "button",
      class: "button",
      dataset: { action: "retry" },
      onclick: () => form.requestSubmit(),
    },
    COMPOSE_BUTTON_LABELS.retry,
  );
}
