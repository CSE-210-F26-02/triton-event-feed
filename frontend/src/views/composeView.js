/**
 * Create / edit event form in a <dialog>, validated client-side against the event
 * record's schema (its lexicon, lexicons/app/communitymap/event.json). Saving and
 * deleting the records is done by src/eventPublisher.js; this view only collects the
 * input, checks it and shows the outcome.
 * @module views/composeView
 */
import { closeDialog, createElementTree, openDialog } from "../dom.js";
import { EVENT_DISPLAY_TIME_ZONE } from "../filters.js";
import { EVENT_LIMITS } from "../lexicon/validateEvent.js";
import {
  SAVE_ERROR_MESSAGES,
  createWriteState,
  publishEvent,
  saveErrorMessage,
  unpublishEvent,
} from "../eventPublisher.js";
import {
  buildEventRecord,
  countCharacters,
  validateEventRecord,
  validateHashtag,
} from "../records.js";
import { runInBackground } from "../util.js";

const timeZones = new Map([
  ["America/Los_Angeles", "Pacific Time (US)"],
  ["America/Chicago", "Central Time (US)"],
  ["America/New_York", "Eastern Time (US)"],
]);
const defaultTimeZone = EVENT_DISPLAY_TIME_ZONE;
const zoneFormatters = new Map();

function wallTime(instant, timeZone) {
  if (!zoneFormatters.has(timeZone)) {
    zoneFormatters.set(
      timeZone,
      new Intl.DateTimeFormat("en-GB", {
        timeZone,
        calendar: "iso8601",
        numberingSystem: "latn",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }),
    );
  }
  const parts = Object.fromEntries(
    zoneFormatters
      .get(timeZone)
      .formatToParts(instant)
      .map(({ type, value }) => [type, value]),
  );
  return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

/**
 * ISO timestamp → datetime-local value in the supplied zone.
 * @param {string|Date} isoDateTime
 * @param {string} [timeZone]
 * @returns {string}
 */
export function isoToLocalInput(isoDateTime, timeZone = defaultTimeZone) {
  if (!isoDateTime) return "";
  const instant = new Date(isoDateTime).getTime();
  return Number.isFinite(instant)
    ? wallTime(instant, timeZone).slice(0, 16)
    : "";
}

/**
 * Resolve a wall time in an IANA zone. Skip times in a clock-change gap and
 * choose the earlier instant when a clock change repeats a time.
 * @param {string} value
 * @param {string} [timeZone]
 * @returns {string}
 */
export function localInputToIso(value, timeZone = defaultTimeZone) {
  if (!value) return "";
  const naive = Date.parse(`${value}Z`);
  if (!Number.isFinite(naive)) return "";
  const expected = new Date(naive).toISOString().slice(0, 19);
  const dayMs = 86_400_000;
  const matches = [naive - dayMs, naive, naive + dayMs]
    .map((sample) => Math.floor(sample / 1000) * 1000)
    .map(
      (sample) => naive + sample - Date.parse(`${wallTime(sample, timeZone)}Z`),
    )
    .filter((instant) => wallTime(instant, timeZone) === expected);
  return matches.length ? new Date(Math.min(...matches)).toISOString() : "";
}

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
 * @param {{createdAt?: string, sourceUrl?: string, startsAt?: string, endsAt?: string}} [base] preserved fields when editing
 * @returns {{record: object, errors: Record<string, string>}}
 */
export function validateForm(values, base = {}) {
  const timeZone = values.timeZone || defaultTimeZone;
  const validTimeZone = timeZones.has(timeZone);
  const resolveTime = (field) => {
    if (!validTimeZone || !values[field]) return "";
    const existing = base[field];
    return existing && values[field] === isoToLocalInput(existing, timeZone)
      ? existing
      : localInputToIso(values[field], timeZone);
  };
  const record = buildEventRecord({
    ...values,
    startsAt: resolveTime("startsAt"),
    endsAt: resolveTime("endsAt"),
    createdAt: base.createdAt,
    sourceUrl: base.sourceUrl,
  });
  const errors = validateEventRecord(record);
  if (!validTimeZone) errors.timeZone = "Choose a valid time zone.";
  for (const name of ["startsAt", "endsAt"]) {
    if (validTimeZone && values[name] && !record[name]) {
      errors[name] =
        "This time does not exist in the selected time zone. Choose another time.";
    }
  }
  if (
    record.startsAt &&
    Date.parse(record.startsAt) < Date.now() &&
    record.startsAt !== base.startsAt
  ) {
    errors.startsAt = "Start cannot be in the past.";
  }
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
 * Show errors next to fields (aria-invalid + aria-describedby) and focus the first one.
 * @param {HTMLFormElement} form
 * @param {Record<string, string>} errors
 * @param {boolean} [focusFirst] move focus after a failed submission
 */
export function showErrors(form, errors, focusFirst = true) {
  for (const fieldName of FIELDS) {
    const input = form.elements[fieldName];
    const error = form.querySelector(`#c-${fieldName}-err`);
    if (!input || !error) continue;
    const message = errors[fieldName] || "";
    if (error.textContent !== message) error.textContent = message;
    input.setAttribute("aria-invalid", String(Boolean(message)));
  }
  const firstInvalidField = FIELDS.find((fieldName) => errors[fieldName]);
  const announcement = form.querySelector("[data-validation-status]");
  const summary = Object.values(errors).join(" ");
  if (announcement.textContent !== summary) announcement.textContent = summary;
  if (focusFirst && firstInvalidField) form.elements[firstInvalidField].focus();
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
      input({ required: true, value: event?.name ?? "" }),
    ),
    field(
      "description",
      "Description",
      createElementTree("textarea", {
        rows: 4,
        value: event?.description ?? "",
      }),
      descriptionCounter(event?.description ?? ""),
    ),
    field(
      "timeZone",
      "Event time zone",
      createElementTree(
        "select",
        { required: true },
        [...timeZones].map(([zone, label]) =>
          createElementTree(
            "option",
            {
              value: zone,
              selected: zone === defaultTimeZone,
            },
            label,
          ),
        ),
      ),
      "Start and end use this time zone. All event times are displayed on the website in U.S. Pacific Time.",
    ),
    createElementTree(
      "div",
      {
        class: "field-row",
        role: "group",
        "aria-describedby": "c-timeZone-hint",
      },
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
    createElementTree("p", {
      class: "visually-hidden",
      role: "status",
      dataset: { validationStatus: "" },
    }),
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

function descriptionCounter(value) {
  return `${countCharacters(value.trim())} / ${EVENT_LIMITS.descriptionMaxGraphemes} characters`;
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
    if (dialog.open) return;
    const form = buildForm(event);
    const status = form.querySelector(".form-status");
    const writeState = createWriteState();
    const initial = JSON.stringify(readForm(form));
    const dirty = () => initial !== JSON.stringify(readForm(form));
    const listeners = new AbortController();
    const { signal } = listeners;
    const discard = () => !dirty() || confirmImpl("Discard unsaved changes?");
    const dismiss = () => {
      listeners.abort();
      closeDialog(dialog);
    };
    const cancel = () => {
      if (!writeState.saving && discard()) dismiss();
    };
    dialog.addEventListener(
      "cancel",
      (cancelEvent) => {
        cancelEvent.preventDefault();
        cancel();
      },
      { signal },
    );
    dialog.addEventListener(
      "close",
      () => {
        if (!dialog.open) listeners.abort();
      },
      { signal },
    );
    window.addEventListener(
      "beforeunload",
      (unloadEvent) => {
        if (!dialog.isConnected || !dialog.open || !dirty()) return;
        unloadEvent.preventDefault();
        unloadEvent.returnValue = true;
      },
      { signal },
    );
    window.addEventListener(
      "hashchange",
      (navigation) => {
        if (!dialog.isConnected || !dialog.open || !navigation.oldURL) return;
        if (!writeState.saving && discard()) {
          dismiss();
        } else {
          navigation.stopImmediatePropagation();
          history.replaceState(history.state, "", navigation.oldURL);
        }
      },
      { capture: true, signal },
    );

    const touched = new Set();
    const refreshValidation = () => {
      const values = readForm(form);
      const { errors } = validateForm(values, event ?? {});
      const timeErrors = Boolean(
        (values.startsAt && errors.startsAt) ||
        (values.startsAt && values.endsAt && errors.endsAt),
      );
      form.querySelector("[type=submit]").disabled =
        writeState.saving || timeErrors;
      const visible = Object.fromEntries(
        Object.entries(errors).filter(
          ([name]) =>
            touched.has(name) ||
            (name === "startsAt" && values.startsAt) ||
            (name === "endsAt" && values.startsAt && values.endsAt),
        ),
      );
      showErrors(form, visible, false);
    };
    const description = form.elements.description;
    const counter = description.parentElement.querySelector(".hint");
    form.addEventListener("input", ({ target }) => {
      if (target === description) {
        counter.textContent = descriptionCounter(description.value);
      }
      refreshValidation();
    });
    form.elements.timeZone.addEventListener("change", refreshValidation);
    form.addEventListener("focusout", ({ target }) => {
      if (!FIELDS.includes(target.name)) return;
      touched.add(target.name);
      refreshValidation();
    });
    form.addEventListener("submit", (submitEvent) => {
      submitEvent.preventDefault();
      if (writeState.saving) return;
      for (const name of FIELDS) touched.add(name);
      writeState.saving = true;
      const saving = submit(form, event, status, writeState, dismiss).finally(
        () => {
          writeState.saving = false;
          if (dialog.open) refreshValidation();
        },
      );
      runInBackground(saving, "Saving the event");
    });
    form.querySelector("[data-action=cancel]").onclick = cancel;
    form.querySelector("[data-action=locate]").onclick = () =>
      locate(form, status).then(refreshValidation);
    const deleteButton = form.querySelector("[data-action=delete]");
    if (deleteButton) deleteButton.onclick = () => remove(event);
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
   * @param {() => void} dismiss closes the saved form
   * @returns {Promise<void>}
   */
  async function submit(form, event, status, writeState, dismiss) {
    form.querySelector("[data-action=retry]")?.remove();
    const values = readForm(form);
    const { record, errors } = validateForm(
      values,
      event
        ? {
            createdAt: event.createdAt ?? event.indexedAt,
            sourceUrl: event.sourceUrl,
            startsAt: event.startsAt,
            endsAt: event.endsAt,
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
      dismiss();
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
