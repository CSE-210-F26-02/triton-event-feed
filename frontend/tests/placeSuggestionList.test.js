import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLACE_COMBOBOX_ATTRIBUTES,
  PLACE_FIELD_CLASS,
  PLACE_SUGGESTIONS_CLASS,
  PLACE_SUGGESTIONS_LIST_ID,
  buildPlaceField,
  buildPlaceSuggestionList,
  createPlaceListState,
  handlePlaceListKey,
  setPlaceListOpen,
  showPlaceOptions,
} from "../src/views/compose/placeSuggestionList.js";

/** Places as views/compose/placeSuggestions.js offers them. */
const GEISEL_LIBRARY = Object.freeze({
  name: "Geisel Library",
  address: "9500 Gilman Drive",
  lat: 32.8811393,
  lng: -117.2375798,
});
const SUN_GOD_STATUE = Object.freeze({
  name: "Sun God",
  address: null,
  lat: 32.878,
  lng: -117.2405,
});

/**
 * A box with its suggestion list, on the page, and the list's state.
 * @returns {{state: object, onPick: import("vitest").Mock}} - the state, and the fake
 *   that fills the form with a pick
 */
function samplePlaceList() {
  const input = document.createElement("input");
  const placeField = buildPlaceField(input);
  document.body.append(placeField);
  const onPick = vi.fn();
  const state = createPlaceListState({
    input,
    list: placeField.querySelector("ul"),
    onPick,
  });
  return { state, onPick };
}

/**
 * Press a key in the box.
 * @param {object} state - the list's state
 * @param {string} key - the key's name
 * @returns {KeyboardEvent} - the handled event
 */
function pressKey(state, key) {
  const keyEvent = new KeyboardEvent("keydown", { key, cancelable: true });
  handlePlaceListKey(state, keyEvent);
  return keyEvent;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("building the list", () => {
  it("is a hidden, empty listbox", () => {
    const list = buildPlaceSuggestionList();
    expect(list.tagName).toBe("UL");
    expect(list.id).toBe(PLACE_SUGGESTIONS_LIST_ID);
    expect(list.className).toBe(PLACE_SUGGESTIONS_CLASS);
    expect(list.getAttribute("role")).toBe("listbox");
    expect(list.getAttribute("aria-label")).toBeTruthy();
    expect(list.hidden).toBe(true);
    expect(list.children).toHaveLength(0);
  });

  it("wraps the box with the list right after it", () => {
    const input = document.createElement("input");
    const placeField = buildPlaceField(input);
    expect(placeField.className).toBe(PLACE_FIELD_CLASS);
    expect([...placeField.children].map((child) => child.tagName)).toEqual([
      "INPUT",
      "UL",
    ]);
  });

  it("names the list from the combobox box", () => {
    expect(PLACE_COMBOBOX_ATTRIBUTES).toEqual({
      role: "combobox",
      "aria-autocomplete": "list",
      "aria-controls": PLACE_SUGGESTIONS_LIST_ID,
      "aria-expanded": "false",
    });
  });
});

describe("showing places", () => {
  it("shows each place's name and address only while open", () => {
    const { state } = samplePlaceList();
    showPlaceOptions(state, [GEISEL_LIBRARY, SUN_GOD_STATUE]);
    expect(state.list.hidden).toBe(true);
    setPlaceListOpen(state, true);
    expect(state.list.hidden).toBe(false);
    expect(state.input.getAttribute("aria-expanded")).toBe("true");
    const [geiselOption, sunGodOption] = state.list.children;
    expect(geiselOption.getAttribute("role")).toBe("option");
    expect(geiselOption.textContent).toBe("Geisel Library9500 Gilman Drive");
    expect(sunGodOption.querySelector("span")).toBeNull();
    setPlaceListOpen(state, false);
    expect(state.list.hidden).toBe(true);
    expect(state.input.getAttribute("aria-expanded")).toBe("false");
  });

  it("stays hidden while open with no places", () => {
    const { state } = samplePlaceList();
    setPlaceListOpen(state, true);
    showPlaceOptions(state, []);
    expect(state.list.hidden).toBe(true);
  });

  it("keeps the highlight when the same places come again, and drops it for new ones", () => {
    const { state } = samplePlaceList();
    setPlaceListOpen(state, true);
    showPlaceOptions(state, [GEISEL_LIBRARY, SUN_GOD_STATUE]);
    pressKey(state, "ArrowDown");
    showPlaceOptions(state, [GEISEL_LIBRARY, SUN_GOD_STATUE]);
    expect(state.activeIndex).toBe(0);
    showPlaceOptions(state, [SUN_GOD_STATUE]);
    expect(state.activeIndex).toBe(-1);
    expect(state.list.children).toHaveLength(1);
  });

  it("picks a clicked place, keeping focus in the box", () => {
    const { state, onPick } = samplePlaceList();
    setPlaceListOpen(state, true);
    showPlaceOptions(state, [GEISEL_LIBRARY, SUN_GOD_STATUE]);
    const sunGodOption = state.list.children[1];
    const mouseDown = new MouseEvent("mousedown", { cancelable: true });
    sunGodOption.dispatchEvent(mouseDown);
    expect(mouseDown.defaultPrevented).toBe(true);
    sunGodOption.click();
    expect(onPick).toHaveBeenCalledWith(SUN_GOD_STATUE);
    expect(state.list.hidden).toBe(true);
  });
});

describe("handlePlaceListKey", () => {
  it("moves the highlight with the arrows and picks it with Enter", () => {
    const { state, onPick } = samplePlaceList();
    setPlaceListOpen(state, true);
    showPlaceOptions(state, [GEISEL_LIBRARY, SUN_GOD_STATUE]);
    expect(pressKey(state, "ArrowUp").defaultPrevented).toBe(true);
    expect(state.input.getAttribute("aria-activedescendant")).toBe(
      state.list.children[1].id,
    );
    expect(pressKey(state, "Enter").defaultPrevented).toBe(true);
    expect(onPick).toHaveBeenCalledWith(SUN_GOD_STATUE);
  });

  it("lets Enter submit as usual when nothing is highlighted", () => {
    const { state, onPick } = samplePlaceList();
    setPlaceListOpen(state, true);
    showPlaceOptions(state, [GEISEL_LIBRARY]);
    expect(pressKey(state, "Enter").defaultPrevented).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("closes on Escape, and an arrow key opens it again", () => {
    const { state } = samplePlaceList();
    setPlaceListOpen(state, true);
    showPlaceOptions(state, [GEISEL_LIBRARY]);
    pressKey(state, "ArrowDown");
    expect(pressKey(state, "Escape").defaultPrevented).toBe(true);
    expect(state.list.hidden).toBe(true);
    expect(state.activeIndex).toBe(-1);
    expect(pressKey(state, "Escape").defaultPrevented).toBe(false);
    pressKey(state, "ArrowDown");
    expect(state.list.hidden).toBe(false);
    expect(state.activeIndex).toBe(0);
  });

  it("ignores the arrows when there are no places, and other keys always", () => {
    const { state } = samplePlaceList();
    expect(pressKey(state, "ArrowDown").defaultPrevented).toBe(false);
    expect(state.list.hidden).toBe(true);
    showPlaceOptions(state, [GEISEL_LIBRARY]);
    setPlaceListOpen(state, true);
    expect(pressKey(state, "a").defaultPrevented).toBe(false);
    expect(state.activeIndex).toBe(-1);
  });
});
