/**
 * "New group" form in a <dialog> (#17): a host names a group (such as a campus club)
 * and saves it as an app.communitymap.group record in their own account; their events
 * can then be added to it from the compose form.
 *
 * The form checks what was typed with records/groupRecord.js (messages next to each
 * field), then the whole record against the group lexicon (lexicon/validateGroup.js),
 * as the backend will. It is loaded on first use (app.js), like the compose form, so
 * the lexicon validator stays out of the page's first download.
 * @module views/group/groupFormView
 */
import { closeDialog, createElementTree, openDialog } from "../../dom.js";
import { GROUP_LIMITS } from "../../lexicon/groupLimits.js";
import { validateGroup } from "../../lexicon/validateGroup.js";
import { saveErrorMessage } from "../../records/eventPublisher.js";
import {
  buildGroupRecord,
  validateGroupForm,
} from "../../records/groupRecord.js";
import { runInBackground } from "../../util.js";
import { setStatus } from "../compose/composeStatus.js";

/** Id of the dialog's heading (labels the dialog). */
const GROUP_FORM_TITLE_ID = "group-form-title";
/** Starts the id of every field of the form. */
const GROUP_FORM_ID_PREFIX = "group-form-";
/** The form's field names, in display order (also the order errors are focused in). */
export const GROUP_FORM_FIELDS = Object.freeze(["name", "description"]);
/** Rows of the description box. */
const DESCRIPTION_ROWS = 3;
/** Selector of the form's submit button. */
const SUBMIT_BUTTON_SELECTOR = "[type=submit]";
/** Selector of the form's status line. */
const STATUS_SELECTOR = ".form-status";
/**
 * The autocomplete value of every field: the form describes a group, not the person
 * filling it in, so the browser must not offer their own name (as in the compose form).
 */
const GROUP_FIELD_AUTOCOMPLETE = "off";

/** The form's fixed texts. */
export const GROUP_FORM_TEXT = Object.freeze({
  title: "New group",
  nameLabel: "Group name",
  namePlaceholder: "UCSD Hiking Club",
  descriptionLabel: "Description (optional)",
  submit: "Create group",
  cancel: "Cancel",
  creating: "Creating…",
  loginRequired: "Log in to create groups.",
});

/**
 * Everything the group dialog's actions need.
 * @typedef {object} GroupFormContext
 * @property {HTMLDialogElement} dialog - the group dialog
 * @property {() => object|null} getWriter - the writer (account or demo), or null
 * @property {(created: {uri: string, cid?: string, record: object}) => void}
 *   [onCreated] - called with the saved group record
 */

/**
 * The id of a field's input, e.g. "group-form-name".
 * @param {string} fieldName - one of GROUP_FORM_FIELDS
 * @returns {string} - the id
 */
const groupFieldId = (fieldName) => `${GROUP_FORM_ID_PREFIX}${fieldName}`;

/**
 * The id of a field's error slot, e.g. "group-form-name-error".
 * @param {string} fieldName - one of GROUP_FORM_FIELDS
 * @returns {string} - the id
 */
const groupErrorId = (fieldName) => `${groupFieldId(fieldName)}-error`;

/**
 * Wrap one input with its label and error slot (the input is described by the slot).
 * @param {string} fieldName - one of GROUP_FORM_FIELDS; also gives its id
 * @param {string} label - the visible label text
 * @param {HTMLInputElement|HTMLTextAreaElement} input - the input to wrap
 * @returns {HTMLDivElement} - the field's wrapper element
 */
function groupField(fieldName, label, input) {
  input.id = groupFieldId(fieldName);
  input.name = fieldName;
  input.setAttribute("autocomplete", GROUP_FIELD_AUTOCOMPLETE);
  input.setAttribute("aria-describedby", groupErrorId(fieldName));
  return createElementTree(
    "div",
    { class: "field" },
    createElementTree("label", { for: input.id }, label),
    input,
    createElementTree("p", {
      class: "field__error",
      id: groupErrorId(fieldName),
    }),
  );
}

/**
 * Build the group form: name, description, status line, and Create / Cancel buttons.
 * @returns {HTMLFormElement} - the form
 */
export function buildGroupForm() {
  return createElementTree(
    "form",
    { class: "compose group-form", novalidate: true },
    groupField(
      "name",
      GROUP_FORM_TEXT.nameLabel,
      createElementTree("input", {
        required: true,
        maxlength: GROUP_LIMITS.nameMaxGraphemes,
        placeholder: GROUP_FORM_TEXT.namePlaceholder,
      }),
    ),
    groupField(
      "description",
      GROUP_FORM_TEXT.descriptionLabel,
      createElementTree("textarea", {
        rows: DESCRIPTION_ROWS,
        maxlength: GROUP_LIMITS.descriptionMaxGraphemes,
      }),
    ),
    createElementTree("p", { class: "form-status", role: "status" }),
    createElementTree(
      "div",
      { class: "card__actions" },
      createElementTree(
        "button",
        { type: "submit", class: "button button--primary" },
        GROUP_FORM_TEXT.submit,
      ),
      createElementTree(
        "button",
        { type: "button", class: "button", dataset: { action: "cancel" } },
        GROUP_FORM_TEXT.cancel,
      ),
    ),
  );
}

/**
 * Read the typed values from the group form.
 * @param {HTMLFormElement} form - the group form
 * @returns {import('../../records/groupRecord.js').GroupFormValues} - each field's value
 */
export const readGroupForm = (form) =>
  Object.fromEntries(
    GROUP_FORM_FIELDS.map((fieldName) => [
      fieldName,
      form.elements[fieldName]?.value ?? "",
    ]),
  );

/**
 * Show each field's message in its error slot, mark the inputs (in)valid, and focus
 * the first invalid field.
 * @param {HTMLFormElement} form - the group form
 * @param {Record<string, string>} errors - field -> message
 * @returns {void}
 */
export function showGroupFormErrors(form, errors) {
  for (const fieldName of GROUP_FORM_FIELDS) {
    const message = errors[fieldName] ?? "";
    form.querySelector(`#${groupErrorId(fieldName)}`).textContent = message;
    form.elements[fieldName].setAttribute(
      "aria-invalid",
      String(Boolean(message)),
    );
  }
  const firstInvalidField = GROUP_FORM_FIELDS.find(
    (fieldName) => errors[fieldName],
  );
  if (firstInvalidField) form.elements[firstInvalidField].focus();
}

/**
 * The record to save, or null after showing why the typed values cannot be saved.
 * @param {HTMLFormElement} form - the group form
 * @param {HTMLElement} status - the form's status line
 * @returns {object|null} - the group record, or null
 */
function recordFromForm(form, status) {
  const values = readGroupForm(form);
  const errors = validateGroupForm(values);
  showGroupFormErrors(form, errors);
  if (Object.keys(errors).length) return null;
  const record = buildGroupRecord(values);
  const result = validateGroup(record);
  if (result.ok) return record;
  setStatus(status, result.errors[0].message, true);
  return null;
}

/**
 * Validate the form and save the group in the writer's account. A failure is shown
 * in the form; the typed input is kept.
 * @param {GroupFormContext} context - the dialog's dependencies
 * @param {HTMLFormElement} form - the group form
 * @returns {Promise<void>} - resolves once saved, refused or failed
 */
export async function submitGroupForm(context, form) {
  const status = form.querySelector(STATUS_SELECTOR);
  setStatus(status, "");
  const record = recordFromForm(form, status);
  if (!record) return;
  const writer = context.getWriter();
  if (typeof writer?.createGroup !== "function") {
    setStatus(status, GROUP_FORM_TEXT.loginRequired, true);
    return;
  }
  const submitButton = form.querySelector(SUBMIT_BUTTON_SELECTOR);
  submitButton.disabled = true;
  setStatus(status, GROUP_FORM_TEXT.creating);
  try {
    const { uri, cid } = await writer.createGroup(record);
    closeDialog(context.dialog);
    context.onCreated?.({ uri, cid, record });
  } catch (error) {
    setStatus(status, saveErrorMessage(error), true);
  } finally {
    submitButton.disabled = false;
  }
}

/**
 * Open an empty group form. Does nothing while the dialog is already open (so a second
 * click cannot wipe what was typed).
 * @param {GroupFormContext} context - the dialog's dependencies
 * @returns {void}
 */
export function openGroupForm(context) {
  if (context.dialog.open) return;
  const form = buildGroupForm();
  form.addEventListener("submit", (submitEvent) => {
    submitEvent.preventDefault();
    runInBackground(submitGroupForm(context, form), "Creating the group");
  });
  form.querySelector("[data-action=cancel]").onclick = () =>
    closeDialog(context.dialog);
  context.dialog.replaceChildren(
    createElementTree("h2", { id: GROUP_FORM_TITLE_ID }, GROUP_FORM_TEXT.title),
    form,
  );
  openDialog(context.dialog);
  form.elements.name.focus();
}

/**
 * Create the "New group" dialog controller.
 * @param {{getWriter: () => object|null,
 *   onCreated?: (created: {uri: string, cid?: string, record: object}) => void}}
 *   dependencies - the writer to save with, and what to do once the group is saved
 * @returns {{open(): void, element: HTMLDialogElement}} - opens the form
 */
export function createGroupFormView({ getWriter, onCreated }) {
  if (typeof getWriter !== "function")
    throw new TypeError("createGroupFormView needs a getWriter function");
  const dialog = createElementTree("dialog", {
    class: "dialog",
    "aria-labelledby": GROUP_FORM_TITLE_ID,
  });
  const context = { dialog, getWriter, onCreated };
  return { open: () => openGroupForm(context), element: dialog };
}
