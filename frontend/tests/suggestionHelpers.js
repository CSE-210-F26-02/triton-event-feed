/**
 * Shared helpers for the tests of the compose form's suggestion boxes
 * (suggestionBox, placeSuggestions, addressSuggestions): typing into a box, pressing
 * keys in it, and reading what its list shows.
 * @module tests/suggestionHelpers
 */

/**
 * Type into a text box as a browser would, firing its input event.
 * @param {HTMLInputElement} input - the box
 * @param {string} typedText - what ends up in the box
 * @returns {void}
 */
export function typeInto(input, typedText) {
  input.value = typedText;
  input.dispatchEvent(new Event("input"));
}

/**
 * Press a key in a text box.
 * @param {HTMLInputElement} input - the box
 * @param {string} key - the key's name, e.g. "ArrowDown"
 * @returns {KeyboardEvent} - the dispatched event (to check defaultPrevented)
 */
export function pressKeyIn(input, key) {
  const keyEvent = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  input.dispatchEvent(keyEvent);
  return keyEvent;
}

/**
 * The titles a suggestion list shows, or none while it is hidden.
 * @param {HTMLUListElement|null} list - the list
 * @returns {string[]} - the shown titles, in order
 */
export function shownTitles(list) {
  if (!list || list.hidden) return [];
  return [...list.querySelectorAll("strong")].map((title) => title.textContent);
}
