import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DELETE_CONFIRMATION_ACTIONS,
  buildDeleteConfirmation,
  deleteConfirmationQuestion,
  wireDeleteConfirmation,
} from "../src/views/deleteConfirmation.js";

const TITLE_ID = "test-delete-title";

/**
 * A Delete button and its wired confirmation panel, attached to the page so focus works.
 * @param {unknown} eventName - the name shown in the question
 * @returns {{deleteButton: HTMLButtonElement, panel: HTMLElement,
 *   onConfirm: import('vitest').Mock, button: (action: string) => HTMLElement}} - the
 *   pieces, plus a lookup for the panel's buttons
 */
function setUp(eventName = "Taco Night") {
  const deleteButton = document.createElement("button");
  const panel = buildDeleteConfirmation({ eventName, titleId: TITLE_ID });
  const onConfirm = vi.fn();
  document.body.append(deleteButton, panel);
  wireDeleteConfirmation({ deleteButton, panel, onConfirm });
  const button = (action) => panel.querySelector(`[data-action="${action}"]`);
  return { deleteButton, panel, onConfirm, button };
}

afterEach(() => document.body.replaceChildren());

describe("deleteConfirmationQuestion", () => {
  it("names the event and warns it cannot be undone", () => {
    expect(deleteConfirmationQuestion("Taco Night")).toBe(
      "Delete “Taco Night”? This cannot be undone.",
    );
  });

  it.each([undefined, null, 42, { name: "x" }])(
    "shows no name for a non-string name (%s)",
    (badName) => {
      expect(deleteConfirmationQuestion(badName)).toBe(
        "Delete “”? This cannot be undone.",
      );
    },
  );
});

describe("buildDeleteConfirmation", () => {
  it("starts hidden as a labelled alertdialog", () => {
    const panel = buildDeleteConfirmation({
      eventName: "Taco Night",
      titleId: TITLE_ID,
    });
    expect(panel.hidden).toBe(true);
    expect(panel.getAttribute("role")).toBe("alertdialog");
    expect(panel.getAttribute("aria-labelledby")).toBe(TITLE_ID);
    expect(panel.querySelector(`#${TITLE_ID}`).textContent).toContain(
      "Taco Night",
    );
  });

  it("shows a name containing markup as plain text", () => {
    const hostileName = '<img src=x onerror="alert(1)">';
    const panel = buildDeleteConfirmation({
      eventName: hostileName,
      titleId: TITLE_ID,
    });
    expect(panel.querySelector("img")).toBeNull();
    expect(panel.textContent).toContain(hostileName);
  });
});

describe("wireDeleteConfirmation", () => {
  it("Delete shows the panel and focuses Confirm", () => {
    const { deleteButton, panel, button } = setUp();
    expect(deleteButton.getAttribute("aria-expanded")).toBe("false");
    deleteButton.click();
    expect(panel.hidden).toBe(false);
    expect(deleteButton.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(
      button(DELETE_CONFIRMATION_ACTIONS.confirm),
    );
  });

  it("Cancel hides the panel, returns focus and confirms nothing", () => {
    const { deleteButton, panel, onConfirm, button } = setUp();
    deleteButton.click();
    button(DELETE_CONFIRMATION_ACTIONS.cancel).click();
    expect(panel.hidden).toBe(true);
    expect(deleteButton.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(deleteButton);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("Confirm calls onConfirm once and hides the panel", () => {
    const { deleteButton, panel, onConfirm, button } = setUp();
    deleteButton.click();
    button(DELETE_CONFIRMATION_ACTIONS.confirm).click();
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(panel.hidden).toBe(true);
  });
});
