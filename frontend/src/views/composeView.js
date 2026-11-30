/**
 * Create / edit event form in a <dialog>, validated client-side against the lexicon.
 * @module views/composeView
 */
import { closeDialog, h, openDialog } from "../dom.js";
import {
  buildEventRecord,
  parseAtUri,
  validateEventRecord,
  validateHashtag,
} from "../records.js";
import { createLocationPicker } from "./locationPicker.js";

/**
 * ISO timestamp → value for <input type="datetime-local"> in local time.
 * @param {string} iso
 * @returns {string}
 */
export function isoToLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * datetime-local value (local time) → ISO string, or "" if empty/invalid.
 * @param {string} value
 * @returns {string}
 */
export function localInputToIso(value) {
  if (!value) return "";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** Form values read by readForm (lat/lng are the picker's hidden inputs). */
const VALUE_FIELDS = [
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

/** Error keys in on-screen order ("location" is the picker). */
const ERROR_FIELDS = [
  "name",
  "description",
  "startsAt",
  "endsAt",
  "location",
  "locationName",
  "address",
  "tags",
  "group",
  "hashtag",
];

/** Used when the host leaves both the location name and the address empty. */
export const DEFAULT_LOCATION_NAME = "Pinned location";

/** @type {WeakMap<HTMLFormElement, ReturnType<typeof createLocationPicker>>} */
const pickers = new WeakMap();

/**
 * Read raw values from the compose form.
 * @param {HTMLFormElement} form
 * @returns {Record<string, string>}
 */
export function readForm(form) {
  return Object.fromEntries(
    VALUE_FIELDS.map((f) => [f, form.elements[f]?.value ?? ""]),
  );
}

/**
 * Turn form values into a record and validate it.
 * Error keys are form field names; anything wrong with the map point is reported on
 * "location". A location is required; its name is optional (falls back to the address,
 * then DEFAULT_LOCATION_NAME, because this lexicon version still requires a name).
 * @param {Record<string, string>} values
 * @param {{createdAt?: string, sourceUrl?: string}} [base] preserved fields when editing
 * @returns {{record: object, errors: Record<string, string>}}
 */
export function validateForm(values, base = {}) {
  const locationName =
    values.locationName?.trim() ||
    values.address?.trim() ||
    DEFAULT_LOCATION_NAME;
  const record = buildEventRecord({
    ...values,
    locationName,
    startsAt: localInputToIso(values.startsAt),
    endsAt: localInputToIso(values.endsAt),
    createdAt: base.createdAt,
    sourceUrl: base.sourceUrl,
  });
  const errors = validateEventRecord(record);
  const hasCoords = Boolean(values.lat?.trim()) && Boolean(values.lng?.trim());
  if (!hasCoords) errors.location = "Location is required.";
  else if (errors.coords) errors.location = errors.coords;
  delete errors.coords;
  const tagErr = validateHashtag(values.hashtag);
  if (tagErr) errors.hashtag = tagErr;
  return { record, errors };
}

function field(name, label, input, hint) {
  input.id = `c-${name}`;
  input.name = name;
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
 */
export function showErrors(form, errors) {
  const inputFor = (f) =>
    f === "location"
      ? form.querySelector("#c-location-search")
      : form.elements[f];
  for (const f of ERROR_FIELDS) {
    const input = inputFor(f);
    const err = form.querySelector(`#c-${f}-err`);
    if (!input || !err) continue;
    const msg = errors[f] || "";
    err.textContent = msg;
    input.setAttribute("aria-invalid", String(Boolean(msg)));
    const hint = form.querySelector(`#c-${f}-hint`) ? `c-${f}-hint ` : "";
    input.setAttribute("aria-describedby", `${hint}c-${f}-err`.trim());
  }
  const first = ERROR_FIELDS.find((f) => errors[f]);
  if (!first) return;
  const target =
    first === "location"
      ? (pickers.get(form)?.focusTarget() ?? inputFor(first))
      : inputFor(first);
  target?.focus();
}

/**
 * Build the compose form element (pre-filled when editing).
 * @param {object|null} ev EventView being edited, or null for a new event
 * @param {{geocoder?: object|null, geo?: object|null, loadMap?: (c: object) => Promise<any>}} [deps]
 *   passed to the location picker
 * @returns {HTMLFormElement}
 */
export function buildForm(ev, { geocoder = null, geo = null, loadMap } = {}) {
  const loc = ev?.location || {};
  const input = (attrs) => h("input", attrs);
  const picker = createLocationPicker({
    initial: { lat: loc.lat, lng: loc.lng },
    geocoder,
    geo,
    ...(loadMap ? { load: loadMap } : {}),
    // A picked search result fills the address, and the name only if it is empty.
    // (Only called after the user picks a suggestion, so `form` exists by then.)
    onPick: (place) => {
      const { locationName, address } = form.elements;
      if (!locationName.value.trim()) locationName.value = place.name;
      if (place.address) address.value = place.address;
    },
  });
  /** @type {HTMLFormElement} */
  const form = h(
    "form",
    { class: "compose", novalidate: true },
    field(
      "name",
      "Event name",
      input({ required: true, maxlength: 200, value: ev?.name ?? "" }),
    ),
    field(
      "description",
      "Description",
      h("textarea", { rows: 4, maxlength: 3000, value: ev?.description ?? "" }),
    ),
    h(
      "div",
      { class: "field-row" },
      field(
        "startsAt",
        "Starts",
        input({
          type: "datetime-local",
          required: true,
          value: isoToLocalInput(ev?.startsAt),
        }),
      ),
      field(
        "endsAt",
        "Ends",
        input({
          type: "datetime-local",
          required: true,
          value: isoToLocalInput(ev?.endsAt),
        }),
      ),
    ),
    picker.element,
    field(
      "locationName",
      "Location name (optional)",
      input({
        maxlength: 200,
        value: loc.name ?? "",
        placeholder: "Price Center Plaza, by the fountain",
      }),
    ),
    field(
      "address",
      "Address (optional)",
      input({ maxlength: 300, value: loc.address ?? "" }),
    ),
    field(
      "tags",
      "Tags",
      input({
        value: (ev?.tags || []).join(", "),
        placeholder: "free food, music",
      }),
      "Comma-separated, up to 10.",
    ),
    field(
      "group",
      "Group / org (optional)",
      input({ maxlength: 100, value: ev?.group ?? "" }),
    ),
    field(
      "hashtag",
      "Sync from Bluesky hashtag (optional)",
      input({ maxlength: 64, placeholder: "ucsdhackathon" }),
      "Your Bluesky posts with this hashtag appear as updates on the event.",
    ),
    h("p", { class: "form-status", role: "status" }),
    h(
      "div",
      { class: "card__actions" },
      h(
        "button",
        { type: "submit", class: "btn btn--primary" },
        ev ? "Save changes" : "Create event",
      ),
      ev &&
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
  pickers.set(form, picker);
  return form;
}

const AUTH_ERRORS = new Set([
  "ExpiredToken",
  "InvalidToken",
  "AuthenticationRequired",
]);

/**
 * User-facing message for a failed PDS write.
 * @param {Error & {status?: number, error?: string}} err
 * @returns {string}
 */
export function saveErrorMessage(err) {
  if (err?.message === "Not logged in" || AUTH_ERRORS.has(err?.error))
    return "Your session expired. Log in again, then retry.";
  // fetch() rejects with a TypeError when the network is unreachable.
  if (err instanceof TypeError)
    return "Network error: check your connection and retry.";
  return `Could not save: ${err?.message || "unknown error"}`;
}

/**
 * Show a status message; errors are announced immediately (role="alert").
 * @param {HTMLElement} status
 * @param {string} msg
 * @param {boolean} [isError]
 */
function setStatus(status, msg, isError = false) {
  status.setAttribute("role", isError ? "alert" : "status");
  status.textContent = msg;
}

/**
 * Create the compose dialog controller.
 * @param {{getWriter: () => object|null, geo?: {request(): Promise<{lat: number, lng: number}>},
 *   geocoder?: {search(q: string, o?: object): Promise<object[]>}, loadMap?: (c: object) => Promise<any>,
 *   onSaved?: (r: {uri: string, cid?: string, record: object, isNew: boolean}) => void, onDeleted?: (uri: string) => void,
 *   toast?: (msg: string, o?: object) => void, confirmImpl?: (msg: string) => boolean}} deps
 * @returns {{open(ev?: object|null): void, remove(ev: object): Promise<void>, element: HTMLDialogElement}}
 */
export function createComposeView({
  getWriter,
  geo,
  geocoder,
  loadMap,
  onSaved,
  onDeleted,
  toast = () => {},
  confirmImpl = (m) => globalThis.confirm(m),
}) {
  const dialog = h("dialog", {
    class: "dialog",
    "aria-labelledby": "compose-title",
  });
  let picker = null;
  // Free the mini-map (Leaflet listeners, pending searches) when the dialog closes.
  dialog.addEventListener("close", () => {
    picker?.destroy();
    picker = null;
  });

  function open(ev = null) {
    picker?.destroy();
    const form = buildForm(ev, { geocoder, geo, loadMap });
    picker = pickers.get(form);
    const status = form.querySelector(".form-status");
    // Per-dialog write state: `saving` blocks double submits; `saved` / `listenerSaved`
    // remember writes that already reached the PDS so a retry never duplicates them.
    const state = { saving: false, saved: null, listenerSaved: false };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (state.saving) return;
      state.saving = true;
      // submit() reports failures in the form status; void marks it as intentionally not awaited.
      void submit(form, ev, status, state).finally(() => {
        state.saving = false;
      });
    });
    form.querySelector("[data-action=cancel]").onclick = () =>
      closeDialog(dialog);
    const del = form.querySelector("[data-action=delete]");
    if (del) del.onclick = () => remove(ev);
    dialog.replaceChildren(
      h("h2", { id: "compose-title" }, ev ? "Edit event" : "New event"),
      form,
    );
    openDialog(dialog);
  }

  async function submit(form, ev, status, state) {
    form.querySelector("[data-action=retry]")?.remove();
    const values = readForm(form);
    const { record, errors } = validateForm(
      values,
      ev
        ? { createdAt: ev.createdAt ?? ev.indexedAt, sourceUrl: ev.sourceUrl }
        : {},
    );
    showErrors(form, errors);
    if (Object.keys(errors).length) return;
    const writer = getWriter();
    if (!writer) return setStatus(status, "Log in to post events.", true);
    const btn = form.querySelector("[type=submit]");
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = ev ? "Saving…" : "Posting…";
    form.setAttribute("aria-busy", "true");
    setStatus(status, ev ? "Saving…" : "Posting to your Bluesky repository…");
    try {
      // If the record write succeeded on an earlier attempt (e.g. only the listener
      // failed), don't write it again — that would create a duplicate event.
      state.saved ??= ev
        ? await writer.updateEvent(parseAtUri(ev.uri).rkey, record)
        : await writer.createEvent(record);
      if (values.hashtag.trim() && !state.listenerSaved) {
        await writer.createListener(state.saved.uri, values.hashtag);
        state.listenerSaved = true;
      }
      closeDialog(dialog);
      onSaved?.({ ...state.saved, record, isNew: !ev });
    } catch (err) {
      setStatus(status, saveErrorMessage(err), true);
      status.after(
        h(
          "button",
          {
            type: "button",
            class: "btn",
            dataset: { action: "retry" },
            onclick: () => form.requestSubmit(),
          },
          "Retry",
        ),
      );
    } finally {
      btn.disabled = false;
      btn.textContent = label;
      form.removeAttribute("aria-busy");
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
