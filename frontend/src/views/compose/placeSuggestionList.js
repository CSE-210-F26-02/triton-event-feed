/**
 * The compose form's place suggestion list: a listbox under the Location name box,
 * which is an ARIA combobox. It is drawn like the search box's suggestions (the site's
 * own look, on the page background, as wide as the box) rather than with the browser's
 * <datalist> dropdown, whose look a page cannot style. The arrow keys move through the
 * places, Enter or a click picks one, and Escape closes the list.
 * views/compose/placeSuggestions.js decides when it opens, searches, and fills the form.
 * @module views/compose/placeSuggestionList
 */
import { createElementTree } from "../../dom.js";
import {
  NO_ACTIVE_OPTION,
  isHighlightKey,
  nextActiveOption,
  showActiveOption,
} from "../listboxHighlight.js";

/** @typedef {import("./placeSuggestions.js").PlaceSuggestion} PlaceSuggestion */

/** Id of the suggestion list; the Location name box names it in aria-controls. */
export const PLACE_SUGGESTIONS_LIST_ID = "compose-place-suggestions";

/** Id prefix of each suggested place (the combobox's aria-activedescendant). */
const PLACE_OPTION_ID_PREFIX = "compose-place-suggestion-";

/** What screen readers call the list. */
const PLACE_SUGGESTIONS_LABEL = "Suggested places";

/** Class of the list and of each place in it (styles.css draws them like the search
 * box's suggestions). */
export const PLACE_SUGGESTIONS_CLASS = "place-field__suggestions";
const PLACE_OPTION_CLASS = "place-field__option";

/** Class of the box that holds the Location name input and the list under it. */
export const PLACE_FIELD_CLASS = "place-field";

/**
 * The attributes that make the Location name input a combobox for the list. The
 * browser's own suggestions are turned off by the compose form's autocomplete="off".
 */
export const PLACE_COMBOBOX_ATTRIBUTES = Object.freeze({
  role: "combobox",
  "aria-autocomplete": "list",
  "aria-controls": PLACE_SUGGESTIONS_LIST_ID,
  "aria-expanded": "false",
});

/**
 * The state of the list, shared by its functions.
 * @typedef {object} PlaceListState
 * @property {HTMLInputElement} input - the Location name box
 * @property {HTMLUListElement} list - the suggestion list
 * @property {(place: PlaceSuggestion) => void} onPick - fills the form with a pick
 * @property {PlaceSuggestion[]} places - the places in the list
 * @property {number} activeIndex - the highlighted place's index, or NO_ACTIVE_OPTION
 * @property {boolean} open - whether the list may show (the host is typing in the box)
 */

/**
 * The suggestion list, empty and hidden until the host types.
 * @returns {HTMLUListElement} - the list
 */
export const buildPlaceSuggestionList = () =>
  /** @type {HTMLUListElement} */ (
    createElementTree("ul", {
      id: PLACE_SUGGESTIONS_LIST_ID,
      class: PLACE_SUGGESTIONS_CLASS,
      role: "listbox",
      "aria-label": PLACE_SUGGESTIONS_LABEL,
      hidden: true,
    })
  );

/**
 * Wrap the Location name input with its suggestion list, so the list sits right
 * under the box and is as wide as it.
 * @param {HTMLInputElement} input - the Location name box
 * @returns {HTMLDivElement} - the box and the list together
 */
export const buildPlaceField = (input) =>
  /** @type {HTMLDivElement} */ (
    createElementTree(
      "div",
      { class: PLACE_FIELD_CLASS },
      input,
      buildPlaceSuggestionList(),
    )
  );

/**
 * Create the list's state, closed and empty.
 * @param {{input: HTMLInputElement, list: HTMLUListElement,
 *   onPick: (place: PlaceSuggestion) => void}} parts - the box, the list, and what
 *   fills the form with a picked place
 * @returns {PlaceListState} - the state
 */
export const createPlaceListState = ({ input, list, onPick }) => ({
  input,
  list,
  onPick,
  places: [],
  activeIndex: NO_ACTIVE_OPTION,
  open: false,
});

/**
 * Show or hide the list: it shows while it may be open and has places in it. Hiding
 * it drops the highlight.
 * @param {PlaceListState} state - the list's state
 * @returns {void}
 */
function updatePlaceListVisibility(state) {
  state.list.hidden = !state.open || state.places.length === 0;
  state.input.setAttribute("aria-expanded", String(!state.list.hidden));
  if (state.list.hidden) state.activeIndex = NO_ACTIVE_OPTION;
  showActiveOption(state.input, state.list, state.activeIndex);
}

/**
 * Let the list show (when it has places) or close it.
 * @param {PlaceListState} state - the list's state
 * @param {boolean} open - true to let it show, false to close it
 * @returns {void}
 */
export function setPlaceListOpen(state, open) {
  state.open = open;
  updatePlaceListVisibility(state);
}

/**
 * Pick a place: close the list and fill the form with it.
 * @param {PlaceListState} state - the list's state
 * @param {PlaceSuggestion} place - the picked place
 * @returns {void}
 */
function pickPlace(state, place) {
  setPlaceListOpen(state, false);
  state.onPick(place);
}

/**
 * One place in the list: its name in bold, then its street address in grey.
 * @param {PlaceListState} state - the list's state
 * @param {PlaceSuggestion} place - the place
 * @param {number} index - its position in the list
 * @returns {HTMLLIElement} - the option
 */
const renderPlaceOption = (state, place, index) =>
  /** @type {HTMLLIElement} */ (
    createElementTree(
      "li",
      {
        id: `${PLACE_OPTION_ID_PREFIX}${index}`,
        class: PLACE_OPTION_CLASS,
        role: "option",
        // Keep focus in the box, so a click does not close the list before it lands.
        onmousedown: (mouseEvent) => mouseEvent.preventDefault(),
        onclick: () => pickPlace(state, place),
      },
      createElementTree("strong", null, place.name),
      place.address && createElementTree("span", null, place.address),
    )
  );

/**
 * Whether two lists of places are the same (then the list is not redrawn, so the
 * highlighted place stays).
 * @param {PlaceSuggestion[]} current - the places shown
 * @param {PlaceSuggestion[]} next - the new places
 * @returns {boolean} - true when they are equal
 */
const samePlaces = (current, next) =>
  JSON.stringify(current) === JSON.stringify(next);

/**
 * Put these places in the list, replacing what it held; it shows them if it is open.
 * @param {PlaceListState} state - the list's state
 * @param {PlaceSuggestion[]} places - the places to offer
 * @returns {void}
 */
export function showPlaceOptions(state, places) {
  if (!samePlaces(state.places, places)) {
    state.places = places;
    state.activeIndex = NO_ACTIVE_OPTION;
    state.list.replaceChildren(
      ...places.map((place, index) => renderPlaceOption(state, place, index)),
    );
  }
  updatePlaceListVisibility(state);
}

/**
 * Move the highlight up or down the list (wrapping around), opening it first.
 * @param {PlaceListState} state - the list's state
 * @param {KeyboardEvent} keyEvent - the ArrowUp or ArrowDown press
 * @returns {void}
 */
function movePlaceHighlight(state, keyEvent) {
  setPlaceListOpen(state, true);
  if (state.list.hidden) return;
  keyEvent.preventDefault();
  state.activeIndex = nextActiveOption(
    state.activeIndex,
    state.places.length,
    keyEvent.key,
  );
  showActiveOption(state.input, state.list, state.activeIndex);
}

/**
 * Keyboard use of the combobox: Escape closes the list (and only the list, not the
 * compose dialog), Enter picks the highlighted place, and the arrow keys move the
 * highlight. Other keys type as usual.
 * @param {PlaceListState} state - the list's state
 * @param {KeyboardEvent} keyEvent - the key press
 * @returns {void}
 */
export function handlePlaceListKey(state, keyEvent) {
  if (keyEvent.key === "Escape" && !state.list.hidden) {
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    setPlaceListOpen(state, false);
  } else if (keyEvent.key === "Enter" && state.activeIndex >= 0) {
    keyEvent.preventDefault();
    pickPlace(state, state.places[state.activeIndex]);
  } else if (isHighlightKey(keyEvent.key)) movePlaceHighlight(state, keyEvent);
}
