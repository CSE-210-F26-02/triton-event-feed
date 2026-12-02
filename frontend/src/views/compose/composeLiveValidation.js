/**
 * Shows the compose form's errors: next to each field (aria-invalid and the error slot
 * the input is described by), in one polite screen reader announcement, and live while
 * the user types (the description counter, errors of fields they have left, and a
 * disabled submit button while the times are wrong).
 * @module views/compose/composeLiveValidation
 */
import {
  COMPOSE_FIELDS,
  composeErrorId,
  composeHintId,
  describeDescriptionLength,
  readForm,
} from "./composeForm.js";
import {
  editBaseFor,
  hasBlockingTimeError,
  validateForm,
  visibleLiveErrors,
} from "./composeValidation.js";

/** Selector of the hidden status line that announces validation errors. */
const VALIDATION_STATUS_SELECTOR = "[data-validation-status]";

/** Selector of the form's submit button. */
const SUBMIT_BUTTON_SELECTOR = "[type=submit]";

/**
 * Read every error message out to screen readers in one polite announcement (the form's
 * hidden status line), only when the messages changed, so nothing is repeated.
 * @param {HTMLFormElement} form - the compose form
 * @param {Record<string, string>} errors - field -> message
 * @returns {void}
 */
export function announceErrors(form, errors) {
  const announcement = form.querySelector(VALIDATION_STATUS_SELECTOR);
  if (!announcement) return;
  const summary = Object.values(errors ?? {}).join(" ");
  if (announcement.textContent !== summary) announcement.textContent = summary;
}

/**
 * Show one field's message in its error slot and mark the input (in)valid.
 * @param {HTMLFormElement} form - the compose form
 * @param {string} fieldName - one of COMPOSE_FIELDS
 * @param {string} message - the message, or "" when the field is fine
 * @returns {void}
 */
function showFieldError(form, fieldName, message) {
  const input = form.elements[fieldName];
  const errorSlot = form.querySelector(`#${composeErrorId(fieldName)}`);
  if (!input || !errorSlot) return;
  if (errorSlot.textContent !== message) errorSlot.textContent = message;
  input.setAttribute("aria-invalid", String(Boolean(message)));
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
  const fieldErrors = errors ?? {};
  for (const fieldName of COMPOSE_FIELDS)
    showFieldError(form, fieldName, fieldErrors[fieldName] || "");
  announceErrors(form, fieldErrors);
  const firstInvalidField = COMPOSE_FIELDS.find(
    (fieldName) => fieldErrors[fieldName],
  );
  if (focusFirstInvalid && firstInvalidField)
    form.elements[firstInvalidField]?.focus();
}

/**
 * Validation while the user types: re-checks the form, shows the errors they should
 * see by now, and disables the submit button while the times are wrong.
 * @param {{form: HTMLFormElement, event: object|null,
 *   writeState: import('../../records/eventPublisher.js').WriteState}} formContext - the
 *   form, the event being edited (or null) and the dialog's write state
 * @returns {{refresh(): void, markTouched(fieldName: string): void}} - re-check now;
 *   remember that the user left a field (and re-check)
 */
export function createLiveValidation({ form, event, writeState }) {
  const touchedFields = new Set();
  const refresh = () => {
    const values = readForm(form);
    const { errors } = validateForm(values, editBaseFor(event));
    const submitButton = form.querySelector(SUBMIT_BUTTON_SELECTOR);
    if (submitButton)
      submitButton.disabled =
        Boolean(writeState?.saving) || hasBlockingTimeError(values, errors);
    showErrors(form, visibleLiveErrors(values, errors, touchedFields), {
      focusFirstInvalid: false,
    });
  };
  const markTouched = (fieldName) => {
    if (!COMPOSE_FIELDS.includes(fieldName)) return;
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
export function wireLiveValidation(form, liveValidation) {
  const description = form.elements.description;
  const descriptionCounter = form.querySelector(
    `#${composeHintId("description")}`,
  );
  form.addEventListener("input", ({ target }) => {
    if (target === description && descriptionCounter)
      descriptionCounter.textContent = describeDescriptionLength(
        description.value,
      );
    liveValidation.refresh();
  });
  form.elements.timeZone?.addEventListener("change", liveValidation.refresh);
  form.addEventListener("focusout", ({ target }) =>
    liveValidation.markTouched(target?.name),
  );
}
