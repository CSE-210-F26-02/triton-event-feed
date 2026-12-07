/**
 * SuggestionBox: the base class of the compose form's text boxes that suggest as the
 * host types. It owns what every such box does alike: once more than three characters
 * are typed in the box, a search is sent after a pause in typing (so each keystroke
 * does not send a request); only the newest search's answer is shown; leaving the box
 * closes the list and coming back opens it again. The list itself is drawn by a
 * SuggestionList (views/compose/suggestionList.js).
 *
 * What is searched, and what picking a suggestion fills in, differs per box, so each
 * subclass implements the four methods of the interface below:
 *   - PlaceSuggestionBox (views/compose/placeSuggestions.js): campus places and
 *     classrooms for the Location name.
 *   - AddressSuggestionBox (views/compose/addressSuggestions.js): street addresses
 *     anywhere for the Address.
 *
 * When the search is off or fails, the box works as a plain text box: suggestions are
 * a help, never needed to save.
 * @module views/compose/suggestionBox
 */
import { debounce, runInBackground } from "../../util.js";
import { SuggestionList } from "./suggestionList.js";

/** Fewest typed characters (besides outer spaces) before a search is sent and the
 * list opens: more than three, so a search has enough to match on. The backend
 * accepts shorter queries; this asks for more. */
export const MIN_SUGGESTION_QUERY_LENGTH = 4;

/** How long typing must pause before a search is sent, so one word is one search. */
export const SUGGESTION_SEARCH_DELAY_MS = 250;

/** Description of a background search, for runInBackground's error log. */
const SUGGESTION_SEARCH_TASK_NAME = "Suggesting while typing";

/**
 * Whether the typed text is long enough to search (and open the list).
 * @param {unknown} typedText - the box's value
 * @returns {boolean} - true when it has MIN_SUGGESTION_QUERY_LENGTH characters or
 *   more, not counting outer spaces
 */
export const isLongEnoughToSearch = (typedText) =>
  typeof typedText === "string" &&
  typedText.trim().length >= MIN_SUGGESTION_QUERY_LENGTH;

/**
 * Create the request for one of the backend's suggestion searches (GET path?q=).
 * It is asked through the API client's generic getJson rather than a method of its
 * own in api.js, so that this code loads with the compose form instead of in the
 * app's first download.
 * @param {{getJson?: (path: string, params?: object) => Promise<{data: unknown}>}}
 *   [api] - the AppView client (api.js)
 * @param {string} path - the search's path, e.g. "/api/places"
 * @returns {((query: string) => Promise<unknown>)|undefined} - sends one search and
 *   resolves to its answer (untrusted), or undefined when there is no client to ask,
 *   so nothing is suggested
 */
export function createSuggestionRequest(api, path) {
  if (typeof api?.getJson !== "function") return undefined;
  return async (query) => (await api.getJson(path, { q: query })).data;
}

/**
 * The message of a subclass that left out a method of the interface.
 * @param {string} methodName - the method, e.g. "requestSuggestions"
 * @returns {string} - the message
 */
const notImplementedMessage = (methodName) =>
  `SuggestionBox subclasses must implement ${methodName}()`;

/**
 * A text box that suggests as the host types (abstract: use a subclass). It is the
 * owner its SuggestionList asks how to show and pick a suggestion.
 * @implements {import("./suggestionList.js").SuggestionListOwner}
 */
export class SuggestionBox {
  /** @type {HTMLInputElement} the text box */
  #input;
  /** @type {SuggestionList} the list under it */
  #list;
  /** @type {{cancel(): void} & ((typedText: string) => void)} searches after the
   * typing pause */
  #searchLater;
  /** @type {number} bumped by every search, so a late answer is ignored */
  #newestSearchNumber = 0;
  /** @type {string|null} the text last searched for, so focus does not repeat it */
  #searchedText = null;

  /**
   * Make a text box suggest as the host types.
   * @param {{input: HTMLInputElement, listElement: HTMLUListElement,
   *   delayMs?: number}} parts - the box, the list under it, and the typing pause
   *   before a search
   * @throws {TypeError} when SuggestionBox itself is created (it is abstract), or the
   *   box or list is missing
   */
  constructor({ input, listElement, delayMs = SUGGESTION_SEARCH_DELAY_MS }) {
    if (new.target === SuggestionBox)
      throw new TypeError("SuggestionBox is abstract: create a subclass");
    if (!input || !listElement)
      throw new TypeError("A SuggestionBox needs its text box and its list");
    this.#input = input;
    this.#list = new SuggestionList({ input, list: listElement, owner: this });
    this.#searchLater = debounce(
      (typedText) =>
        runInBackground(this.search(typedText), SUGGESTION_SEARCH_TASK_NAME),
      delayMs,
    );
    this.#wireBoxEvents();
  }

  /**
   * Interface: ask the backend for suggestions.
   * @abstract
   * @param {string} _query - what was typed, trimmed
   * @returns {Promise<unknown>} - the answer (untrusted)
   */
  requestSuggestions(_query) {
    throw new Error(notImplementedMessage(this.requestSuggestions.name));
  }

  /**
   * Interface: the suggestions of an answer that can fill the form; anything else in
   * it is dropped, since it came over the network.
   * @abstract
   * @param {unknown} _answer - the backend's answer (untrusted)
   * @returns {object[]} - the usable suggestions, in the answer's order
   */
  readAnswer(_answer) {
    throw new Error(notImplementedMessage(this.readAnswer.name));
  }

  /**
   * Interface: how a suggestion is shown in the list.
   * @abstract
   * @param {object} _suggestion - one of readAnswer's suggestions
   * @returns {import("./suggestionList.js").SuggestionDescription} - its title and
   *   detail
   */
  describeSuggestion(_suggestion) {
    throw new Error(notImplementedMessage(this.describeSuggestion.name));
  }

  /**
   * Interface: fill the form with a picked suggestion.
   * @abstract
   * @param {object} _suggestion - the picked suggestion
   * @returns {void}
   */
  fillForm(_suggestion) {
    throw new Error(notImplementedMessage(this.fillForm.name));
  }

  /**
   * The suggestions the list holds.
   * @returns {object[]} - a copy, in order
   */
  get suggestions() {
    return this.#list.suggestions;
  }

  /**
   * A suggestion was picked (from the list): drop a search still waiting, and fill
   * the form.
   * @param {object} suggestion - the picked suggestion
   * @returns {void}
   */
  pickSuggestion(suggestion) {
    this.#searchLater.cancel();
    this.fillForm(suggestion);
  }

  /**
   * Drop a search still waiting for the typing pause (the form is closing).
   * @returns {void}
   */
  cancel() {
    this.#searchLater.cancel();
  }

  /**
   * Search for what was typed and show the answer, unless a newer search started
   * meanwhile. Text too short to search empties the list without asking the backend.
   * @param {string} typedText - the box's value
   * @returns {Promise<void>} - resolves once the answer is shown (or ignored)
   */
  async search(typedText) {
    this.#newestSearchNumber += 1;
    const searchNumber = this.#newestSearchNumber;
    if (!isLongEnoughToSearch(typedText)) return this.#list.show([]);
    let suggestions = [];
    try {
      suggestions = this.readAnswer(
        await this.requestSuggestions(typedText.trim()),
      );
    } catch {
      // Suggestions are a help: when the search is off or fails, none are offered.
    }
    if (searchNumber === this.#newestSearchNumber) this.#list.show(suggestions);
  }

  /**
   * The host typed or came back to the box: open the list when enough is typed, and
   * search for it after the typing pause (unless it was just searched for). Text too
   * short to search closes the list and drops what it offered at once.
   * @returns {void}
   */
  #searchForBox() {
    const typedText = this.#input.value;
    const typedEnough = isLongEnoughToSearch(typedText);
    this.#list.setOpen(typedEnough);
    if (!typedEnough) {
      this.#searchedText = null;
      this.#searchLater.cancel();
      runInBackground(this.search(typedText), SUGGESTION_SEARCH_TASK_NAME);
    } else if (typedText.trim() !== this.#searchedText) {
      this.#searchedText = typedText.trim();
      this.#searchLater(typedText);
    }
  }

  /**
   * Listen to the box: typing and focus search, leaving closes the list, and keys
   * move through it.
   * @returns {void}
   */
  #wireBoxEvents() {
    const input = this.#input;
    input.addEventListener("input", () => this.#searchForBox());
    input.addEventListener("focus", () => this.#searchForBox());
    input.addEventListener("blur", () => this.#list.setOpen(false));
    input.addEventListener("keydown", (keyEvent) =>
      this.#list.handleKey(keyEvent),
    );
  }
}
