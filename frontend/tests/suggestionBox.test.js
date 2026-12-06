import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MIN_SUGGESTION_QUERY_LENGTH,
  SUGGESTION_SEARCH_DELAY_MS,
  SuggestionBox,
  createSuggestionRequest,
  isLongEnoughToSearch,
} from "../src/views/compose/suggestionBox.js";
import { buildSuggestionField } from "../src/views/compose/suggestionList.js";
import { pressKeyIn, shownTitles, typeInto } from "./suggestionHelpers.js";

/** A SuggestionBox for words: the answer is a list of words, each its own title. */
class WordSuggestionBox extends SuggestionBox {
  /** @type {(query: string) => Promise<unknown>} the fake backend search */
  #searchWords;
  /** @type {string[]} the words picked, in order */
  pickedWords = [];

  /**
   * Make a box suggest words.
   * @param {{input: HTMLInputElement, listElement: HTMLUListElement,
   *   searchWords: (query: string) => Promise<unknown>}} parts - the box, its list,
   *   and the fake search
   */
  constructor({ input, listElement, searchWords }) {
    super({ input, listElement });
    this.#searchWords = searchWords;
  }

  /**
   * Ask the fake search.
   * @param {string} query - what was typed
   * @returns {Promise<unknown>} - its answer
   */
  requestSuggestions(query) {
    return this.#searchWords(query);
  }

  /**
   * The words of the answer.
   * @param {unknown} answer - the answer
   * @returns {string[]} - its words
   */
  readAnswer(answer) {
    return Array.isArray(answer) ? answer : [];
  }

  /**
   * A word is shown as itself.
   * @param {string} word - the word
   * @returns {{title: string}} - how it is shown
   */
  describeSuggestion(word) {
    return { title: word };
  }

  /**
   * Remember the picked word.
   * @param {string} word - the word
   * @returns {void}
   */
  fillForm(word) {
    this.pickedWords.push(word);
  }
}

/**
 * A focused box with its list, wired to a word search.
 * @param {(query: string) => Promise<unknown>} searchWords - the fake search
 * @returns {{box: WordSuggestionBox, input: HTMLInputElement,
 *   listElement: HTMLUListElement}} - the parts
 */
function wordBox(searchWords) {
  const input = document.createElement("input");
  const field = buildSuggestionField(input, {
    listId: "word-suggestions",
    label: "Words",
  });
  document.body.append(field);
  const listElement = field.querySelector("ul");
  const box = new WordSuggestionBox({ input, listElement, searchWords });
  input.focus();
  return { box, input, listElement };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("isLongEnoughToSearch", () => {
  it("needs more than three characters besides outer spaces", () => {
    expect(MIN_SUGGESTION_QUERY_LENGTH).toBe(4);
    expect(isLongEnoughToSearch("geis")).toBe(true);
    expect(isLongEnoughToSearch("  gei  ")).toBe(false);
    for (const typedText of ["", "   ", undefined, null, 1234])
      expect(isLongEnoughToSearch(typedText)).toBe(false);
  });
});

describe("createSuggestionRequest", () => {
  it("asks the AppView client for GET path?q= and answers with its data", async () => {
    const api = { getJson: vi.fn(async () => ({ data: ["answer"] })) };
    const request = createSuggestionRequest(api, "/api/words");
    expect(await request("geisel")).toEqual(["answer"]);
    expect(api.getJson).toHaveBeenCalledWith("/api/words", { q: "geisel" });
  });

  it("is missing without a client that can GET, so nothing is suggested", () => {
    for (const api of [undefined, null, {}, { getJson: "not a function" }])
      expect(createSuggestionRequest(api, "/api/words")).toBeUndefined();
  });
});

describe("SuggestionBox is abstract", () => {
  it("cannot be created itself, nor without its box and list", () => {
    const input = document.createElement("input");
    const listElement = document.createElement("ul");
    expect(() => new SuggestionBox({ input, listElement })).toThrow(TypeError);
    expect(() => new WordSuggestionBox({ input: null, listElement })).toThrow(
      TypeError,
    );
  });

  it("names each interface method a subclass left out", () => {
    /** A subclass that implements nothing. */
    class EmptySuggestionBox extends SuggestionBox {}
    const box = new EmptySuggestionBox({
      input: document.createElement("input"),
      listElement: document.createElement("ul"),
    });
    for (const methodName of [
      "requestSuggestions",
      "readAnswer",
      "describeSuggestion",
      "fillForm",
    ])
      expect(() => box[methodName]("x")).toThrow(methodName);
  });
});

describe("SuggestionBox searching", () => {
  it("searches once typing pauses past three characters", async () => {
    const searchWords = vi.fn(async () => ["geisel", "gilman"]);
    const { input, listElement } = wordBox(searchWords);
    for (const typedText of ["g", "ge", "gei"]) {
      typeInto(input, typedText);
      await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    }
    expect(searchWords).not.toHaveBeenCalled();
    typeInto(input, "geis");
    typeInto(input, " geise ");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    expect(searchWords).toHaveBeenCalledTimes(1);
    expect(searchWords).toHaveBeenCalledWith("geise");
    expect(shownTitles(listElement)).toEqual(["geisel", "gilman"]);
  });

  it("ignores an older search that answers after a newer one", async () => {
    const answerForQuery = {};
    const { box, listElement } = wordBox(
      (query) =>
        new Promise((resolve) => {
          answerForQuery[query] = resolve;
        }),
    );
    box.search("geis");
    const newerSearch = box.search("sun god");
    answerForQuery["sun god"](["sun god"]);
    await newerSearch;
    answerForQuery.geis(["geisel"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(box.suggestions).toEqual(["sun god"]);
    expect(listElement.children).toHaveLength(1);
  });

  it("offers nothing when the search fails", async () => {
    const { box } = wordBox(async () => {
      throw new Error("search is unavailable");
    });
    await box.search("geisel");
    expect(box.suggestions).toEqual([]);
  });

  it("empties the list at once when the text gets too short", async () => {
    const searchWords = vi.fn(async () => ["geisel"]);
    const { box, input, listElement } = wordBox(searchWords);
    typeInto(input, "geis");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    typeInto(input, "gei");
    expect(shownTitles(listElement)).toEqual([]);
    expect(box.suggestions).toEqual([]);
    typeInto(input, "geis");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    expect(searchWords).toHaveBeenCalledTimes(2);
  });

  it("drops a search still waiting when cancelled", async () => {
    const searchWords = vi.fn(async () => ["geisel"]);
    const { box, input } = wordBox(searchWords);
    typeInto(input, "geisel");
    box.cancel();
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    expect(searchWords).not.toHaveBeenCalled();
  });
});

describe("SuggestionBox focus and picking", () => {
  it("closes when the host leaves the box and reopens without searching again", async () => {
    const searchWords = vi.fn(async () => ["geisel"]);
    const { input, listElement } = wordBox(searchWords);
    typeInto(input, "geisel");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    input.blur();
    expect(shownTitles(listElement)).toEqual([]);
    input.focus();
    expect(shownTitles(listElement)).toEqual(["geisel"]);
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    expect(searchWords).toHaveBeenCalledTimes(1);
  });

  it("searches for text already in the box when it is focused", async () => {
    const searchWords = vi.fn(async () => ["geisel"]);
    const input = document.createElement("input");
    input.value = "Geisel Library";
    const field = buildSuggestionField(input, { listId: "w", label: "Words" });
    document.body.append(field);
    new WordSuggestionBox({
      input,
      listElement: field.querySelector("ul"),
      searchWords,
    });
    input.focus();
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    expect(searchWords).toHaveBeenCalledWith("Geisel Library");
  });

  it("fills the form with a picked suggestion, and drops a waiting search", async () => {
    const searchWords = vi.fn(async () => ["geisel", "gilman"]);
    const { box, input } = wordBox(searchWords);
    typeInto(input, "geis");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    typeInto(input, "geise");
    pressKeyIn(input, "ArrowDown");
    pressKeyIn(input, "ArrowDown");
    expect(pressKeyIn(input, "Enter").defaultPrevented).toBe(true);
    expect(box.pickedWords).toEqual(["gilman"]);
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    expect(searchWords).toHaveBeenCalledTimes(1);
  });

  it("closes the list on Escape without closing the compose dialog", async () => {
    const { input, listElement } = wordBox(async () => ["geisel"]);
    const dialogKeyListener = vi.fn();
    document.body.addEventListener("keydown", dialogKeyListener);
    typeInto(input, "geisel");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    expect(pressKeyIn(input, "Escape").defaultPrevented).toBe(true);
    expect(shownTitles(listElement)).toEqual([]);
    expect(dialogKeyListener).not.toHaveBeenCalled();
    pressKeyIn(input, "Escape");
    expect(dialogKeyListener).toHaveBeenCalledTimes(1);
    document.body.removeEventListener("keydown", dialogKeyListener);
  });
});
