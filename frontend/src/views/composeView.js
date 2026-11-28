/**
 * Create / edit event form in a <dialog>, validated client-side against the event
 * record's schema (its lexicon, lexicons/app/communitymap/event.json).
 * @module views/composeView
 */
import { closeDialog, createElementTree, openDialog } from "../dom.js";
import {
  buildEventRecord,
  parseAtUri,
  validateEventRecord,
  validateHashtag,
} from "../records.js";
import { runInBackground } from "../util.js";

/**
 * ISO timestamp → value for <input type="datetime-local"> in local time.
 * @param {string} isoDateTime
 * @returns {string}
 */
export function isoToLocalInput(isoDateTime) {
  if (!isoDateTime) return "";
  const date = new Date(isoDateTime);
  const padToTwoDigits = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${padToTwoDigits(date.getMonth() + 1)}-${padToTwoDigits(date.getDate())}T${padToTwoDigits(date.getHours())}:${padToTwoDigits(date.getMinutes())}`;
}

/**
 * datetime-local value (local time) → ISO string, or "" if empty/invalid.
 * @param {string} value
 * @returns {string}
 */
export function localInputToIso(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}

const FIELDS = [
  "name",
  "description",
  "startsAt",
  "endsAt",
  "locationName",
  "address",
  "lat",
  "lng",
  "tags",
  "group",
  "hashtag",
];

/**
 * Read raw values from the compose form.
 * @param {HTMLFormElement} form
 * @returns {Record<string, string>}
 */
export function readForm(form) {
  return Object.fromEntries(
    FIELDS.map((fieldName) => [
      fieldName,
      form.elements[fieldName]?.value ?? "",
    ]),
  );
}

/**
 * Turn form values into a record and validate it.
 * Error keys are form field names (coords errors are reported on "lat").
 * @param {Record<string, string>} values
 * @param {{createdAt?: string, sourceUrl?: string}} [base] preserved fields when editing
 * @returns {{record: object, errors: Record<string, string>}}
 */
export function validateForm(values, base = {}) {
  const record = buildEventRecord({
    ...values,
    startsAt: localInputToIso(values.startsAt),
    endsAt: localInputToIso(values.endsAt),
    createdAt: base.createdAt,
    sourceUrl: base.sourceUrl,
  });
  const errors = validateEventRecord(record);
  const partialCoords =
    Boolean(values.lat?.trim()) !== Boolean(values.lng?.trim());
  if (partialCoords)
    errors.coords = "Enter both latitude and longitude, or neither.";
  if (errors.coords) {
    errors.lat = errors.coords;
    delete errors.coords;
  }
  const tagError = validateHashtag(values.hashtag);
  if (tagError) errors.hashtag = tagError;
  return { record, errors };
}

function field(name, label, input, hint) {
  input.id = `c-${name}`;
  input.name = name;
  return createElementTree(
    "div",
    { class: "field" },
    createElementTree("label", { for: input.id }, label),
    hint &&
      createElementTree("p", { class: "hint", id: `c-${name}-hint` }, hint),
    input,
    createElementTree("p", { class: "field__error", id: `c-${name}-err` }),
  );
}

/**
 * Show errors next to fields (aria-invalid + aria-describedby) and focus the first one.
 * @param {HTMLFormElement} form
 * @param {Record<string, string>} errors
 */
export function showErrors(form, errors) {
  for (const fieldName of FIELDS) {
    const input = form.elements[fieldName];
    const error = form.querySelector(`#c-${fieldName}-err`);
    if (!input || !error) continue;
    const message = errors[fieldName] || "";
    error.textContent = message;
    input.setAttribute("aria-invalid", String(Boolean(message)));
    const hint = form.querySelector(`#c-${fieldName}-hint`)
      ? `c-${fieldName}-hint `
      : "";
    input.setAttribute("aria-describedby", `${hint}c-${fieldName}-err`.trim());
  }
  const firstInvalidField = FIELDS.find((fieldName) => errors[fieldName]);
  if (firstInvalidField) form.elements[firstInvalidField].focus();
}

/**
 * Build the compose form element (pre-filled when editing).
 * @param {object|null} event EventView being edited, or null for a new event
 * @returns {HTMLFormElement}
 */
export function buildForm(event) {
  const eventLocation = event?.location || {};
  const input = (attributes) => createElementTree("input", attributes);
  return createElementTree(
    "form",
    { class: "compose", novalidate: true },
    field(
      "name",
      "Event name",
      input({ required: true, maxlength: 200, value: event?.name ?? "" }),
    ),
    field(
      "description",
      "Description",
      createElementTree("textarea", {
        rows: 4,
        maxlength: 3000,
        value: event?.description ?? "",
      }),
    ),
    createElementTree(
      "div",
      { class: "field-row" },
      field(
        "startsAt",
        "Starts",
        input({
          type: "datetime-local",
          required: true,
          value: isoToLocalInput(event?.startsAt),
        }),
      ),
      field(
        "endsAt",
        "Ends",
        input({
          type: "datetime-local",
          required: true,
          value: isoToLocalInput(event?.endsAt),
        }),
      ),
    ),
    field(
      "locationName",
      "Location name",
      input({
        required: true,
        maxlength: 200,
        value: eventLocation.name ?? "",
        placeholder: "Price Center East",
      }),
    ),
    field(
      "address",
      "Address (optional)",
      input({ maxlength: 300, value: eventLocation.address ?? "" }),
    ),
    createElementTree(
      "div",
      { class: "field-row" },
      field(
        "lat",
        "Latitude (optional)",
        input({ inputmode: "decimal", value: eventLocation.lat ?? "" }),
      ),
      field(
        "lng",
        "Longitude (optional)",
        input({ inputmode: "decimal", value: eventLocation.lng ?? "" }),
      ),
    ),
    createElementTree(
      "button",
      { type: "button", class: "btn", dataset: { action: "locate" } },
      "Use my location",
    ),
    field(
      "tags",
      "Tags",
      input({
        value: (event?.tags || []).join(", "),
        placeholder: "free food, music",
      }),
      "Comma-separated, up to 10.",
    ),
    field(
      "group",
      "Group / org (optional)",
      input({ maxlength: 100, value: event?.group ?? "" }),
    ),
    field(
      "hashtag",
      "Sync from Bluesky hashtag (optional)",
      input({ maxlength: 64, placeholder: "ucsdhackathon" }),
      "Your Bluesky posts with this hashtag appear as updates on the event.",
    ),
    createElementTree("p", { class: "form-status", role: "status" }),
    createElementTree(
      "div",
      { class: "card__actions" },
      createElementTree(
        "button",
        { type: "submit", class: "btn btn--primary" },
        event ? "Save changes" : "Create event",
      ),
      event &&
        createElementTree(
          "button",
          {
            type: "button",
            class: "btn btn--danger",
            dataset: { action: "delete" },
          },
          "Delete",
        ),
      createElementTree(
        "button",
        { type: "button", class: "btn", dataset: { action: "cancel" } },
        "Cancel",
      ),
    ),
  );
}

/**
 * XRPC error names (XrpcError.error) meaning the user's login session is no longer
 * valid, so they must log in again before the write can succeed.
 */
const SESSION_ERROR_NAMES = new Set([
  "ExpiredToken",
  "InvalidToken",
  "AuthenticationRequired",
]);

/** The message the account writer throws when nobody is logged in (atproto.js). */
const NOT_LOGGED_IN_MESSAGE = "Not logged in";

/** Status-line texts of the compose form. */
export const COMPOSE_MESSAGES = Object.freeze({
  loginRequired: "Log in to post events.",
  sessionExpired: "Your session expired. Log in again, then retry.",
  networkError: "Network error: check your connection and retry.",
  posting: "Posting to your Bluesky repository…",
  saving: "Saving…",
  unknownError: "unknown error",
});

/** Submit-button labels while a write is in flight. */
const POSTING_BUTTON_LABEL = "Posting…";
const SAVING_BUTTON_LABEL = "Saving…";
const RETRY_BUTTON_LABEL = "Retry";

/**
 * User-facing message for a failed write to the user's account (on their PDS).
 * @param {Error & {status?: number, error?: string}} error what the writer threw
 * @returns {string}
 */
export function saveErrorMessage(error) {
  if (
    error?.message === NOT_LOGGED_IN_MESSAGE ||
    SESSION_ERROR_NAMES.has(error?.error)
  )
    return COMPOSE_MESSAGES.sessionExpired;
  // fetch() rejects with a TypeError when the network is unreachable.
  if (error instanceof TypeError) return COMPOSE_MESSAGES.networkError;
  return `Could not save: ${error?.message || COMPOSE_MESSAGES.unknownError}`;
}

/**
 * Show a status message; errors are announced immediately (role="alert").
 * @param {HTMLElement} status the form's status line
 * @param {string} message the text to show
 * @param {boolean} [isError] true for a failure
 * @returns {void}
 */
function setStatus(status, message, isError = false) {
  status.setAttribute("role", isError ? "alert" : "status");
  status.textContent = message;
}

/**
 * What one compose dialog has already written, so a retry never repeats a write.
 * @typedef {object} WriteState
 * @property {boolean} saving true while a submit is in flight (blocks double submits)
 * @property {{uri: string, cid?: string}|null} savedEvent the event write's result,
 *   once it reached the user's account
 * @property {boolean} listenerSaved true once the hashtag listener was saved
 */

/**
 * Save the event record and its listener, skipping any write that already succeeded on
 * an earlier attempt (e.g. when only the listener failed), so a retry never creates a
 * duplicate event.
 * @param {object} writer the account writer (createEvent, updateEvent, createListener)
 * @param {object|null} event the event being edited, or null for a new one
 * @param {object} record the validated app.communitymap.event record
 * @param {string} hashtag the listener hashtag typed in the form ("" for none)
 * @param {WriteState} writeState updated in place with what has been saved
 * @returns {Promise<void>}
 */
async function writeEventOnce(writer, event, record, hashtag, writeState) {
  writeState.savedEvent ??= event
    ? await writer.updateEvent(parseAtUri(event.uri).recordKey, record)
    : await writer.createEvent(record);
  if (hashtag.trim() && !writeState.listenerSaved) {
    await writer.createListener(writeState.savedEvent.uri, hashtag);
    writeState.listenerSaved = true;
  }
}

/**
 * Put the form in its "saving" state: disabled submit button, busy label and status.
 * @param {HTMLFormElement} form
 * @param {HTMLElement} status the form's status line
 * @param {boolean} isEdit true when an existing event is being edited
 * @returns {() => void} restores the form once the write has finished
 */
function showBusyState(form, status, isEdit) {
  const button = form.querySelector("[type=submit]");
  const idleLabel = button.textContent;
  button.disabled = true;
  button.textContent = isEdit ? SAVING_BUTTON_LABEL : POSTING_BUTTON_LABEL;
  form.setAttribute("aria-busy", "true");
  setStatus(
    status,
    isEdit ? COMPOSE_MESSAGES.saving : COMPOSE_MESSAGES.posting,
  );
  return () => {
    button.disabled = false;
    button.textContent = idleLabel;
    form.removeAttribute("aria-busy");
  };
}

/**
 * A Retry button that submits the form again (shown after a failed write).
 * @param {HTMLFormElement} form
 * @returns {HTMLButtonElement}
 */
function createRetryButton(form) {
  return createElementTree(
    "button",
    {
      type: "button",
      class: "btn",
      dataset: { action: "retry" },
      onclick: () => form.requestSubmit(),
    },
    RETRY_BUTTON_LABEL,
  );
}

/**
 * Create the compose dialog controller.
 * @param {{getWriter: () => object|null, geo?: {request(): Promise<{lat: number, lng: number}>},
 *   onSaved?: (saved: {uri: string, cid?: string, record: object, isNew: boolean}) => void,
 *   onDeleted?: (uri: string) => void,
 *   toast?: (message: string, o?: object) => void, confirmImpl?: (message: string) => boolean}} deps
 *   `onSaved` gets the written record's address (uri) and fingerprint (cid), the record
 *   itself and whether it is a new event, so the app can show it before it is indexed
 * @returns {{open(event?: object|null): void, remove(event: object): Promise<void>, element: HTMLDialogElement}}
 */
export function createComposeView({
  getWriter,
  geo,
  onSaved,
  onDeleted,
  toast = () => {},
  confirmImpl = (message) => globalThis.confirm(message),
}) {
  const dialog = createElementTree("dialog", {
    class: "dialog",
    "aria-labelledby": "compose-title",
  });

  function open(event = null) {
    const form = buildForm(event);
    const status = form.querySelector(".form-status");
    /** @type {WriteState} */
    const writeState = {
      saving: false,
      savedEvent: null,
      listenerSaved: false,
    };
    form.addEventListener("submit", (submitEvent) => {
      submitEvent.preventDefault();
      if (writeState.saving) return;
      writeState.saving = true;
      const saving = submit(form, event, status, writeState).finally(() => {
        writeState.saving = false;
      });
      runInBackground(saving, "Saving the event");
    });
    form.querySelector("[data-action=cancel]").onclick = () =>
      closeDialog(dialog);
    form.querySelector("[data-action=locate]").onclick = () =>
      locate(form, status);
    const deleteButton = form.querySelector("[data-action=delete]");
    if (deleteButton) deleteButton.onclick = () => remove(event);
    dialog.replaceChildren(
      createElementTree(
        "h2",
        { id: "compose-title" },
        event ? "Edit event" : "New event",
      ),
      form,
    );
    openDialog(dialog);
  }

  async function locate(form, status) {
    try {
      const position = await geo.request();
      form.elements.lat.value = position.lat.toFixed(6);
      form.elements.lng.value = position.lng.toFixed(6);
    } catch (error) {
      status.textContent = error.message;
    }
  }

  /**
   * Validate the form and save the event (and its listener) in the host's account.
   * A failure is shown in the form with a Retry button; the typed input is kept.
   * @param {HTMLFormElement} form
   * @param {object|null} event the event being edited, or null for a new one
   * @param {HTMLElement} status the form's status line
   * @param {WriteState} writeState what this dialog has already written
   * @returns {Promise<void>}
   */
  async function submit(form, event, status, writeState) {
    form.querySelector("[data-action=retry]")?.remove();
    const values = readForm(form);
    const { record, errors } = validateForm(
      values,
      event
        ? {
            createdAt: event.createdAt ?? event.indexedAt,
            sourceUrl: event.sourceUrl,
          }
        : {},
    );
    showErrors(form, errors);
    if (Object.keys(errors).length) return;
    const writer = getWriter();
    if (!writer) return setStatus(status, COMPOSE_MESSAGES.loginRequired, true);
    const restoreForm = showBusyState(form, status, Boolean(event));
    try {
      await writeEventOnce(writer, event, record, values.hashtag, writeState);
      closeDialog(dialog);
      onSaved?.({ ...writeState.savedEvent, record, isNew: !event });
    } catch (error) {
      setStatus(status, saveErrorMessage(error), true);
      status.after(createRetryButton(form));
    } finally {
      restoreForm();
    }
  }

  async function remove(event) {
    const writer = getWriter();
    if (!writer || !confirmImpl(`Delete “${event.name}”?`)) return;
    try {
      await writer.deleteEvent(parseAtUri(event.uri).recordKey);
      closeDialog(dialog);
      onDeleted?.(event.uri);
    } catch (error) {
      toast(`Could not delete: ${error.message}`, { kind: "error" });
    }
  }

  return { open, remove, element: dialog };
}
