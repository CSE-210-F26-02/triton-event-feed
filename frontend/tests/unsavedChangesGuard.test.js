import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DISCARD_CHANGES_PROMPT,
  guardUnsavedChanges,
} from "../src/views/unsavedChangesGuard.js";

/**
 * An open dialog in the document, plus a guard with test doubles for its callbacks.
 * @param {object} [overrides] - guard options to replace
 * @returns {object} - the dialog, the guard and the doubles
 */
function setUpGuard(overrides = {}) {
  const dialog = document.createElement("dialog");
  dialog.setAttribute("open", "");
  document.body.append(dialog);
  const state = { unsaved: true, saving: false };
  const options = {
    dialog,
    hasUnsavedChanges: () => state.unsaved,
    isSaving: () => state.saving,
    confirmDiscard: vi.fn(() => false),
    closeDialog: vi.fn(() => dialog.removeAttribute("open")),
    browserHistory: { state: { page: 1 }, replaceState: vi.fn() },
    ...overrides,
  };
  return { dialog, state, options, guard: guardUnsavedChanges(options) };
}

/**
 * A hashchange event, as the browser sends it when the URL's hash changes.
 * @param {string} oldURL - the URL before the change
 * @returns {HashChangeEvent} - the event
 */
const hashChange = (oldURL) =>
  new HashChangeEvent("hashchange", {
    oldURL,
    newURL: "http://localhost/#/subscriptions",
  });

describe("guardUnsavedChanges", () => {
  afterEach(() => document.body.replaceChildren());

  it("refuses to start without its callbacks", () => {
    const dialog = document.createElement("dialog");
    expect(() => guardUnsavedChanges({ dialog })).toThrow(TypeError);
    expect(() =>
      guardUnsavedChanges({
        hasUnsavedChanges: () => false,
        isSaving: () => false,
        confirmDiscard: () => true,
        closeDialog: () => {},
      }),
    ).toThrow(/dialog/);
  });

  it("asks before closing with unsaved changes, and keeps the dialog on 'no'", () => {
    const { guard, options } = setUpGuard();
    guard.requestClose();
    expect(options.confirmDiscard).toHaveBeenCalledWith(DISCARD_CHANGES_PROMPT);
    expect(options.closeDialog).not.toHaveBeenCalled();
    options.confirmDiscard.mockReturnValueOnce(true);
    guard.requestClose();
    expect(options.closeDialog).toHaveBeenCalledTimes(1);
  });

  it("closes at once when nothing changed, but never while saving", () => {
    const { guard, options, state } = setUpGuard();
    state.saving = true;
    guard.requestClose();
    expect(options.closeDialog).not.toHaveBeenCalled();
    state.saving = false;
    state.unsaved = false;
    guard.requestClose();
    expect(options.confirmDiscard).not.toHaveBeenCalled();
    expect(options.closeDialog).toHaveBeenCalledTimes(1);
  });

  it("routes Escape (the dialog's cancel event) through the guard", () => {
    const { dialog, options } = setUpGuard();
    const escape = new Event("cancel", { cancelable: true });
    dialog.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(options.confirmDiscard).toHaveBeenCalled();
    expect(options.closeDialog).not.toHaveBeenCalled();
  });

  it("asks the browser to confirm leaving only while there are unsaved changes", () => {
    const { state } = setUpGuard();
    const firstUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(firstUnload);
    expect(firstUnload.defaultPrevented).toBe(true);
    state.unsaved = false;
    const secondUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(secondUnload);
    expect(secondUnload.defaultPrevented).toBe(false);
  });

  it("undoes a refused in-app navigation, and stops the router from seeing it", () => {
    const { options } = setUpGuard();
    const routerListener = vi.fn();
    window.addEventListener("hashchange", routerListener);
    window.dispatchEvent(hashChange("http://localhost/#/"));
    window.removeEventListener("hashchange", routerListener);
    expect(routerListener).not.toHaveBeenCalled();
    expect(options.browserHistory.replaceState).toHaveBeenCalledWith(
      { page: 1 },
      "",
      "http://localhost/#/",
    );
    expect(options.closeDialog).not.toHaveBeenCalled();
  });

  it("lets an agreed navigation through and closes the dialog", () => {
    const { options } = setUpGuard({ confirmDiscard: vi.fn(() => true) });
    const routerListener = vi.fn();
    window.addEventListener("hashchange", routerListener);
    window.dispatchEvent(hashChange("http://localhost/#/"));
    window.removeEventListener("hashchange", routerListener);
    expect(routerListener).toHaveBeenCalled();
    expect(options.closeDialog).toHaveBeenCalled();
    expect(options.browserHistory.replaceState).not.toHaveBeenCalled();
  });

  it("ignores a hash change without a previous URL (not a real navigation)", () => {
    const { options } = setUpGuard();
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(options.confirmDiscard).not.toHaveBeenCalled();
  });

  it("stops guarding once dismissed or once the dialog closes", () => {
    const { guard, options, dialog } = setUpGuard();
    guard.dismiss();
    expect(options.closeDialog).toHaveBeenCalledTimes(1);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
    dialog.setAttribute("open", "");
    window.dispatchEvent(hashChange("http://localhost/#/"));
    expect(options.confirmDiscard).not.toHaveBeenCalled();

    const second = setUpGuard();
    second.dialog.dispatchEvent(new Event("close"));
    window.dispatchEvent(hashChange("http://localhost/#/"));
    expect(second.options.confirmDiscard).not.toHaveBeenCalled();
  });
});
