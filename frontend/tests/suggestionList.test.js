import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SUGGESTION_FIELD_CLASS,
  SUGGESTION_LIST_CLASS,
  SuggestionList,
  buildSuggestionField,
  comboboxAttributes,
} from "../src/views/compose/suggestionList.js";

const LIST_ID = "sample-suggestions";
const LIST_LABEL = "Sample suggestions";
const GEISEL = Object.freeze({
  title: "Geisel Library",
  detail: "9500 Gilman",
});
const SUN_GOD = Object.freeze({ title: "Sun God", detail: null });

/**
 * A text box with its list on the page, the SuggestionList drawing it, and a fake
 * owner (the suggestions here describe themselves).
 * @returns {{suggestionList: SuggestionList, input: HTMLInputElement,
 *   listElement: HTMLUListElement, owner: {describeSuggestion: Function,
 *   pickSuggestion: import("vitest").Mock}}} - the parts
 */
function sampleSuggestionList() {
  const input = document.createElement("input");
  const field = buildSuggestionField(input, {
    listId: LIST_ID,
    label: LIST_LABEL,
  });
  document.body.append(field);
  const owner = {
    describeSuggestion: (suggestion) => suggestion,
    pickSuggestion: vi.fn(),
  };
  const listElement = field.querySelector("ul");
  const suggestionList = new SuggestionList({
    input,
    list: listElement,
    owner,
  });
  return { suggestionList, input, listElement, owner };
}

/**
 * Press a key in the box, handled by the list.
 * @param {SuggestionList} suggestionList - the list
 * @param {string} key - the key's name
 * @returns {KeyboardEvent} - the handled event
 */
function pressKey(suggestionList, key) {
  const keyEvent = new KeyboardEvent("keydown", { key, cancelable: true });
  suggestionList.handleKey(keyEvent);
  return keyEvent;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("building a suggestion field", () => {
  it("wraps the box with a hidden, empty listbox right after it", () => {
    const input = document.createElement("input");
    const field = buildSuggestionField(input, {
      listId: LIST_ID,
      label: LIST_LABEL,
    });
    expect(field.className).toBe(SUGGESTION_FIELD_CLASS);
    const [box, list] = field.children;
    expect(box).toBe(input);
    expect(list.id).toBe(LIST_ID);
    expect(list.className).toBe(SUGGESTION_LIST_CLASS);
    expect(list.getAttribute("role")).toBe("listbox");
    expect(list.getAttribute("aria-label")).toBe(LIST_LABEL);
    expect(list.hidden).toBe(true);
    expect(list.children).toHaveLength(0);
  });

  it("makes the box a combobox for its list", () => {
    expect(comboboxAttributes(LIST_ID)).toEqual({
      role: "combobox",
      "aria-autocomplete": "list",
      "aria-controls": LIST_ID,
      "aria-expanded": "false",
    });
  });
});

describe("SuggestionList", () => {
  it("shows each suggestion's title and detail only while open", () => {
    const { suggestionList, input, listElement } = sampleSuggestionList();
    suggestionList.show([GEISEL, SUN_GOD]);
    expect(suggestionList.isShowing).toBe(false);
    suggestionList.setOpen(true);
    expect(suggestionList.isShowing).toBe(true);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const [geiselOption, sunGodOption] = listElement.children;
    expect(geiselOption.getAttribute("role")).toBe("option");
    expect(geiselOption.id).toBe(`${LIST_ID}-option-0`);
    expect(geiselOption.textContent).toBe("Geisel Library9500 Gilman");
    expect(sunGodOption.querySelector("span")).toBeNull();
    expect(suggestionList.suggestions).toEqual([GEISEL, SUN_GOD]);
    suggestionList.setOpen(false);
    expect(suggestionList.isShowing).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("false");
  });

  it("stays hidden while open with nothing to show", () => {
    const { suggestionList } = sampleSuggestionList();
    suggestionList.setOpen(true);
    suggestionList.show([]);
    expect(suggestionList.isShowing).toBe(false);
  });

  it("keeps the highlight when the same suggestions come again", () => {
    const { suggestionList, input, listElement } = sampleSuggestionList();
    suggestionList.setOpen(true);
    suggestionList.show([GEISEL, SUN_GOD]);
    pressKey(suggestionList, "ArrowDown");
    suggestionList.show([GEISEL, SUN_GOD]);
    expect(input.getAttribute("aria-activedescendant")).toBe(
      listElement.children[0].id,
    );
    suggestionList.show([SUN_GOD]);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("lets the owner fill the form with a clicked suggestion, keeping focus", () => {
    const { suggestionList, listElement, owner } = sampleSuggestionList();
    suggestionList.setOpen(true);
    suggestionList.show([GEISEL, SUN_GOD]);
    const sunGodOption = listElement.children[1];
    const mouseDown = new MouseEvent("mousedown", { cancelable: true });
    sunGodOption.dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(true);
    sunGodOption.click();
    expect(owner.pickSuggestion).toHaveBeenCalledWith(SUN_GOD);
    expect(suggestionList.isShowing).toBe(false);
  });
});

describe("SuggestionList keys", () => {
  it("moves the highlight with the arrows and picks it with Enter", () => {
    const { suggestionList, input, listElement, owner } =
      sampleSuggestionList();
    suggestionList.setOpen(true);
    suggestionList.show([GEISEL, SUN_GOD]);
    expect(pressKey(suggestionList, "ArrowUp").defaultPrevented).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(
      listElement.children[1].id,
    );
    expect(pressKey(suggestionList, "Enter").defaultPrevented).toBe(true);
    expect(owner.pickSuggestion).toHaveBeenCalledWith(SUN_GOD);
  });

  it("lets Enter submit as usual when nothing is highlighted", () => {
    const { suggestionList, owner } = sampleSuggestionList();
    suggestionList.setOpen(true);
    suggestionList.show([GEISEL]);
    expect(pressKey(suggestionList, "Enter").defaultPrevented).toBe(false);
    expect(owner.pickSuggestion).not.toHaveBeenCalled();
  });

  it("closes on Escape, and an arrow key opens it again", () => {
    const { suggestionList, input } = sampleSuggestionList();
    suggestionList.setOpen(true);
    suggestionList.show([GEISEL]);
    pressKey(suggestionList, "ArrowDown");
    expect(pressKey(suggestionList, "Escape").defaultPrevented).toBe(true);
    expect(suggestionList.isShowing).toBe(false);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    expect(pressKey(suggestionList, "Escape").defaultPrevented).toBe(false);
    pressKey(suggestionList, "ArrowDown");
    expect(suggestionList.isShowing).toBe(true);
  });

  it("ignores the arrows with nothing to show, and other keys always", () => {
    const { suggestionList, input } = sampleSuggestionList();
    expect(pressKey(suggestionList, "ArrowDown").defaultPrevented).toBe(false);
    expect(suggestionList.isShowing).toBe(false);
    suggestionList.show([GEISEL]);
    suggestionList.setOpen(true);
    expect(pressKey(suggestionList, "a").defaultPrevented).toBe(false);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  });
});
