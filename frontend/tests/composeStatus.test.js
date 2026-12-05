import { afterEach, describe, expect, it, vi } from "vitest";
import { SAVE_ERROR_MESSAGES } from "../src/records/eventPublisher.js";
import {
  COMPOSE_BUTTON_LABELS,
  COMPOSE_MESSAGES,
  createRetryButton,
  setStatus,
  showBusyState,
} from "../src/views/compose/composeStatus.js";

afterEach(() => document.body.replaceChildren());

/**
 * A form with a submit button labelled "Create event" and a status line.
 * @returns {{form: HTMLFormElement, status: HTMLParagraphElement,
 *   submitButton: HTMLButtonElement}} - the form and its parts
 */
function buildStatusForm() {
  const form = document.createElement("form");
  const submitButton = document.createElement("button");
  submitButton.type = "submit";
  submitButton.textContent = "Create event";
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  form.append(submitButton, status);
  document.body.append(form);
  return { form, status, submitButton };
}

describe("COMPOSE_MESSAGES", () => {
  it("includes every save error message and the form's own texts", () => {
    expect(COMPOSE_MESSAGES).toMatchObject(SAVE_ERROR_MESSAGES);
    expect(COMPOSE_MESSAGES.loginRequired).toBe("Log in to post events.");
    expect(COMPOSE_MESSAGES.posting).toBe(
      "Posting to your Bluesky repository…",
    );
    expect(COMPOSE_MESSAGES.saving).toBe("Saving…");
    expect(Object.isFrozen(COMPOSE_MESSAGES)).toBe(true);
  });
});

describe("setStatus", () => {
  it("shows progress politely and errors as an alert", () => {
    const { status } = buildStatusForm();
    setStatus(status, "Working");
    expect(status.textContent).toBe("Working");
    expect(status.getAttribute("role")).toBe("status");
    setStatus(status, "Broken", true);
    expect(status.textContent).toBe("Broken");
    expect(status.getAttribute("role")).toBe("alert");
  });

  it("ignores a missing status line and shows a missing message as empty", () => {
    expect(() => setStatus(null, "x")).not.toThrow();
    const { status } = buildStatusForm();
    setStatus(status, undefined);
    expect(status.textContent).toBe("");
  });
});

describe("showBusyState", () => {
  it("disables and relabels the submit button for a new event, then restores it", () => {
    const { form, status, submitButton } = buildStatusForm();
    const restoreForm = showBusyState(form, status, false);
    expect(submitButton.disabled).toBe(true);
    expect(submitButton.textContent).toBe(COMPOSE_BUTTON_LABELS.posting);
    expect(form.getAttribute("aria-busy")).toBe("true");
    expect(status.textContent).toBe(COMPOSE_MESSAGES.posting);
    restoreForm();
    expect(submitButton.disabled).toBe(false);
    expect(submitButton.textContent).toBe("Create event");
    expect(form.hasAttribute("aria-busy")).toBe(false);
  });

  it("uses the saving texts when editing", () => {
    const { form, status, submitButton } = buildStatusForm();
    showBusyState(form, status, true);
    expect(submitButton.textContent).toBe(COMPOSE_BUTTON_LABELS.saving);
    expect(status.textContent).toBe(COMPOSE_MESSAGES.saving);
  });

  it("still marks the form busy when it has no submit button", () => {
    const form = document.createElement("form");
    const status = document.createElement("p");
    const restoreForm = showBusyState(form, status, false);
    expect(form.getAttribute("aria-busy")).toBe("true");
    expect(() => restoreForm()).not.toThrow();
    expect(form.hasAttribute("aria-busy")).toBe(false);
  });
});

describe("createRetryButton", () => {
  it("is a plain Retry button that submits the form again", () => {
    const { form } = buildStatusForm();
    form.requestSubmit = vi.fn();
    const retryButton = createRetryButton(form);
    expect(retryButton.type).toBe("button");
    expect(retryButton.className).toBe("button");
    expect(retryButton.dataset.action).toBe("retry");
    expect(retryButton.textContent).toBe(COMPOSE_BUTTON_LABELS.retry);
    retryButton.click();
    expect(form.requestSubmit).toHaveBeenCalledOnce();
  });
});
