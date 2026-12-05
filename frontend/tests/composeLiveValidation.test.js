import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildForm,
  composeErrorId,
  composeHintId,
} from "../src/views/compose/composeForm.js";
import {
  announceErrors,
  createLiveValidation,
  showErrors,
  wireLiveValidation,
} from "../src/views/compose/composeLiveValidation.js";

/** Only Date is faked, so "now" is fixed: December 1, 2026, 12:00 PM Pacific. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T20:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

/**
 * A new-event form, attached to the page so focus works.
 * @returns {HTMLFormElement} - the form
 */
function buildAttachedForm() {
  const form = buildForm(null);
  document.body.append(form);
  return form;
}

/**
 * Type a value into an input as the user would (fires a bubbling input event).
 * @param {HTMLInputElement|HTMLTextAreaElement} input - the input
 * @param {string} value - the new value
 * @returns {void}
 */
function typeInto(input, value) {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("announceErrors", () => {
  it("announces every message once, and does nothing without a status line", () => {
    const form = buildAttachedForm();
    const announcement = form.querySelector("[data-validation-status]");
    announceErrors(form, { name: "A.", lat: "B." });
    expect(announcement.textContent).toBe("A. B.");
    announceErrors(form, null);
    expect(announcement.textContent).toBe("");
    expect(() =>
      announceErrors(document.createElement("form"), { name: "x" }),
    ).not.toThrow();
  });
});

describe("showErrors", () => {
  it("fills the error slots, marks the inputs and focuses the first invalid one", () => {
    const form = buildAttachedForm();
    showErrors(form, { lat: "Bad latitude.", name: "Name needed." });
    expect(form.querySelector(`#${composeErrorId("name")}`).textContent).toBe(
      "Name needed.",
    );
    expect(form.elements.name.getAttribute("aria-invalid")).toBe("true");
    expect(form.elements.address.getAttribute("aria-invalid")).toBe("false");
    expect(document.activeElement).toBe(form.elements.name);
  });

  it("leaves focus alone when asked and tolerates no errors", () => {
    const form = buildAttachedForm();
    showErrors(form, { name: "x" }, { focusFirstInvalid: false });
    expect(document.activeElement).not.toBe(form.elements.name);
    showErrors(form, undefined);
    expect(form.elements.name.getAttribute("aria-invalid")).toBe("false");
  });
});

describe("createLiveValidation", () => {
  it("only shows a touched field's error, and ignores unknown field names", () => {
    const form = buildAttachedForm();
    const nameError = form.querySelector(`#${composeErrorId("name")}`);
    const liveValidation = createLiveValidation({
      form,
      event: null,
      writeState: { saving: false },
    });
    liveValidation.refresh();
    expect(nameError.textContent).toBe("");
    liveValidation.markTouched("not-a-field");
    expect(nameError.textContent).toBe("");
    liveValidation.markTouched("name");
    expect(nameError.textContent).not.toBe("");
  });

  it("disables submitting while a write is in flight", () => {
    const form = buildAttachedForm();
    createLiveValidation({
      form,
      event: null,
      writeState: { saving: true },
    }).refresh();
    expect(form.querySelector("[type=submit]").disabled).toBe(true);
  });
});

describe("wireLiveValidation", () => {
  it("updates the description counter and re-checks on input, change and leaving", () => {
    const form = buildAttachedForm();
    const liveValidation = { refresh: vi.fn(), markTouched: vi.fn() };
    wireLiveValidation(form, liveValidation);
    typeInto(form.elements.description, "Hi 👋");
    expect(
      form.querySelector(`#${composeHintId("description")}`).textContent,
    ).toMatch(/^4 \//);
    expect(liveValidation.refresh).toHaveBeenCalledTimes(1);
    form.elements.timeZone.dispatchEvent(new Event("change"));
    expect(liveValidation.refresh).toHaveBeenCalledTimes(2);
    form.elements.name.dispatchEvent(
      new FocusEvent("focusout", { bubbles: true }),
    );
    expect(liveValidation.markTouched).toHaveBeenCalledWith("name");
  });
});
