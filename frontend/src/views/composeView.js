/**
 * Create / edit event form in a <dialog>, validated client-side against the event
 * record's schema (its lexicon, lexicons/app/communitymap/event.json). Saving and
 * deleting the records is done by src/records/eventPublisher.js; this view only collects the
 * input, checks it and shows the outcome.
 *
 * The form (#6) lets a host enter start and end times in Pacific, Central or Eastern
 * time (src/events/eventTimeZones.js), counts the description's characters as they type,
 * shows each field's problem inline once the field has been visited (and announces it
 * to screen readers), and warns before unsaved changes are lost
 * (views/unsavedChangesGuard.js).
 * @module views/composeView
 */
import { closeDialog, createElementTree, openDialog } from "../dom.js";
import {
  SAVE_ERROR_MESSAGES,
  createWriteState,
  publishEvent,
  saveErrorMessage,
  unpublishEvent,
} from "../records/eventPublisher.js";
import { validateEventRecord } from "../records/eventRecordValidation.js";
import {
  DEFAULT_EVENT_TIME_ZONE,
  EVENT_TIME_ZONE_CHOICES,
  isEventTimeZone,
  isoToLocalInput,
  localInputToIso,
} from "../events/eventTimeZones.js";
import { EVENT_LIMITS, countGraphemes } from "../lexicon/eventSchema.js";
import { LISTENER_LIMITS } from "../lexicon/listenerSchema.js";
import { buildEventRecord } from "../records/eventRecord.js";
import { validateHashtag } from "../records/listenerRecord.js";
import { runInBackground } from "../util.js";
import {
  NOT_EVENT_AUTHOR_MESSAGES,
  isEventAuthor,
} from "../records/eventOwnership.js";
import {
  buildDeleteConfirmation,
  wireDeleteConfirmation,
} from "./deleteConfirmation.js";
import { guardUnsavedChanges } from "./unsavedChangesGuard.js";

// Re-exported so existing callers and tests can keep importing them from the form.
export { isoToLocalInput, localInputToIso };

const FIELDS = [
  "name",
  "description",
  "timeZone",
  "startsAt",
  "endsAt",
  "locationName",
  "address",
  "lat",
  "lng",
  "tags",
  "hashtag",
];

/** The two time fields, read in the zone chosen in the "timeZone" field. */
const TIME_FIELDS = Object.freeze(["startsAt", "endsAt"]);

/**
 * The hashtag box's maxlength. The lexicon limits the hashtag in UTF-8 bytes, while an
 * input's maxlength counts UTF-16 units, which are never more than the bytes, so this
 * only stops typing well past the limit; validateHashtag reports the exact byte limit.
 */
const HASHTAG_INPUT_MAX_LENGTH = LISTENER_LIMITS.hashtagMaxBytes;

/** Help shown under the latitude / longitude pair, and the id linking it to both. */
const COORDINATES_HINT = "Needed for the map. “Use my location” fills it in.";
const COORDINATES_HINT_ID = "c-coordinates-hint";

/** Id of the delete confirmation's question (labels its alertdialog). */
const COMPOSE_DELETE_TITLE_ID = "compose-delete-title";

/** Form-only rule: the lexicon makes the place name optional, the form asks for it. */
const LOCATION_NAME_REQUIRED = "Location name is required.";

/** Messages for the time zone and time rules the form adds to the lexicon's. */
export const TIME_MESSAGES = Object.freeze({
  invalidTimeZone: "Choose a valid time zone.",
  nonexistentTime:
    "This time does not exist in the selected time zone. Choose another time.",
  startInPast: "Start cannot be in the past.",
});

/** Help text under the time zone picker (also describes the Starts/Ends group). */
const TIME_ZONE_HINT =
  "Start and end use this time zone. All event times are displayed on the website in U.S. Pacific Time.";

/**
 * Read raw values from the compose form.
 * @param {HTMLFormElement} form - the compose form
 * @returns {Record<string, string>} - each field's value, by field name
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
 * The ISO timestamp for one time field. When editing, a value the user did not change
 * keeps the saved timestamp exactly (in a repeated daylight-saving hour, re-reading the
 * wall-clock time could otherwise move the event by an hour).
 * @param {string} inputValue - the field's datetime-local value
 * @param {string|undefined} savedIsoDateTime - the edited event's saved timestamp
 * @param {string} timeZone - the zone the value is in
 * @returns {string} - the ISO timestamp, or "" when it is empty or does not exist
 */
function resolveEventTime(inputValue, savedIsoDateTime, timeZone) {
  if (!inputValue || !isEventTimeZone(timeZone)) return "";
  const isUnchanged =
    savedIsoDateTime &&
    inputValue === isoToLocalInput(savedIsoDateTime, timeZone);
  return isUnchanged ? savedIsoDateTime : localInputToIso(inputValue, timeZone);
}

/**
 * Problems with the time zone and times that the lexicon cannot know about: an
 * unsupported zone, a time skipped by a daylight saving change, and a new start time in
 * the past (an edited event may keep its saved start, even once it has passed).
 * @param {{values: Record<string, string>, record: object, savedStartsAt?: string,
 *   timeZone: string, now: number}} timeCheck - the form values, the built record, the
 *   edited event's saved start, the chosen zone and the current time
 * @returns {Record<string, string>} - field -> message
 */
function timeRuleErrors({ values, record, savedStartsAt, timeZone, now }) {
  if (!isEventTimeZone(timeZone))
    return { timeZone: TIME_MESSAGES.invalidTimeZone };
  const errors = {};
  for (const fieldName of TIME_FIELDS)
    if (values[fieldName] && !record[fieldName])
      errors[fieldName] = TIME_MESSAGES.nonexistentTime;
  const startsInPast =
    record.startsAt &&
    Date.parse(record.startsAt) < now &&
    record.startsAt !== savedStartsAt;
  if (startsInPast) errors.startsAt = TIME_MESSAGES.startInPast;
  return errors;
}

/**
 * Turn form values into a record and validate it.
 * Error keys are form field names (coords errors are reported on "lat").
 * @param {Record<string, string>} values - the form's values (readForm)
 * @param {{createdAt?: string, group?: {uri: string, cid: string}, startsAt?: string,
 *   endsAt?: string}} [base] - fields an edited event keeps: its creation time, its
 *   group (the form cannot pick a group until group records exist, #17), and its saved
 *   times (kept exactly when unchanged)
 * @param {number} [now] - the current time in milliseconds (tests pass a fixed one)
 * @returns {{record: object, errors: Record<string, string>}} - the record, and one
 *   message per field that needs fixing
 */
export function validateForm(values, base = {}, now = Date.now()) {
  const timeZone = values.timeZone || DEFAULT_EVENT_TIME_ZONE;
  const record = buildEventRecord({
    ...values,
    startsAt: resolveEventTime(values.startsAt, base.startsAt, timeZone),
    endsAt: resolveEventTime(values.endsAt, base.endsAt, timeZone),
    createdAt: base.createdAt,
    group: base.group,
  });
  const errors = {
    ...validateEventRecord(record),
    ...timeRuleErrors({
      values,
      record,
      savedStartsAt: base.startsAt,
      timeZone,
      now,
    }),
  };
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
 * The fields an edited event keeps through validateForm (see its `base` parameter).
 * @param {object|null} event - the event being edited, or null for a new one
 * @returns {object} - the event's creation time, group and saved times ({} when new)
 */
function editBaseFor(event) {
  if (!event) return {};
  return {
    createdAt: event.createdAt ?? event.indexedAt,
    group: event.group,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
  };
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
 * Wrap one compose input with its label, optional hint and error slot. The input is
 * described by its hint and its error slot from the start, so a screen reader reads an
 * error as soon as one is shown.
 * @param {string} name - the field's name (one of FIELDS); also gives its id, c-<name>
 * @param {string} label - the visible label text
 * @param {HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement} input - the input to
 *   wrap; its id, name, autocomplete and aria-describedby are set here
 * @param {string} [hint] - help text shown under the label, if any
 * @returns {HTMLDivElement} - the field's wrapper element
 */
function field(name, label, input, hint) {
  input.id = `c-${name}`;
  input.name = name;
  input.setAttribute("autocomplete", COMPOSE_FIELD_AUTOCOMPLETE);
  input.setAttribute(
    "aria-describedby",
    hint ? `c-${name}-hint c-${name}-err` : `c-${name}-err`,
  );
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
 * Read every error message out to screen readers in one polite announcement (the form's
 * hidden status line), only when the messages changed, so nothing is repeated.
 * @param {HTMLFormElement} form - the compose form
 * @param {Record<string, string>} errors - field -> message
 * @returns {void}
 */
function announceErrors(form, errors) {
  const announcement = form.querySelector("[data-validation-status]");
  if (!announcement) return;
  const summary = Object.values(errors).join(" ");
  if (announcement.textContent !== summary) announcement.textContent = summary;
}

/**
 * Show errors next to fields (aria-invalid + the error slot each input is described
 * by), announce them, and focus the first invalid field.
 * @param {HTMLFormElement} form - the compose form
 * @param {Record<string, string>} errors - field -> message
 * @param {{focusFirstInvalid?: boolean}} [options] - false while the user is typing,
 *   so live validation never moves their cursor
 * @returns {void}
 */
export function showErrors(form, errors, { focusFirstInvalid = true } = {}) {
  for (const fieldName of FIELDS) {
    const input = form.elements[fieldName];
    const error = form.querySelector(`#c-${fieldName}-err`);
    if (!input || !error) continue;
    const message = errors[fieldName] || "";
    if (error.textContent !== message) error.textContent = message;
    input.setAttribute("aria-invalid", String(Boolean(message)));
  }
  announceErrors(form, errors);
  const firstInvalidField = FIELDS.find((fieldName) => errors[fieldName]);
  if (focusFirstInvalid && firstInvalidField)
    form.elements[firstInvalidField].focus();
}

/**
 * The description counter's text, counted the way the lexicon counts (graphemes: one
 * emoji is one character), ignoring the spaces the record will trim.
 * @param {unknown} description - the description as typed
 * @returns {string} - e.g. "42 / 3000 characters"
 */
export function describeDescriptionLength(description) {
  const characterCount = countGraphemes(String(description ?? "").trim());
  return `${characterCount} / ${EVENT_LIMITS.descriptionMaxGraphemes} characters`;
}

/**
 * The name and description fields; the description shows a live character counter.
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement[]} - the two fields
 */
function buildTextFields(event) {
  const description = event?.description ?? "";
  return [
    field(
      "name",
      "Event name",
      createElementTree("input", {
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
        value: description,
      }),
      describeDescriptionLength(description),
    ),
  ];
}

/**
 * The time zone picker, on Pacific Time unless the host picks another zone.
 * @returns {HTMLElement} - the field
 */
function buildTimeZoneField() {
  const options = EVENT_TIME_ZONE_CHOICES.map(({ timeZone, label }) =>
    createElementTree(
      "option",
      { value: timeZone, selected: timeZone === DEFAULT_EVENT_TIME_ZONE },
      label,
    ),
  );
  return field(
    "timeZone",
    "Event time zone",
    createElementTree("select", { required: true }, options),
    TIME_ZONE_HINT,
  );
}

/**
 * The Starts / Ends pair, shown in the default zone and described by the zone's hint.
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement} - the row holding both fields
 */
function buildTimeFieldsRow(event) {
  const timeInput = (isoDateTime) =>
    createElementTree("input", {
      type: "datetime-local",
      required: true,
      value: isoToLocalInput(isoDateTime),
    });
  return createElementTree(
    "div",
    {
      class: "field-row",
      role: "group",
      "aria-describedby": "c-timeZone-hint",
    },
    field("startsAt", "Starts", timeInput(event?.startsAt)),
    field("endsAt", "Ends", timeInput(event?.endsAt)),
  );
}

/**
 * The place name, address and map position fields, and "Use my location".
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement[]} - the fields, in order
 */
function buildLocationFields(event) {
  const eventLocation = event?.location || {};
  const input = (attributes) => createElementTree("input", attributes);
  return [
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
    ...buildCoordinateFields(eventLocation),
    createElementTree(
      "button",
      { type: "button", class: "btn", dataset: { action: "locate" } },
      "Use my location",
    ),
  ];
}

/**
 * The latitude / longitude pair, and one hint below the pair for both. Every event
 * needs a map position (lexicons/app/communitymap/event.json). The hint is shared, not
 * inside the Latitude field, so it does not push that input below the Longitude one.
 * @param {{lat?: string, lng?: string}} eventLocation - the edited event's location
 * @returns {HTMLElement[]} - the row holding both fields, then the shared hint
 */
function buildCoordinateFields(eventLocation) {
  const coordinateInput = (value) =>
    createElementTree("input", {
      inputmode: "decimal",
      "aria-required": "true",
      value: value ?? "",
    });
  const latitudeInput = coordinateInput(eventLocation.lat);
  const longitudeInput = coordinateInput(eventLocation.lng);
  const row = createElementTree(
    "div",
    { class: "field-row" },
    field("lat", "Latitude", latitudeInput),
    field("lng", "Longitude", longitudeInput),
  );
  for (const coordinateInputElement of [latitudeInput, longitudeInput])
    coordinateInputElement.setAttribute(
      "aria-describedby",
      `${COORDINATES_HINT_ID} ${coordinateInputElement.getAttribute("aria-describedby")}`,
    );
  const hint = createElementTree(
    "p",
    { class: "hint", id: COORDINATES_HINT_ID },
    COORDINATES_HINT,
  );
  return [row, hint];
}

/**
 * The tags and Bluesky hashtag fields.
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement[]} - the two fields
 */
function buildTagFields(event) {
  return [
    field(
      "tags",
      "Tags",
      createElementTree("input", {
        value: (event?.tags || []).join(", "),
        placeholder: "free food, music",
      }),
      `Comma-separated, up to ${EVENT_LIMITS.tagsMaxCount}.`,
    ),
    field(
      "hashtag",
      "Sync from Bluesky hashtag (optional)",
      createElementTree("input", {
        maxlength: HASHTAG_INPUT_MAX_LENGTH,
        placeholder: "ucsdhackathon",
      }),
      "Your Bluesky posts with this hashtag appear as updates on the event.",
    ),
  ];
}

/**
 * The status lines (a hidden one that announces validation errors, and the visible
 * save status) and the Create / Save, Delete and Cancel buttons.
 * @param {object|null} event - the event being edited, or null
 * @returns {HTMLElement[]} - the elements, in order
 */
function buildFormFooter(event) {
  const button = (attributes, label) =>
    createElementTree("button", { type: "button", ...attributes }, label);
  return [
    createElementTree("p", {
      class: "visually-hidden",
      role: "status",
      dataset: { validationStatus: "" },
    }),
    createElementTree("p", { class: "form-status", role: "status" }),
    createElementTree(
      "div",
      { class: "card__actions" },
      button(
        { type: "submit", class: "btn btn--primary" },
        event ? "Save changes" : "Create event",
      ),
      event &&
        button(
          { class: "btn btn--danger", dataset: { action: "delete" } },
          "Delete",
        ),
      button({ class: "btn", dataset: { action: "cancel" } }, "Cancel"),
    ),
    event &&
      buildDeleteConfirmation({
        eventName: event.name,
        titleId: COMPOSE_DELETE_TITLE_ID,
      }),
  ];
}

/**
 * Build the compose form element (pre-filled when editing).
 * @param {object|null} event EventView being edited, or null for a new event
 * @returns {HTMLFormElement} - the form
 */
export function buildForm(event) {
  return createElementTree(
    "form",
    { class: "compose", novalidate: true },
    ...buildTextFields(event),
    buildTimeZoneField(),
    buildTimeFieldsRow(event),
    ...buildLocationFields(event),
    ...buildTagFields(event),
    ...buildFormFooter(event),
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
 * @param {HTMLFormElement} form - the compose form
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
 * @param {HTMLFormElement} form - the compose form
 * @returns {HTMLButtonElement} - the button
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
 * Whether the times are filled in but wrong (in the past, skipped by a clock change, or
 * ending before they start). Submitting is blocked until they are fixed.
 * @param {Record<string, string>} values - the form's values
 * @param {Record<string, string>} errors - from validateForm
 * @returns {boolean} - true when a filled-in time has a problem
 */
function hasBlockingTimeError(values, errors) {
  return Boolean(
    (values.startsAt && errors.startsAt) ||
    (values.startsAt && values.endsAt && errors.endsAt),
  );
}

/**
 * The errors to show while the user is still filling in the form: those of fields they
 * have left, plus time errors as soon as the times are entered (so "End must be after
 * start" appears without leaving the field). Empty fields are not flagged early.
 * @param {Record<string, string>} values - the form's values
 * @param {Record<string, string>} errors - from validateForm
 * @param {Set<string>} touchedFields - names of the fields the user has left
 * @returns {Record<string, string>} - the errors to show now
 */
function visibleLiveErrors(values, errors, touchedFields) {
  return Object.fromEntries(
    Object.entries(errors).filter(
      ([fieldName]) =>
        touchedFields.has(fieldName) ||
        (fieldName === "startsAt" && values.startsAt) ||
        (fieldName === "endsAt" && values.startsAt && values.endsAt),
    ),
  );
}

/**
 * Validation while the user types: re-checks the form, shows the errors they should
 * see by now, and disables the submit button while the times are wrong.
 * @param {{form: HTMLFormElement, event: object|null,
 *   writeState: import('../records/eventPublisher.js').WriteState}} formContext - the form,
 *   the event being edited (or null) and the dialog's write state
 * @returns {{refresh(): void, markTouched(fieldName: string): void}} - re-check now;
 *   remember that the user left a field (and re-check)
 */
function createLiveValidation({ form, event, writeState }) {
  const touchedFields = new Set();
  const refresh = () => {
    const values = readForm(form);
    const { errors } = validateForm(values, editBaseFor(event));
    form.querySelector("[type=submit]").disabled =
      writeState.saving || hasBlockingTimeError(values, errors);
    showErrors(form, visibleLiveErrors(values, errors, touchedFields), {
      focusFirstInvalid: false,
    });
  };
  const markTouched = (fieldName) => {
    if (!FIELDS.includes(fieldName)) return;
    touchedFields.add(fieldName);
    refresh();
  };
  return { refresh, markTouched };
}

/**
 * Keep the description counter and the live validation up to date as the user types,
 * changes the time zone, or leaves a field.
 * @param {HTMLFormElement} form - the compose form
 * @param {ReturnType<typeof createLiveValidation>} liveValidation - its live checks
 * @returns {void}
 */
function wireLiveValidation(form, liveValidation) {
  const description = form.elements.description;
  const descriptionCounter = form.querySelector("#c-description-hint");
  form.addEventListener("input", ({ target }) => {
    if (target === description && descriptionCounter)
      descriptionCounter.textContent = describeDescriptionLength(
        description.value,
      );
    liveValidation.refresh();
  });
  form.elements.timeZone.addEventListener("change", liveValidation.refresh);
  form.addEventListener("focusout", ({ target }) =>
    liveValidation.markTouched(target?.name),
  );
}

/**
 * Create the compose dialog controller.
 * @param {{getWriter: () => object|null, geo?: {request(): Promise<{lat: number, lng: number}>},
 *   onSaved?: (saved: {uri: string, cid?: string, record: object, isNew: boolean}) => void,
 *   onDeleted?: (uri: string) => void,
 *   toast?: (message: string, o?: object) => void, confirmImpl?: (message: string) => boolean}} deps
 *   `onSaved` gets the written record's address (uri) and fingerprint (cid), the record
 *   itself and whether it is a new event, so the app can show it before it is indexed.
 *   `confirmImpl` asks before discarding unsaved changes (deleting asks in the page).
 * @returns {{open(event?: object|null): void, remove(event: object): Promise<void>,
 *   element: HTMLDialogElement}} - the compose view: opens the form, deletes an event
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

  /**
   * Open the form for a new event, or pre-filled to edit one. Does nothing while the
   * dialog is already open (so a second click cannot wipe a draft).
   * @param {object|null} [event] - the event to edit, or null for a new one
   * @returns {void}
   */
  function open(event = null) {
    if (dialog.open) return;
    const form = buildForm(event);
    const status = form.querySelector(".form-status");
    const writeState = createWriteState();
    const initialValues = JSON.stringify(readForm(form));
    const guard = guardUnsavedChanges({
      dialog,
      hasUnsavedChanges: () => JSON.stringify(readForm(form)) !== initialValues,
      isSaving: () => writeState.saving,
      confirmDiscard: confirmImpl,
      closeDialog: () => closeDialog(dialog),
    });
    const liveValidation = createLiveValidation({ form, event, writeState });
    wireLiveValidation(form, liveValidation);
    wireFormActions({ form, event, status, writeState, guard, liveValidation });
    dialog.replaceChildren(
      createElementTree(
        "h2",
        { id: "compose-title" },
        event ? "Edit event" : "Create event",
      ),
      form,
    );
    openDialog(dialog);
  }

  /**
   * Connect the form's submit, Cancel, "Use my location" and Delete buttons.
   * @param {{form: HTMLFormElement, event: object|null, status: HTMLElement,
   *   writeState: import('../records/eventPublisher.js').WriteState,
   *   guard: import('./unsavedChangesGuard.js').UnsavedChangesGuard,
   *   liveValidation: ReturnType<typeof createLiveValidation>}} formContext - the open
   *   form and everything its buttons need
   * @returns {void}
   */
  function wireFormActions(formContext) {
    const { form, event, status, writeState, guard, liveValidation } =
      formContext;
    form.addEventListener("submit", (submitEvent) => {
      submitEvent.preventDefault();
      if (writeState.saving) return;
      writeState.saving = true;
      const saving = submit(form, event, status, writeState, guard).finally(
        () => {
          writeState.saving = false;
          if (dialog.open) liveValidation.refresh();
        },
      );
      runInBackground(saving, "Saving the event");
    });
    form.querySelector("[data-action=cancel]").onclick = guard.requestClose;
    form.querySelector("[data-action=locate]").onclick = () =>
      locate(form, status).then(liveValidation.refresh);
    const deleteButton = form.querySelector("[data-action=delete]");
    if (deleteButton)
      wireDeleteConfirmation({
        deleteButton,
        panel: form.querySelector(".delete-confirm"),
        onConfirm: () => runInBackground(remove(event), "Deleting the event"),
      });
  }

  /**
   * Fill the map position from the device's location ("Use my location").
   * @param {HTMLFormElement} form - the compose form
   * @param {HTMLElement} status - the form's status line, for a location failure
   * @returns {Promise<void>} - resolves once the fields are filled (or it failed)
   */
  async function locate(form, status) {
    if (typeof geo?.request !== "function") return;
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
   * @param {HTMLFormElement} form - the compose form
   * @param {object|null} event the event being edited, or null for a new one
   * @param {HTMLElement} status the form's status line
   * @param {import('../records/eventPublisher.js').WriteState} writeState what this dialog
   *   has already written
   * @param {import('./unsavedChangesGuard.js').UnsavedChangesGuard} guard closes the
   *   dialog without the unsaved-changes warning once the event is saved
   * @returns {Promise<void>}
   */
  async function submit(form, event, status, writeState, guard) {
    form.querySelector("[data-action=retry]")?.remove();
    const values = readForm(form);
    const { record, errors } = validateForm(values, editBaseFor(event));
    showErrors(form, errors);
    if (Object.keys(errors).length) return;
    const writer = getWriter();
    if (!writer) return setStatus(status, COMPOSE_MESSAGES.loginRequired, true);
    // The logged-in account may have changed since the form was opened.
    if (event && !isEventAuthor(writer, event))
      return setStatus(status, NOT_EVENT_AUTHOR_MESSAGES.edit, true);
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
      onSaved?.(savedEvent);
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
   * @param {object} event - the event to delete
   * @returns {Promise<void>} - resolves once it is deleted (or the delete failed)
   */
  async function remove(event) {
    const writer = getWriter();
    if (!writer) return;
    if (!isEventAuthor(writer, event)) {
      toast(NOT_EVENT_AUTHOR_MESSAGES.delete, { kind: "error" });
      return;
    }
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
