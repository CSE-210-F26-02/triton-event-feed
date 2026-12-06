/**
 * src/views/searchField.js (#13): the search box with its ✕ button and suggestions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchSuggestions } from "../src/events/searchSuggestions.js";
import {
  SEARCH_PLACEHOLDER,
  createSearchField,
} from "../src/views/searchField.js";

const GROUP_URI = "at://did:plc:club/app.communitymap.group/triton-eats";
const TACO = {
  uri: "at://did:plc:host/app.communitymap.event/taco",
  name: "Taco Tuesday",
  group: { uri: GROUP_URI, cid: "bafy" },
  location: { name: "Price Center" },
};
const NO_FILTERS = Object.freeze({ searchText: "", group: "" });

/**
 * A search field in the page, drawn with the taco event listed.
 * @param {object} [filterState] - the filters to draw
 * @returns {{field: object, input: HTMLInputElement, onChange: Function,
 *   clear: HTMLButtonElement, list: HTMLUListElement}} - the field and its parts
 */
function setUp(filterState = NO_FILTERS) {
  const onChange = vi.fn();
  const field = createSearchField({
    inputId: "search",
    onChange,
    debounceMs: 300,
    suggest: searchSuggestions,
  });
  document.body.append(field.element);
  field.render({ filterState, events: [TACO], groups: [] });
  return {
    field,
    onChange,
    input: field.input,
    clear: field.element.querySelector('[aria-label="Clear search"]'),
    list: field.element.querySelector('[role="listbox"]'),
  };
}

/**
 * Type into the box.
 * @param {HTMLInputElement} input - the box
 * @param {string} text - the new text
 * @returns {void}
 */
function type(input, text) {
  input.focus();
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

const press = (input, key) =>
  input.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true }));

describe("searchField", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("is a combobox with the new placeholder, reporting typed text after the delay", () => {
    const { input, onChange, clear } = setUp();
    expect(input.placeholder).toBe(SEARCH_PLACEHOLDER);
    expect(input.getAttribute("role")).toBe("combobox");
    expect(clear.hidden).toBe(true);
    type(input, "ta");
    expect(clear.hidden).toBe(false);
    type(input, "tacos");
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ searchText: "tacos" });
  });

  it("shows suggestions while typing and picks one with the keyboard", () => {
    const { input, list, onChange } = setUp();
    type(input, "t");
    expect(list.hidden).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const labels = [...list.querySelectorAll("strong")].map(
      (label) => label.textContent,
    );
    expect(labels).toEqual(["Taco Tuesday", "triton-eats", "Price Center"]);
    press(input, "ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(
      "search-suggestion-0",
    );
    press(input, "ArrowUp");
    press(input, "ArrowUp");
    expect(input.getAttribute("aria-activedescendant")).toBe(
      "search-suggestion-1",
    );
    press(input, "Enter");
    expect(onChange).toHaveBeenLastCalledWith({
      searchText: "triton-eats",
      searchChoice: { type: "club", value: GROUP_URI, label: "triton-eats" },
    });
    expect(input.value).toBe("triton-eats");
    expect(list.hidden).toBe(true);
    vi.advanceTimersByTime(300);
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("picks a suggestion with a click, and Escape closes the list", () => {
    const { input, list, onChange } = setUp();
    type(input, "taco");
    press(input, "Escape");
    expect(list.hidden).toBe(true);
    press(input, "ArrowDown");
    expect(list.hidden).toBe(false);
    list.querySelector("li").click();
    expect(onChange).toHaveBeenLastCalledWith({
      searchText: "Taco Tuesday",
      searchChoice: { type: "event", value: TACO.uri, label: "Taco Tuesday" },
    });
  });

  it("✕ empties the box, keeps focus, clears the search and cancels a pending report", () => {
    const { field, input, clear, onChange } = setUp();
    field.render({
      filterState: { searchText: "tacos", group: "" },
      events: [TACO],
      groups: [],
    });
    expect(clear.hidden).toBe(false);
    type(input, "tacos near campus");
    clear.click();
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(clear.hidden).toBe(true);
    expect(onChange).toHaveBeenLastCalledWith({ searchText: "" });
    vi.advanceTimersByTime(300);
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("drops a picked suggestion when the user types over it", () => {
    const choice = { type: "event", value: TACO.uri, label: "Taco Tuesday" };
    const { input, onChange } = setUp({
      searchText: "Taco Tuesday",
      group: "",
      searchChoice: choice,
    });
    input.dispatchEvent(new Event("focus"));
    type(input, "Taco");
    vi.advanceTimersByTime(300);
    expect(onChange).toHaveBeenCalledWith({
      searchText: "Taco",
      searchChoice: null,
    });
  });

  it("leaves the box alone while the user types, and shows the applied text otherwise", () => {
    const { field, input } = setUp();
    type(input, "typing");
    field.render({
      filterState: { searchText: "applied", group: "" },
      events: [],
      groups: [],
    });
    expect(input.value).toBe("typing");
    input.blur();
    field.render({
      filterState: { searchText: "applied", group: "" },
      events: [],
      groups: [],
    });
    expect(input.value).toBe("applied");
  });

  it("loads the suggestions the first time the user types", async () => {
    vi.useRealTimers();
    const field = createSearchField({
      inputId: "search",
      onChange: vi.fn(),
      debounceMs: 300,
    });
    document.body.append(field.element);
    field.render({ filterState: NO_FILTERS, events: [TACO], groups: [] });
    type(field.input, "taco");
    await vi.waitFor(() =>
      expect(field.element.querySelector("li strong")?.textContent).toBe(
        "Taco Tuesday",
      ),
    );
  });
});
