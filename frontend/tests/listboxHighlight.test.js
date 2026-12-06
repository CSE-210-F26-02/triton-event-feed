import { describe, expect, it, vi } from "vitest";
import {
  NO_ACTIVE_OPTION,
  isHighlightKey,
  nextActiveOption,
  showActiveOption,
} from "../src/views/listboxHighlight.js";

/** Options in the sample lists. */
const OPTION_COUNT = 3;

/**
 * A combobox box and a listbox with OPTION_COUNT options.
 * @returns {{input: HTMLInputElement, list: HTMLUListElement}} - the two elements
 */
function sampleCombobox() {
  const input = document.createElement("input");
  const list = document.createElement("ul");
  for (let index = 0; index < OPTION_COUNT; index += 1) {
    const option = document.createElement("li");
    option.id = `sample-option-${index}`;
    list.append(option);
  }
  return { input, list };
}

describe("isHighlightKey", () => {
  it("is true for the up and down arrows only", () => {
    expect(isHighlightKey("ArrowDown")).toBe(true);
    expect(isHighlightKey("ArrowUp")).toBe(true);
    for (const key of ["Enter", "ArrowLeft", "toString", ""])
      expect(isHighlightKey(key)).toBe(false);
  });
});

describe("nextActiveOption", () => {
  it("moves down and up, wrapping around at either end", () => {
    expect(nextActiveOption(NO_ACTIVE_OPTION, OPTION_COUNT, "ArrowDown")).toBe(
      0,
    );
    expect(nextActiveOption(0, OPTION_COUNT, "ArrowDown")).toBe(1);
    expect(nextActiveOption(2, OPTION_COUNT, "ArrowDown")).toBe(0);
    expect(nextActiveOption(0, OPTION_COUNT, "ArrowUp")).toBe(2);
    expect(nextActiveOption(2, OPTION_COUNT, "ArrowUp")).toBe(1);
  });

  it("goes to the last option on ArrowUp with nothing highlighted", () => {
    expect(nextActiveOption(NO_ACTIVE_OPTION, OPTION_COUNT, "ArrowUp")).toBe(2);
  });

  it("keeps the highlight for other keys, and has none in an empty list", () => {
    expect(nextActiveOption(1, OPTION_COUNT, "Enter")).toBe(1);
    for (const optionCount of [0, -1, 1.5, Number.NaN, undefined])
      expect(nextActiveOption(0, optionCount, "ArrowDown")).toBe(
        NO_ACTIVE_OPTION,
      );
  });
});

describe("showActiveOption", () => {
  it("marks the highlighted option and points the box at it", () => {
    const { input, list } = sampleCombobox();
    const scrollIntoView = vi.fn();
    list.children[1].scrollIntoView = scrollIntoView;
    showActiveOption(input, list, 1);
    const selected = [...list.children].map((option) =>
      option.getAttribute("aria-selected"),
    );
    expect(selected).toEqual(["false", "true", "false"]);
    expect(input.getAttribute("aria-activedescendant")).toBe("sample-option-1");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("clears the box's pointer when nothing is highlighted", () => {
    const { input, list } = sampleCombobox();
    showActiveOption(input, list, 0);
    showActiveOption(input, list, NO_ACTIVE_OPTION);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    expect(list.querySelector('[aria-selected="true"]')).toBeNull();
  });
});
