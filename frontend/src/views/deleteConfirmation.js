/**
 * The in-page "Delete this event?" panel shown before an event is deleted, used by the
 * compose dialog and the event detail view.
 *
 * It replaces the browser's confirm() box: it is part of the page, so it is styled like
 * the app, screen readers announce it (role="alertdialog"), and it never blocks the
 * page. The panel starts hidden next to the Delete button; Delete shows it and focuses
 * "Confirm delete", Cancel hides it and gives focus back to Delete.
 * @module views/deleteConfirmation
 */

import { createElementTree } from "../dom.js";

/** Visible texts of the panel. */
export const DELETE_CONFIRMATION_TEXT = Object.freeze({
  confirm: "Confirm delete",
  cancel: "Cancel",
  irreversible: "This cannot be undone.",
});

/** data-action values of the panel's buttons (tests and focus restore use them). */
export const DELETE_CONFIRMATION_ACTIONS = Object.freeze({
  confirm: "confirm-delete",
  cancel: "cancel-delete",
});

/**
 * The question the panel asks.
 * @param {unknown} eventName - the event's name (untrusted; shown as plain text)
 * @returns {string} - e.g. "Delete “Taco Night”? This cannot be undone."
 */
export function deleteConfirmationQuestion(eventName) {
  const shownName = typeof eventName === "string" ? eventName : "";
  return `Delete “${shownName}”? ${DELETE_CONFIRMATION_TEXT.irreversible}`;
}

/**
 * Build the hidden confirmation panel. Text is added as text nodes, never as HTML.
 * @param {{eventName: unknown, titleId: string}} panelOptions - the event's name, and
 *   an id for the question, unique on the page (it labels the alertdialog)
 * @returns {HTMLElement} - the panel, hidden until showDeleteConfirmation is wired up
 */
export function buildDeleteConfirmation({ eventName, titleId }) {
  const button = (action, className, label) =>
    createElementTree(
      "button",
      { type: "button", class: className, dataset: { action } },
      label,
    );
  return createElementTree(
    "div",
    {
      class: "delete-confirm",
      hidden: true,
      role: "alertdialog",
      "aria-labelledby": titleId,
    },
    createElementTree(
      "p",
      { id: titleId },
      deleteConfirmationQuestion(eventName),
    ),
    createElementTree(
      "div",
      { class: "card__actions" },
      button(
        DELETE_CONFIRMATION_ACTIONS.confirm,
        "button button--danger",
        DELETE_CONFIRMATION_TEXT.confirm,
      ),
      button(
        DELETE_CONFIRMATION_ACTIONS.cancel,
        "button",
        DELETE_CONFIRMATION_TEXT.cancel,
      ),
    ),
  );
}

/**
 * Connect a Delete button to its confirmation panel.
 * @param {{deleteButton: HTMLButtonElement, panel: HTMLElement,
 *   onConfirm: () => void}} wiring - the button that asks, the panel from
 *   buildDeleteConfirmation, and what to do once the user confirms
 * @returns {void}
 */
export function wireDeleteConfirmation({ deleteButton, panel, onConfirm }) {
  const confirmButton = panel.querySelector(
    `[data-action="${DELETE_CONFIRMATION_ACTIONS.confirm}"]`,
  );
  const cancelButton = panel.querySelector(
    `[data-action="${DELETE_CONFIRMATION_ACTIONS.cancel}"]`,
  );
  deleteButton.setAttribute("aria-expanded", "false");
  deleteButton.addEventListener("click", () => {
    panel.hidden = false;
    deleteButton.setAttribute("aria-expanded", "true");
    confirmButton.focus();
  });
  cancelButton.addEventListener("click", () => {
    panel.hidden = true;
    deleteButton.setAttribute("aria-expanded", "false");
    deleteButton.focus();
  });
  confirmButton.addEventListener("click", () => {
    panel.hidden = true;
    deleteButton.setAttribute("aria-expanded", "false");
    onConfirm();
  });
}
