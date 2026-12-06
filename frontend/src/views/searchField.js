/**
 * The filter bar's search box (#13): "Search events, clubs, or places", with a clear
 * (✕) button and a list of suggestions under it (events/searchChoice.js). The box is an
 * ARIA combobox: arrow keys move through the suggestions, Enter picks one, Escape
 * closes the list, and a tap or click picks one too.
 * Typing reports the text (debounced) as onChange({searchText}); picking a suggestion
 * reports onChange({searchText: its label, searchChoice}) at once. The suggestions
 * themselves (events/searchSuggestions.js) load the first time the user types.
 * @module views/searchField
 */
import { createElementTree } from "../dom.js";
import { createLazyLoader, debounce, runInBackground } from "../util.js";

/** The search box's placeholder, also its (visually hidden) label. */
export const SEARCH_PLACEHOLDER = "Search events, clubs, or places";

/** Id of the suggestion list (the combobox's aria-controls). */
export const SEARCH_SUGGESTIONS_ID = "search-suggestions";

/** Id prefix of each suggestion (the combobox's aria-activedescendant). */
const SUGGESTION_ID_PREFIX = "search-suggestion-";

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
 * @property {typeof import('../events/searchSuggestions.js').searchSuggestions|null}
 *   suggest - builds the suggestions, once loaded
 * @property {() => Promise<void>} loadSuggest - loads `suggest` (once)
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
function renderSuggestions(field) {
  const { filterState, events, groups } = field.shown;
  if (field.open && !field.suggest) {
    runInBackground(field.loadSuggest(), "Loading search suggestions");
    return;
  }
  const next = field.open
    ? field.suggest(field.input.value, {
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
function closeSuggestions(field) {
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
function handleKey(field, keyEvent) {
  if (keyEvent.key === "Escape" && !field.list.hidden) {
    keyEvent.preventDefault();
    closeSuggestions(field);
  } else if (keyEvent.key === "Enter" && field.active >= 0) {
    keyEvent.preventDefault();
    pickSuggestion(field, field.suggestions[field.active]);
  } else if (keyEvent.key === "ArrowDown" || keyEvent.key === "ArrowUp")
    moveHighlight(field, keyEvent);
}

/**
 * The user typed: show the ✕ button and the suggestions, and report the text.
 * @param {SearchFieldState} field - the search field
 * @returns {void}
 */
function handleInput(field) {
  field.clearButton.hidden = !field.input.value;
  field.open = true;
  renderSuggestions(field);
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
    renderSuggestions(field);
  });
  input.addEventListener("blur", () => closeSuggestions(field));
  input.addEventListener("input", () => handleInput(field));
  input.addEventListener("keydown", (keyEvent) => handleKey(field, keyEvent));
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
  renderSuggestions(field);
}

/**
 * Load the suggestion builder, then show the suggestions for what is in the box.
 * @param {SearchFieldState} field - the search field
 * @returns {Promise<void>} - resolves once loaded and drawn
 */
async function loadSuggestionBuilder(field) {
  const { searchSuggestions } = await import("../events/searchSuggestions.js");
  field.suggest = searchSuggestions;
  renderSuggestions(field);
}

/**
 * Create the search field.
 * @param {{inputId: string, onChange: (patch: object) => void, debounceMs: number,
 *   suggest?: typeof import('../events/searchSuggestions.js').searchSuggestions}}
 *   options - the box's id, what receives each change, how long typing waits, and
 *   (tests) the suggestion builder, instead of loading it on first use
 * @returns {{element: HTMLElement, input: HTMLInputElement,
 *   render(shown: {filterState: object, events?: object[], groups?: object[]}): void}}
 *   - the field's element (box, ✕ and list), the box, and render
 */
export function createSearchField({
  inputId,
  onChange,
  debounceMs,
  suggest = null,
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
    suggest,
  };
  field.loadSuggest = createLazyLoader(() => loadSuggestionBuilder(field));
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
