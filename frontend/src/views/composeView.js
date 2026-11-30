/**
 * Create / edit event form in a <dialog>, validated client-side against the lexicon.
 * @module views/composeView
 */
import { closeDialog, h, openDialog } from "../dom.js";
import { EVENT_DISPLAY_TIME_ZONE } from "../filters.js";
import {
  buildEventRecord,
  countCharacters,
  EVENT_TEXT_LIMITS,
  parseAtUri,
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
  return h(
    "div",
    { class: "field" },
    h("label", { for: input.id }, label),
    hint && h("p", { class: "hint", id: `c-${name}-hint` }, hint),
    input,
    h("p", { class: "field__error", id: `c-${name}-err` }),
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
  const input = (attributes) => h("input", attributes);
  return h(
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
      h("textarea", {
        rows: 4,
        value: event?.description ?? "",
      }),
      descriptionCounter(event?.description ?? ""),
    ),
    field(
      "timeZone",
      "Event time zone",
      h(
        "select",
        { required: true },
        [...timeZones].map(([zone, label]) =>
          h(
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
    h(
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
    h(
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
    h(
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
    h("p", {
      class: "visually-hidden",
      role: "status",
      dataset: { validationStatus: "" },
    }),
    h("p", { class: "form-status", role: "status" }),
    h(
      "div",
      { class: "card__actions" },
      h(
        "button",
        { type: "submit", class: "btn btn--primary" },
        event ? "Save changes" : "Create event",
      ),
      event &&
        h(
          "button",
          {
            type: "button",
            class: "btn btn--danger",
            dataset: { action: "delete" },
          },
          "Delete",
        ),
      h(
        "button",
        { type: "button", class: "btn", dataset: { action: "cancel" } },
        "Cancel",
      ),
    ),
  );
}

function descriptionCounter(value) {
  return `${countCharacters(value.trim())} / ${EVENT_TEXT_LIMITS.description.maxGraphemes} characters`;
}

/**
 * Create the compose dialog controller.
 * @param {{getWriter: () => object|null, geo?: {request(): Promise<{lat: number, lng: number}>},
 *   onSaved?: (r: {uri: string}) => void, onDeleted?: (uri: string) => void,
 *   toast?: (msg: string, o?: object) => void, confirmImpl?: (msg: string) => boolean}} deps
 * @returns {{open(ev?: object|null): void, remove(ev: object): Promise<void>, element: HTMLDialogElement}}
 */
export function createComposeView({
  getWriter,
  geo,
  onSaved,
  onDeleted,
  toast = () => {},
  confirmImpl = (m) => globalThis.confirm(m),
}) {
  const dialog = h("dialog", {
    class: "dialog",
    "aria-labelledby": "compose-title",
  });

  function open(event = null) {
    if (dialog.open) return;
    const form = buildForm(event);
    const status = form.querySelector(".form-status");
    const writeState = { saving: false };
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
      const saving = submit(form, event, status, dismiss).finally(() => {
        writeState.saving = false;
        if (dialog.open) refreshValidation();
      });
      runInBackground(saving, "Saving the event");
    });
    form.querySelector("[data-action=cancel]").onclick = cancel;
    form.querySelector("[data-action=locate]").onclick = () =>
      locate(form, status).then(refreshValidation);
    const deleteButton = form.querySelector("[data-action=delete]");
    if (deleteButton) deleteButton.onclick = () => remove(event);
    dialog.replaceChildren(
      h("h2", { id: "compose-title" }, event ? "Edit event" : "Create event"),
      form,
    );
    openDialog(dialog);
  }

  async function locate(form, status) {
    try {
      const p = await geo.request();
      form.elements.lat.value = p.lat.toFixed(6);
      form.elements.lng.value = p.lng.toFixed(6);
    } catch (err) {
      status.textContent = err.message;
    }
  }

  async function submit(form, ev, status, dismiss) {
    const values = readForm(form);
    const { record, errors } = validateForm(
      values,
      ev
        ? {
            createdAt: ev.createdAt ?? ev.indexedAt,
            sourceUrl: ev.sourceUrl,
            startsAt: ev.startsAt,
            endsAt: ev.endsAt,
          }
        : {},
    );
    showErrors(form, errors);
    if (Object.keys(errors).length) return;
    const writer = getWriter();
    if (!writer) return void (status.textContent = "Log in to post events.");
    const btn = form.querySelector("[type=submit]");
    btn.disabled = true;
    status.textContent = "Saving…";
    try {
      const res = ev
        ? await writer.updateEvent(parseAtUri(ev.uri).rkey, record)
        : await writer.createEvent(record);
      if (values.hashtag.trim())
        await writer.createListener(res.uri, values.hashtag);
      dismiss();
      onSaved?.(res);
    } catch (err) {
      status.textContent = `Could not save: ${err.message}`;
    } finally {
      btn.disabled = false;
    }
  }

  async function remove(ev) {
    const writer = getWriter();
    if (!writer || !confirmImpl(`Delete “${ev.name}”?`)) return;
    try {
      await writer.deleteEvent(parseAtUri(ev.uri).rkey);
      closeDialog(dialog);
      onDeleted?.(ev.uri);
    } catch (err) {
      toast(`Could not delete: ${err.message}`, { kind: "error" });
    }
  }

  return { open, remove, element: dialog };
}
