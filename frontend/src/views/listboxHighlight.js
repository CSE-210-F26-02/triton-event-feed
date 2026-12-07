/**
 * The highlighted option of a suggestion list under a text box (an ARIA combobox and
 * its listbox): moving the highlight with the arrow keys and showing it. Shared by the
 * search box's suggestions (views/searchSuggestionList.js) and the compose form's
 * place suggestions (views/compose/placeSuggestionList.js), so both behave alike.
 * @module views/listboxHighlight
 */

/** No option is highlighted. */
export const NO_ACTIVE_OPTION = -1;

/** How far each arrow key moves the highlight down the list. */
const HIGHLIGHT_STEP_BY_KEY = Object.freeze({ ArrowDown: 1, ArrowUp: -1 });

/**
 * Whether a key moves the highlight (ArrowDown or ArrowUp).
 * @param {string} key - the pressed key's name (KeyboardEvent.key)
 * @returns {boolean} - true for the arrow keys that move it
 */
export const isHighlightKey = (key) =>
  Object.hasOwn(HIGHLIGHT_STEP_BY_KEY, key);

/**
 * The option highlighted after an arrow key, wrapping around at either end. ArrowUp
 * with nothing highlighted goes to the last option.
 * @param {number} activeIndex - the highlighted option's index, or NO_ACTIVE_OPTION
 * @param {number} optionCount - how many options the list has
 * @param {string} key - "ArrowDown" or "ArrowUp" (any other key keeps the highlight)
 * @returns {number} - the new index, or NO_ACTIVE_OPTION when the list is empty
 */
export function nextActiveOption(activeIndex, optionCount, key) {
  if (!Number.isInteger(optionCount) || optionCount <= 0)
    return NO_ACTIVE_OPTION;
  if (!isHighlightKey(key)) return activeIndex;
  const step = HIGHLIGHT_STEP_BY_KEY[key];
  if (activeIndex === NO_ACTIVE_OPTION && step < 0) return optionCount - 1;
  return (activeIndex + step + optionCount) % optionCount;
}

/**
 * Mark the highlighted option and point the combobox at it (aria-activedescendant),
 * scrolling it into view.
 * @param {HTMLInputElement} input - the combobox (the text box)
 * @param {HTMLElement} list - the listbox, whose children are the options
 * @param {number} activeIndex - the highlighted option's index, or NO_ACTIVE_OPTION
 * @returns {void}
 */
export function showActiveOption(input, list, activeIndex) {
  const options = [...list.children];
  for (const [index, option] of options.entries())
    option.setAttribute("aria-selected", String(index === activeIndex));
  const activeOption = options[activeIndex];
  if (activeOption) {
    input.setAttribute("aria-activedescendant", activeOption.id);
    activeOption.scrollIntoView?.({ block: "nearest" });
  } else input.removeAttribute("aria-activedescendant");
}
