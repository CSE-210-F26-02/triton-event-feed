/**
 * Create / edit event form in a <dialog>, validated client-side against the event
 * record's schema (its lexicon, lexicons/app/communitymap/event.json). Saving and
 * deleting the records is done by src/eventPublisher.js; this view only collects the
 * input, checks it and shows the outcome.
 * @module views/composeView
 */
import { closeDialog, createElementTree, openDialog } from "../dom.js";
import {
  SAVE_ERROR_MESSAGES,
  createWriteState,
  publishEvent,
  saveErrorMessage,
  unpublishEvent,
} from "../eventPublisher.js";
import { validateEventRecord } from "../eventRecordValidation.js";
import { EVENT_LIMITS } from "../lexicon/eventSchema.js";
import { LISTENER_LIMITS } from "../lexicon/listenerSchema.js";
import { buildEventRecord, validateHashtag } from "../records.js";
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
  "hashtag",
];

/**
 * The hashtag box's maxlength. The lexicon limits the hashtag in UTF-8 bytes, while an
 * input's maxlength counts UTF-16 units, which are never more than the bytes, so this
 * only stops typing well past the limit; validateHashtag reports the exact byte limit.
 */
const HASHTAG_INPUT_MAX_LENGTH = LISTENER_LIMITS.hashtagMaxBytes;

/** Form-only rule: the lexicon makes the place name optional, the form asks for it. */
const LOCATION_NAME_REQUIRED = "Location name is required.";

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
 * @param {Record<string, string>} values - the form's values (readForm)
 * @param {{createdAt?: string, group?: {uri: string, cid: string}}} [base] - fields an
 *   edited event keeps: its creation time, and its group (the form cannot pick a group
 *   until group records exist, #17)
 * @returns {{record: object, errors: Record<string, string>}} - the record, and one
 *   message per field that needs fixing
 */
export function validateForm(values, base = {}) {
  const record = buildEventRecord({
    ...values,
    startsAt: localInputToIso(values.startsAt),
    endsAt: localInputToIso(values.endsAt),
    createdAt: base.createdAt,
    group: base.group,
  });
  const errors = validateEventRecord(record);
  if (!values.locationName?.trim())
    errors.locationName = LOCATION_NAME_REQUIRED;
  if (errors.coords) {
    errors.lat = errors.coords;
    delete errors.coords;
  }
  const tagError = validateHashtag(values.hashtag);
  if (tagError) errors.hashtag = tagError;
  return { record, errors };
}

/**
 * The autocomplete value of every compose field. The form describes an event, not the
 * person filling it in, but Chrome's autofill guesses from field names: it would offer
 * the user's own name for "name" and their home address for "address" (and DevTools
 * logs "An element doesn't have an autocomplete attribute"). "off" says no field here
 * holds the user's personal details.
 */
export const COMPOSE_FIELD_AUTOCOMPLETE = "off";

/**
 * Wrap one compose input with its label, optional hint and error slot.
 * @param {string} name - the field's name (one of FIELDS); also gives its id, c-<name>
 * @param {string} label - the visible label text
 * @param {HTMLInputElement|HTMLTextAreaElement} input - the input to wrap; its id, name
 *   and autocomplete are set here
 * @param {string} [hint] - help text shown under the label, if any
 * @returns {HTMLDivElement} - the field's wrapper element
 */
function field(name, label, input, hint) {
  input.id = `c-${name}`;
  input.name = name;
  input.setAttribute("autocomplete", COMPOSE_FIELD_AUTOCOMPLETE);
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
      input({
        required: true,
        maxlength: EVENT_LIMITS.nameMaxGraphemes,
        value: event?.name ?? "",
      }),
    ),
    field(
      "description",
      "Description",
      createElementTree("textarea", {
        rows: 4,
        maxlength: EVENT_LIMITS.descriptionMaxGraphemes,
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
        maxlength: EVENT_LIMITS.locationNameMaxGraphemes,
        value: eventLocation.name ?? "",
        placeholder: "Price Center East",
      }),
    ),
    field(
      "address",
      "Address (optional)",
      input({
        maxlength: EVENT_LIMITS.addressMaxGraphemes,
        value: eventLocation.address ?? "",
      }),
    ),
    createElementTree(
      "div",
      { class: "field-row" },
      // Every event needs a map position (lexicons/app/communitymap/event.json).
      field(
        "lat",
        "Latitude",
        input({
          inputmode: "decimal",
          "aria-required": "true",
          value: eventLocation.lat ?? "",
        }),
        "Needed for the map. “Use my location” fills it in.",
      ),
      field(
        "lng",
        "Longitude",
        input({
          inputmode: "decimal",
          "aria-required": "true",
          value: eventLocation.lng ?? "",
        }),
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
      `Comma-separated, up to ${EVENT_LIMITS.tagsMaxCount}.`,
    ),
    field(
      "hashtag",
      "Sync from Bluesky hashtag (optional)",
      input({
        maxlength: HASHTAG_INPUT_MAX_LENGTH,
        placeholder: "ucsdhackathon",
      }),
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

/** Status-line texts of the compose form. */
export const COMPOSE_MESSAGES = Object.freeze({
  loginRequired: "Log in to post events.",
  ...SAVE_ERROR_MESSAGES,
  posting: "Posting to your Bluesky repository…",
  saving: "Saving…",
});

/** Submit-button labels while a write is in flight. */
const POSTING_BUTTON_LABEL = "Posting…";
const SAVING_BUTTON_LABEL = "Saving…";
const RETRY_BUTTON_LABEL = "Retry";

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
    const writeState = createWriteState();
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
   * @param {import('../eventPublisher.js').WriteState} writeState what this dialog
   *   has already written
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
            group: event.group,
          }
        : {},
    );
    showErrors(form, errors);
    if (Object.keys(errors).length) return;
    const writer = getWriter();
    if (!writer) return setStatus(status, COMPOSE_MESSAGES.loginRequired, true);
    const restoreForm = showBusyState(form, status, Boolean(event));
    try {
      const savedEvent = await publishEvent({
        writer,
        event,
        record,
        hashtag: values.hashtag,
        writeState,
      });
      closeDialog(dialog);
      onSaved?.(savedEvent);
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
      await unpublishEvent(writer, event);
      closeDialog(dialog);
      onDeleted?.(event.uri);
    } catch (error) {
      toast(`Could not delete: ${error.message}`, { kind: "error" });
    }
  }

  return { open, remove, element: dialog };
}
