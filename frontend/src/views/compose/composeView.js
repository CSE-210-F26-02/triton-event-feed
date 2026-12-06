/**
 * Create / edit event form in a <dialog>, validated client-side against the event
 * record's schema (its lexicon, lexicons/app/communitymap/event.json). Saving and
 * deleting the records is done by src/records/eventPublisher.js; this view only collects
 * the input, checks it and shows the outcome.
 *
 * The form (#6) lets a host enter start and end times in Pacific, Central or Eastern
 * time (src/events/eventTimeZones.js), counts the description's characters as they type,
 * shows each field's problem inline once the field has been visited (and announces it
 * to screen readers), and warns before unsaved changes are lost
 * (views/unsavedChangesGuard.js). The form's elements are built by composeForm.js, its
 * values checked by composeValidation.js and its errors shown by
 * composeLiveValidation.js; the save status lives in composeStatus.js.
 * @module views/compose/composeView
 */
import { closeDialog, createElementTree, openDialog } from "../../dom.js";
import {
  createWriteState,
  publishEvent,
  saveErrorMessage,
  unpublishEvent,
} from "../../records/eventPublisher.js";
import { runInBackground } from "../../util.js";
import {
  NOT_EVENT_AUTHOR_MESSAGES,
  isEventAuthor,
} from "../../records/eventOwnership.js";
import { wireDeleteConfirmation } from "../deleteConfirmation.js";
import { guardUnsavedChanges } from "../unsavedChangesGuard.js";
import {
  buildForm,
  fillGroupChoices,
  readForm,
  readGroupReference,
} from "./composeForm.js";
import {
  createAddressSearchRequest,
  wireAddressSuggestions,
} from "./addressSuggestions.js";
import { editBaseFor, validateForm } from "./composeValidation.js";
import { fillFormPosition } from "./formPosition.js";
import {
  createPlaceSearchRequest,
  wirePlaceSuggestions,
} from "./placeSuggestions.js";
import {
  createLiveValidation,
  showErrors,
  wireLiveValidation,
} from "./composeLiveValidation.js";
import {
  COMPOSE_MESSAGES,
  createRetryButton,
  setStatus,
  showBusyState,
} from "./composeStatus.js";

/** Id of the dialog's heading (labels the dialog). */
const COMPOSE_TITLE_ID = "compose-title";

/** The dialog's heading, for a new event and when editing one. */
const COMPOSE_TITLES = Object.freeze({
  create: "Create event",
  edit: "Edit event",
});

/** Descriptions of the background tasks, for runInBackground's error log. */
const BACKGROUND_TASK_NAMES = Object.freeze({
  save: "Saving the event",
  delete: "Deleting the event",
  groups: "Loading your groups",
});

/** Prefix of the toast shown when deleting fails. */
const DELETE_FAILED_PREFIX = "Could not delete: ";

/**
 * Everything the compose dialog's actions need, shared by every form it opens.
 * @typedef {object} ComposeContext
 * @property {HTMLDialogElement} dialog - the compose dialog
 * @property {() => object|null} getWriter - the logged-in account's writer, or null
 * @property {(authorDid: string) => Promise<object[]>} [listOwnGroups] - the groups an
 *   account created (#17), offered in the group choice
 * @property {{request(): Promise<{lat: number, lng: number}>}} [geo] - device location
 * @property {(query: string) => Promise<unknown>} [searchPlaces] - places in the
 *   campus whose name matches what was typed (GET /api/places), suggested for the
 *   location name
 * @property {(query: string) => Promise<unknown>} [searchAddresses] - street
 *   addresses anywhere matching what was typed (GET /api/addresses), suggested for
 *   the address
 * @property {(saved: object) => void} [onSaved] - called with the saved event
 * @property {(uri: string) => void} [onDeleted] - called with the deleted event's uri
 * @property {(message: string, options?: object) => void} toast - shows a message
 * @property {(message: string) => boolean} confirmImpl - asks before discarding changes
 */

/**
 * One open form and the state its buttons share.
 * @typedef {object} ComposeFormState
 * @property {HTMLFormElement} form - the compose form
 * @property {object|null} event - the event being edited, or null for a new one
 * @property {HTMLElement} status - the form's status line
 * @property {import('../../records/eventPublisher.js').WriteState} writeState - what
 *   this dialog has already written
 * @property {import('../unsavedChangesGuard.js').UnsavedChangesGuard} guard - closes
 *   the dialog, asking first when there are unsaved changes
 * @property {ReturnType<typeof createLiveValidation>} liveValidation - live checks
 */

/**
 * Fill the map position from the device's location ("Use my location").
 * @param {HTMLFormElement} form - the compose form
 * @param {HTMLElement} status - the form's status line, for a location failure
 * @param {{request(): Promise<{lat: number, lng: number}>}|undefined} geo - device
 *   location
 * @returns {Promise<void>} - resolves once the fields are filled (or it failed)
 */
export async function fillDeviceLocation(form, status, geo) {
  if (typeof geo?.request !== "function") return;
  try {
    fillFormPosition(form, await geo.request());
  } catch (error) {
    status.textContent = error?.message ?? String(error);
  }
}

/**
 * The account to save with, or null after showing why it cannot save: nobody is logged
 * in, or (when editing) the logged-in account did not post the event. The account may
 * have changed since the form was opened.
 * @param {ComposeContext} context - the dialog's dependencies
 * @param {ComposeFormState} formState - the open form
 * @returns {object|null} - the writer, or null
 */
function writerAllowedToSave(context, { event, status }) {
  const writer = context.getWriter();
  if (!writer) {
    setStatus(status, COMPOSE_MESSAGES.loginRequired, true);
    return null;
  }
  if (event && !isEventAuthor(writer, event)) {
    setStatus(status, NOT_EVENT_AUTHOR_MESSAGES.edit, true);
    return null;
  }
  return writer;
}

/**
 * Validate the form and save the event (and its listener) in the host's account.
 * A failure is shown in the form with a Retry button; the typed input is kept.
 * @param {ComposeContext} context - the dialog's dependencies
 * @param {ComposeFormState} formState - the open form
 * @returns {Promise<void>} - resolves once saved, refused or failed
 */
export async function submitComposeForm(context, formState) {
  const { form, event, status, writeState, guard } = formState;
  form.querySelector("[data-action=retry]")?.remove();
  const values = readForm(form);
  const { record, errors } = validateForm(values, {
    ...editBaseFor(event),
    group: readGroupReference(form),
  });
  showErrors(form, errors);
  if (Object.keys(errors).length) return;
  const writer = writerAllowedToSave(context, formState);
  if (!writer) return;
  const restoreForm = showBusyState(form, status, Boolean(event));
  try {
    const savedEvent = await publishEvent({
      writer,
      event,
      record,
      hashtag: values.hashtag,
      writeState,
    });
    guard.dismiss();
    context.onSaved?.(savedEvent);
  } catch (error) {
    setStatus(status, saveErrorMessage(error), true);
    status.after(createRetryButton(form));
  } finally {
    restoreForm();
  }
}

/**
 * Delete an event from the host's account. Callers ask first: the compose form and
 * the detail view each show an in-page confirmation (deleteConfirmation.js).
 * @param {ComposeContext} context - the dialog's dependencies
 * @param {object} event - the event to delete
 * @returns {Promise<void>} - resolves once it is deleted (or the delete failed)
 */
export async function removeComposedEvent(context, event) {
  const writer = context.getWriter();
  if (!writer || !event) return;
  if (!isEventAuthor(writer, event)) {
    context.toast(NOT_EVENT_AUTHOR_MESSAGES.delete, { kind: "error" });
    return;
  }
  try {
    await unpublishEvent(writer, event);
    closeDialog(context.dialog);
    context.onDeleted?.(event.uri);
  } catch (error) {
    context.toast(`${DELETE_FAILED_PREFIX}${error?.message ?? error}`, {
      kind: "error",
    });
  }
}

/**
 * Submit the form when it is not already saving, re-checking it once the write ends.
 * @param {ComposeContext} context - the dialog's dependencies
 * @param {ComposeFormState} formState - the open form
 * @returns {void}
 */
function startSaving(context, formState) {
  const { writeState, liveValidation } = formState;
  if (writeState.saving) return;
  writeState.saving = true;
  const saving = submitComposeForm(context, formState).finally(() => {
    writeState.saving = false;
    if (context.dialog.open) liveValidation.refresh();
  });
  runInBackground(saving, BACKGROUND_TASK_NAMES.save);
}

/**
 * Make the location name suggest places and the address suggest street addresses;
 * picking either re-checks the fields it filled.
 * @param {ComposeContext} context - the dialog's dependencies
 * @param {ComposeFormState} formState - the open form
 * @returns {void}
 */
function wireLocationSuggestions(context, { form, liveValidation }) {
  const refreshValidation = () => liveValidation.refresh();
  wirePlaceSuggestions({
    form,
    searchPlaces: context.searchPlaces,
    onPlacePicked: refreshValidation,
  });
  wireAddressSuggestions({
    form,
    searchAddresses: context.searchAddresses,
    onAddressPicked: refreshValidation,
  });
}

/**
 * Connect the form's submit, Cancel, "Use my location" and Delete buttons, and the
 * location suggestions.
 * @param {ComposeContext} context - the dialog's dependencies
 * @param {ComposeFormState} formState - the open form
 * @returns {void}
 */
function wireFormActions(context, formState) {
  const { form, event, status, guard, liveValidation } = formState;
  form.addEventListener("submit", (submitEvent) => {
    submitEvent.preventDefault();
    startSaving(context, formState);
  });
  form.querySelector("[data-action=cancel]").onclick = guard.requestClose;
  form.querySelector("[data-action=locate]").onclick = async () => {
    await fillDeviceLocation(form, status, context.geo);
    liveValidation.refresh();
  };
  wireLocationSuggestions(context, formState);
  const deleteButton = form.querySelector("[data-action=delete]");
  if (deleteButton)
    wireDeleteConfirmation({
      deleteButton,
      panel: form.querySelector(".delete-confirm"),
      onConfirm: () =>
        runInBackground(
          removeComposedEvent(context, event),
          BACKGROUND_TASK_NAMES.delete,
        ),
    });
}

/**
 * Build a form and the state its buttons share: the write state, the unsaved-changes
 * guard (comparing against the values it opened with) and the live validation.
 * @param {ComposeContext} context - the dialog's dependencies
 * @param {object|null} event - the event to edit, or null for a new one
 * @returns {ComposeFormState} - the open form's state
 */
function createComposeFormState(context, event) {
  const form = buildForm(event);
  const writeState = createWriteState();
  const initialValues = JSON.stringify(readForm(form));
  const guard = guardUnsavedChanges({
    dialog: context.dialog,
    hasUnsavedChanges: () => JSON.stringify(readForm(form)) !== initialValues,
    isSaving: () => writeState.saving,
    confirmDiscard: context.confirmImpl,
    closeDialog: () => closeDialog(context.dialog),
  });
  const liveValidation = createLiveValidation({ form, event, writeState });
  const status = form.querySelector(".form-status");
  return { form, event, status, writeState, guard, liveValidation };
}

/**
 * Offer the writer's own groups in the form's group choice once they have loaded. The
 * form keeps working without them ("None" and the event's current group stay offered).
 * @param {ComposeContext} context - the dialog's dependencies
 * @param {HTMLFormElement} form - the compose form
 * @returns {Promise<void>} - resolves once the choices are filled (or loading failed)
 */
export async function loadGroupChoices(context, form) {
  const writerDid = context.getWriter()?.did;
  if (!writerDid || typeof context.listOwnGroups !== "function") return;
  try {
    const ownGroups = await context.listOwnGroups(writerDid);
    if (Array.isArray(ownGroups)) fillGroupChoices(form, ownGroups);
  } catch {
    // The groups are optional: without them the form offers "None" and the event's
    // current group only.
  }
}

/**
 * Open the form for a new event, or pre-filled to edit one. Does nothing while the
 * dialog is already open (so a second click cannot wipe a draft).
 * @param {ComposeContext} context - the dialog's dependencies
 * @param {object|null} [event] - the event to edit, or null for a new one
 * @returns {void}
 */
export function openComposeForm(context, event = null) {
  if (context.dialog.open) return;
  const formState = createComposeFormState(context, event);
  wireLiveValidation(formState.form, formState.liveValidation);
  wireFormActions(context, formState);
  runInBackground(
    loadGroupChoices(context, formState.form),
    BACKGROUND_TASK_NAMES.groups,
  );
  context.dialog.replaceChildren(
    createElementTree(
      "h2",
      { id: COMPOSE_TITLE_ID },
      event ? COMPOSE_TITLES.edit : COMPOSE_TITLES.create,
    ),
    formState.form,
  );
  openDialog(context.dialog);
}

/**
 * Create the compose dialog controller.
 * @param {{getWriter: () => object|null, geo?: {request(): Promise<{lat: number, lng: number}>},
 *   listOwnGroups?: (authorDid: string) => Promise<object[]>,
 *   api?: {getJson: (path: string, params?: object) => Promise<{data: unknown}>},
 *   onSaved?: (saved: {uri: string, cid?: string, record: object, isNew: boolean}) => void,
 *   onDeleted?: (uri: string) => void,
 *   toast?: (message: string, options?: object) => void,
 *   confirmImpl?: (message: string) => boolean}} dependencies - `onSaved` gets the
 *   written record's address (uri) and fingerprint (cid), the record itself and whether
 *   it is a new event, so the app can show it before it is indexed. `api` (the
 *   AppView client) is asked for places to suggest for the location name.
 *   `confirmImpl` asks before discarding unsaved changes (deleting asks in the page).
 * @returns {{open(event?: object|null): void, remove(event: object): Promise<void>,
 *   element: HTMLDialogElement}} - the compose view: opens the form, deletes an event
 */
export function createComposeView({
  getWriter,
  geo,
  listOwnGroups,
  api,
  onSaved,
  onDeleted,
  toast = () => {},
  confirmImpl = (message) => globalThis.confirm(message),
}) {
  const dialog = createElementTree("dialog", {
    class: "dialog",
    "aria-labelledby": COMPOSE_TITLE_ID,
  });
  const context = {
    dialog,
    getWriter,
    geo,
    listOwnGroups,
    searchPlaces: createPlaceSearchRequest(api),
    searchAddresses: createAddressSearchRequest(api),
    onSaved,
    onDeleted,
    toast: toast ?? (() => {}),
    confirmImpl: confirmImpl ?? ((message) => globalThis.confirm(message)),
  };
  return {
    open: (event = null) => openComposeForm(context, event),
    remove: (event) => removeComposedEvent(context, event),
    element: dialog,
  };
}
