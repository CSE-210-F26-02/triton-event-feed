/**
 * The filter bar's search box (#13): "Search events, clubs, or places", with a clear
 * (✕) button and a list of suggestions under it (events/searchChoice.js). The box is an
 * ARIA combobox: arrow keys move through the suggestions, Enter picks one, Escape
 * closes the list, and a tap or click picks one too.
 * Typing reports the text (debounced) as onChange({searchText}); picking a suggestion
 * reports onChange({searchText: its label, searchChoice}) at once. The suggestions
 * and the list's code (views/searchSuggestionList.js) load the first time the box is
 * focused.
 * @module views/searchField
 */
import { createElementTree } from "../dom.js";
import { createLazyLoader, debounce, runInBackground } from "../util.js";

/** The search box's placeholder, also its (visually hidden) label. */
export const SEARCH_PLACEHOLDER = "Search events, clubs, or places";

/** Id of the suggestion list (the combobox's aria-controls). */
export const SEARCH_SUGGESTIONS_ID = "search-suggestions";

/** No suggestion is highlighted. */
const NO_ACTIVE_SUGGESTION = -1;

/**
 * @typedef {object} SearchFieldState
 * @property {HTMLInputElement} input - the search box
 * @property {HTMLButtonElement} clearButton - the ✕ button
 * @property {HTMLUListElement} list - the suggestion list
 * @property {{cancel(): void} & ((searchText: string) => void)} reportTyping - reports
 *   typed text after the debounce delay
 * @property {(patch: object) => void} onChange - receives each change
 * @property {{filterState: object, events: object[], groups: object[]}} shown - what
 *   the bar drew last (the suggestions are built from it)
 * @property {import('../events/searchSuggestions.js').SearchSuggestion[]} suggestions -
 *   the suggestions in the list
 * @property {typeof import('./searchSuggestionList.js')|null} suggestionList - the
 *   list's code, once loaded
 * @property {() => Promise<void>} loadSuggestionList - loads it (once), then draws
 *   the list
 * @property {number} active - the highlighted suggestion's index, or -1
 * @property {boolean} open - whether the list may show (the user is typing in the box)
 */

/**
 * Report a new search text, dropping a picked suggestion (the user typed over it).
 * @param {SearchFieldState} field - the search field
 * @param {string} searchText - the new text
 * @returns {void}
 */
function reportSearchText(field, searchText) {
  field.onChange(
    field.shown.filterState.searchChoice
      ? { searchText, searchChoice: null }
      : { searchText },
  );
}

/**
 * Redraw the suggestion list, loading its code first the first time.
 * @param {SearchFieldState} field - the search field
 * @returns {void}
 */
function showSuggestions(field) {
  if (field.suggestionList) field.suggestionList.renderSuggestions(field);
  else if (field.open)
    runInBackground(field.loadSuggestionList(), "Loading search suggestions");
}

/**
 * Close the suggestion list (it is only ever open once its code has loaded).
 * @param {SearchFieldState} field - the search field
 * @returns {void}
 */
function closeSuggestions(field) {
  field.open = false;
  field.suggestionList?.closeSuggestions(field);
}

/**
 * The user typed: show the ✕ button and the suggestions, and report the text.
 * @param {SearchFieldState} field - the search field
 * @returns {void}
 */
function handleInput(field) {
  field.clearButton.hidden = !field.input.value;
  field.open = true;
  showSuggestions(field);
  field.reportTyping(field.input.value);
}

/**
 * ✕: empty the box, keep focus in it, and clear the search when one is applied.
 * @param {SearchFieldState} field - the search field
 * @returns {void}
 */
function clearSearch(field) {
  field.reportTyping.cancel();
  field.input.value = "";
  field.input.focus({ preventScroll: true });
  closeSuggestions(field);
  field.clearButton.hidden = true;
  const { searchText, searchChoice } = field.shown.filterState;
  if (searchText || searchChoice) reportSearchText(field, "");
}

/**
 * Create the search box, its ✕ button and its suggestion list.
 * @param {string} inputId - the box's id (its label points at it)
 * @returns {{input: HTMLInputElement, clearButton: HTMLButtonElement,
 *   list: HTMLUListElement}} - the three elements, not yet wired
 */
const createSearchElements = (inputId) => ({
  input: createElementTree("input", {
    type: "search",
    id: inputId,
    name: "q",
    autocomplete: "off",
    placeholder: SEARCH_PLACEHOLDER,
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-controls": SEARCH_SUGGESTIONS_ID,
    "aria-expanded": "false",
  }),
  clearButton: createElementTree(
    "button",
    {
      type: "button",
      class: "search-field__clear",
      "aria-label": "Clear search",
      hidden: true,
    },
    "✕",
  ),
  list: createElementTree("ul", {
    id: SEARCH_SUGGESTIONS_ID,
    class: "search-field__suggestions",
    role: "listbox",
    "aria-label": "Search suggestions",
    hidden: true,
  }),
});

/**
 * Connect the elements' events to the field.
 * @param {SearchFieldState} field - the search field
 * @returns {void}
 */
function wireSearchField(field) {
  const { input, clearButton } = field;
  input.addEventListener("focus", () => {
    field.open = !field.shown.filterState.searchChoice;
    showSuggestions(field);
  });
  input.addEventListener("blur", () => closeSuggestions(field));
  input.addEventListener("input", () => handleInput(field));
  input.addEventListener("keydown", (keyEvent) =>
    field.suggestionList?.handleKey(field, keyEvent),
  );
  clearButton.addEventListener("click", () => clearSearch(field));
}

/**
 * Draw what the filter bar shows: the applied search text (unless the user is typing
 * in the field) and suggestions from the listed events and groups.
 * @param {SearchFieldState} field - the search field
 * @param {{filterState: object, events?: object[], groups?: object[]}} shown - the
 *   filters, the listed events and the /api/groups entries
 * @returns {void}
 */
function renderSearchField(field, { filterState, events = [], groups = [] }) {
  field.shown = { filterState, events, groups };
  const typing = field.element.contains(document.activeElement);
  if (!typing && field.input.value !== filterState.searchText)
    field.input.value = filterState.searchText;
  field.clearButton.hidden = !field.input.value;
  showSuggestions(field);
}

/**
 * Load the suggestion list's code, then show the suggestions for what is in the box.
 * @param {SearchFieldState} field - the search field
 * @returns {Promise<void>} - resolves once loaded and drawn
 */
async function loadSuggestionList(field) {
  field.suggestionList = await import("./searchSuggestionList.js");
  field.suggestionList.renderSuggestions(field);
}

/**
 * Create the search field.
 * @param {{inputId: string, onChange: (patch: object) => void, debounceMs: number,
 *   suggestionList?: typeof import('./searchSuggestionList.js')}} options - the
 *   box's id, what receives each change, how long typing waits, and (tests) the
 *   suggestion list's code, instead of loading it on first use
 * @returns {{element: HTMLElement, input: HTMLInputElement,
 *   render(shown: {filterState: object, events?: object[], groups?: object[]}): void}}
 *   - the field's element (box, ✕ and list), the box, and render
 */
export function createSearchField({
  inputId,
  onChange,
  debounceMs,
  suggestionList = null,
}) {
  const elements = createSearchElements(inputId);
  /** @type {SearchFieldState} */
  const field = {
    ...elements,
    element: createElementTree(
      "div",
      { class: "search-field" },
      elements.input,
      elements.clearButton,
      elements.list,
    ),
    onChange,
    shown: { filterState: { searchText: "" }, events: [], groups: [] },
    suggestions: [],
    active: NO_ACTIVE_SUGGESTION,
    open: false,
    suggestionList,
  };
  field.loadSuggestionList = createLazyLoader(() => loadSuggestionList(field));
  field.reportTyping = debounce(
    (searchText) => reportSearchText(field, searchText),
    debounceMs,
  );
  wireSearchField(field);
  return {
    element: field.element,
    input: field.input,
    render: (shown) => renderSearchField(field, shown),
  };
}
