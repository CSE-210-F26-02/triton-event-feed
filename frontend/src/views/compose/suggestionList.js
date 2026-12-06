/**
 * The drawing of a suggestion list under one of the compose form's text boxes: a
 * listbox under the box, which is an ARIA combobox. It is drawn like the search box's
 * suggestions (the site's own look, on the page background, as wide as the box) rather
 * than with the browser's <datalist> dropdown, whose look a page cannot style. The
 * arrow keys move through the suggestions, Enter or a click picks one, and Escape
 * closes the list.
 *
 * This module only draws the list and handles its keys. When it opens and what it
 * holds is decided by the box that owns it (views/compose/suggestionBox.js and its
 * subclasses).
 * @module views/compose/suggestionList
 */
import { createElementTree } from "../../dom.js";
import {
  NO_ACTIVE_OPTION,
  isHighlightKey,
  nextActiveOption,
  showActiveOption,
} from "../listboxHighlight.js";

/** Class of the box that holds a text box and the list under it. */
export const SUGGESTION_FIELD_CLASS = "suggestion-field";

/** Class of the list and of each suggestion in it (styles.css draws them like the
 * search box's suggestions). */
export const SUGGESTION_LIST_CLASS = "suggestion-field__suggestions";
const SUGGESTION_OPTION_CLASS = "suggestion-field__option";

/** Between a list's id and its suggestion's number, in the suggestion's id. */
const OPTION_ID_SEPARATOR = "-option-";

/**
 * How one suggestion is shown: its main text in bold, then a detail in grey.
 * @typedef {{title: string, detail?: string|null}} SuggestionDescription
 */

/**
 * What a list needs from the box that owns it (SuggestionBox implements it).
 * @typedef {object} SuggestionListOwner
 * @property {(suggestion: object) => SuggestionDescription} describeSuggestion - how
 *   a suggestion is shown
 * @property {(suggestion: object) => void} pickSuggestion - fills the form with a
 *   picked suggestion
 */

/**
 * The attributes that make a text box a combobox for its list. The browser's own
 * suggestions are turned off by the compose form's autocomplete="off".
 * @param {string} listId - the id of the box's list
 * @returns {Record<string, string>} - the attributes, by name
 */
export const comboboxAttributes = (listId) => ({
  role: "combobox",
  "aria-autocomplete": "list",
  "aria-controls": listId,
  "aria-expanded": "false",
});

/**
 * Wrap a text box with an empty, hidden suggestion list, so the list sits right under
 * the box and is as wide as it.
 * @param {HTMLInputElement} input - the text box
 * @param {{listId: string, label: string}} list - the list's id and what screen
 *   readers call it
 * @returns {HTMLDivElement} - the box and the list together
 */
export const buildSuggestionField = (input, { listId, label }) =>
  /** @type {HTMLDivElement} */ (
    createElementTree(
      "div",
      { class: SUGGESTION_FIELD_CLASS },
      input,
      createElementTree("ul", {
        id: listId,
        class: SUGGESTION_LIST_CLASS,
        role: "listbox",
        "aria-label": label,
        hidden: true,
      }),
    )
  );

/**
 * Whether two lists of suggestions are the same (then the list is not redrawn, so the
 * highlighted suggestion stays).
 * @param {object[]} current - the suggestions shown
 * @param {object[]} next - the new suggestions
 * @returns {boolean} - true when they are equal
 */
const sameSuggestions = (current, next) =>
  JSON.stringify(current) === JSON.stringify(next);

/** The suggestion list under one text box. */
export class SuggestionList {
  /** @type {HTMLInputElement} the text box */
  #input;
  /** @type {HTMLUListElement} the list */
  #list;
  /** @type {SuggestionListOwner} the box that decides what is shown and picked */
  #owner;
  /** @type {object[]} the suggestions in the list */
  #suggestions = [];
  /** @type {number} the highlighted suggestion's index, or NO_ACTIVE_OPTION */
  #activeIndex = NO_ACTIVE_OPTION;
  /** @type {boolean} whether the list may show (the host is typing in the box) */
  #open = false;

  /**
   * Take charge of a box's list, closed and empty.
   * @param {{input: HTMLInputElement, list: HTMLUListElement,
   *   owner: SuggestionListOwner}} parts - the box, its list, and the box's owner
   */
  constructor({ input, list, owner }) {
    this.#input = input;
    this.#list = list;
    this.#owner = owner;
  }

  /**
   * The suggestions in the list.
   * @returns {object[]} - a copy, in order
   */
  get suggestions() {
    return [...this.#suggestions];
  }

  /**
   * Whether the list is showing.
   * @returns {boolean} - true when visible
   */
  get isShowing() {
    return !this.#list.hidden;
  }

  /**
   * Let the list show (when it has suggestions) or close it.
   * @param {boolean} open - true to let it show, false to close it
   * @returns {void}
   */
  setOpen(open) {
    this.#open = open;
    this.#updateVisibility();
  }

  /**
   * Put these suggestions in the list, replacing what it held; it shows them if it is
   * open.
   * @param {object[]} suggestions - the suggestions to offer
   * @returns {void}
   */
  show(suggestions) {
    if (!sameSuggestions(this.#suggestions, suggestions)) {
      this.#suggestions = suggestions;
      this.#activeIndex = NO_ACTIVE_OPTION;
      this.#list.replaceChildren(
        ...suggestions.map((suggestion, index) =>
          this.#renderOption(suggestion, index),
        ),
      );
    }
    this.#updateVisibility();
  }

  /**
   * Keyboard use of the combobox: Escape closes the list (and only the list, not the
   * compose dialog), Enter picks the highlighted suggestion, and the arrow keys move
   * the highlight. Other keys type as usual.
   * @param {KeyboardEvent} keyEvent - the key press in the box
   * @returns {void}
   */
  handleKey(keyEvent) {
    if (keyEvent.key === "Escape" && this.isShowing) {
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      this.setOpen(false);
    } else if (keyEvent.key === "Enter" && this.#activeIndex >= 0) {
      keyEvent.preventDefault();
      this.#pick(this.#suggestions[this.#activeIndex]);
    } else if (isHighlightKey(keyEvent.key)) this.#moveHighlight(keyEvent);
  }

  /**
   * Show or hide the list: it shows while it may be open and has suggestions in it.
   * Hiding it drops the highlight.
   * @returns {void}
   */
  #updateVisibility() {
    this.#list.hidden = !this.#open || this.#suggestions.length === 0;
    this.#input.setAttribute("aria-expanded", String(this.isShowing));
    if (!this.isShowing) this.#activeIndex = NO_ACTIVE_OPTION;
    showActiveOption(this.#input, this.#list, this.#activeIndex);
  }

  /**
   * Pick a suggestion: close the list and let the owner fill the form with it.
   * @param {object} suggestion - the picked suggestion
   * @returns {void}
   */
  #pick(suggestion) {
    this.setOpen(false);
    this.#owner.pickSuggestion(suggestion);
  }

  /**
   * One suggestion in the list: its title in bold, then its detail in grey.
   * @param {object} suggestion - the suggestion
   * @param {number} index - its position in the list
   * @returns {HTMLLIElement} - the option
   */
  #renderOption(suggestion, index) {
    const { title, detail } = this.#owner.describeSuggestion(suggestion);
    return /** @type {HTMLLIElement} */ (
      createElementTree(
        "li",
        {
          id: `${this.#list.id}${OPTION_ID_SEPARATOR}${index}`,
          class: SUGGESTION_OPTION_CLASS,
          role: "option",
          // Keep focus in the box, so a click does not close the list before it
          // lands.
          onmousedown: (mouseEvent) => mouseEvent.preventDefault(),
          onclick: () => this.#pick(suggestion),
        },
        createElementTree("strong", null, title),
        detail && createElementTree("span", null, detail),
      )
    );
  }

  /**
   * Move the highlight up or down the list (wrapping around), opening it first.
   * @param {KeyboardEvent} keyEvent - the ArrowUp or ArrowDown press
   * @returns {void}
   */
  #moveHighlight(keyEvent) {
    this.setOpen(true);
    if (!this.isShowing) return;
    keyEvent.preventDefault();
    this.#activeIndex = nextActiveOption(
      this.#activeIndex,
      this.#suggestions.length,
      keyEvent.key,
    );
    showActiveOption(this.#input, this.#list, this.#activeIndex);
  }
}
