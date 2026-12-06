/**
 * The search box's suggestion list (#13): drawing it, moving through it with the arrow
 * keys, and picking a suggestion (views/searchField.js has the box itself). Loaded the
 * first time the box is focused, with the suggestion builder.
 * @module views/searchSuggestionList
 */
import { createElementTree } from "../dom.js";
import { searchSuggestions } from "../events/searchSuggestions.js";

/** @typedef {import("./searchField.js").SearchFieldState} SearchFieldState */

/** Id prefix of each suggestion (the combobox's aria-activedescendant). */
const SUGGESTION_ID_PREFIX = "search-suggestion-";

/** No suggestion is highlighted. */
const NO_ACTIVE_SUGGESTION = -1;

/**
 * Mark the highlighted suggestion and point the combobox at it.
 * @param {SearchFieldState} field - the search field
 * @returns {void}
 */
function showActiveSuggestion(field) {
  const options = [...field.list.children];
  for (const [index, option] of options.entries())
    option.setAttribute("aria-selected", String(index === field.active));
  const activeOption = options[field.active];
  if (activeOption) {
    field.input.setAttribute("aria-activedescendant", activeOption.id);
    activeOption.scrollIntoView?.({ block: "nearest" });
  } else field.input.removeAttribute("aria-activedescendant");
}

/**
 * Pick a suggestion: put its label in the box and report it.
 * @param {SearchFieldState} field - the search field
 * @param {import('../events/searchSuggestions.js').SearchSuggestion} suggestion - the pick
 * @returns {void}
 */
function pickSuggestion(field, { type, value, label }) {
  field.reportTyping.cancel();
  field.input.value = label;
  closeSuggestions(field);
  field.onChange({ searchText: label, searchChoice: { type, value, label } });
}

/**
 * One suggestion in the list: its label in bold, then its grey context words.
 * @param {SearchFieldState} field - the search field
 * @param {import('../events/searchSuggestions.js').SearchSuggestion} suggestion - the
 *   suggestion
 * @param {number} index - its position in the list
 * @returns {HTMLLIElement} - the option
 */
const renderSuggestion = (field, suggestion, index) =>
  createElementTree(
    "li",
    {
      id: `${SUGGESTION_ID_PREFIX}${index}`,
      class: "search-field__option",
      role: "option",
      // Keep focus in the box, so a click does not close the list before it lands.
      onmousedown: (mouseEvent) => mouseEvent.preventDefault(),
      onclick: () => pickSuggestion(field, suggestion),
    },
    createElementTree("strong", null, suggestion.label),
    ...suggestion.context.map((text) => createElementTree("span", null, text)),
  );

/**
 * Whether two suggestion lists are the same (then the list is not redrawn, so the
 * highlighted suggestion stays).
 * @param {object[]} current - the suggestions shown
 * @param {object[]} next - the new suggestions
 * @returns {boolean} - true when they are equal
 */
const sameSuggestions = (current, next) =>
  JSON.stringify(current) === JSON.stringify(next);

/**
 * Redraw the suggestion list for the text in the box.
 * @param {SearchFieldState} field - the search field
 * @returns {void}
 */
export function renderSuggestions(field) {
  const { filterState, events, groups } = field.shown;
  const next = field.open
    ? searchSuggestions(field.input.value, {
        events,
        groups,
        currentGroup: filterState.group,
      })
    : [];
  if (sameSuggestions(field.suggestions, next)) return;
  field.suggestions = next;
  field.active = NO_ACTIVE_SUGGESTION;
  field.list.replaceChildren(
    ...next.map((suggestion, index) =>
      renderSuggestion(field, suggestion, index),
    ),
  );
  field.list.hidden = next.length === 0;
  field.input.setAttribute("aria-expanded", String(!field.list.hidden));
  showActiveSuggestion(field);
}

/**
 * Close the suggestion list.
 * @param {SearchFieldState} field - the search field
 * @returns {void}
 */
export function closeSuggestions(field) {
  field.open = false;
  renderSuggestions(field);
}

/**
 * Move the highlight up or down the list (wrapping around), opening it first.
 * @param {SearchFieldState} field - the search field
 * @param {KeyboardEvent} keyEvent - the ArrowUp or ArrowDown press
 * @returns {void}
 */
function moveHighlight(field, keyEvent) {
  field.open = true;
  renderSuggestions(field);
  const count = field.suggestions.length;
  if (!count) return;
  keyEvent.preventDefault();
  const step = keyEvent.key === "ArrowDown" ? 1 : -1;
  field.active =
    field.active === NO_ACTIVE_SUGGESTION && step === -1
      ? count - 1
      : (field.active + step + count) % count;
  showActiveSuggestion(field);
}

/**
 * Keyboard use of the combobox: Escape closes the list, Enter picks the highlighted
 * suggestion, and the arrow keys move the highlight.
 * @param {SearchFieldState} field - the search field
 * @param {KeyboardEvent} keyEvent - the key press
 * @returns {void}
 */
export function handleKey(field, keyEvent) {
  if (keyEvent.key === "Escape" && !field.list.hidden) {
    keyEvent.preventDefault();
    closeSuggestions(field);
  } else if (keyEvent.key === "Enter" && field.active >= 0) {
    keyEvent.preventDefault();
    pickSuggestion(field, field.suggestions[field.active]);
  } else if (keyEvent.key === "ArrowDown" || keyEvent.key === "ArrowUp")
    moveHighlight(field, keyEvent);
}
