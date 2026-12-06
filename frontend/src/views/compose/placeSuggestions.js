/**
 * Place suggestions for the compose form's "Location name" box. Once the host has typed
 * more than three characters, matching places in the deployment's area (the campus)
 * are offered in a list under the box (views/compose/placeSuggestionList.js), drawn in
 * the site's own style. Picking one fills in its map position, and its street address
 * when the Address box is empty, so the host need not look up coordinates. Searches
 * wait for a pause in typing, so each keystroke does not send a request.
 *
 * The places come from the backend's GET /api/places (backend/api/places.py), which
 * searches OpenStreetMap data with Photon. When the search is off or fails, the box
 * works as a plain text box: suggestions are a help, never needed to save.
 * @module views/compose/placeSuggestions
 */
import { isLatitude, isLongitude } from "../../coordinates.js";
import { debounce, runInBackground } from "../../util.js";
import { fillFormPosition } from "./formPosition.js";
import {
  PLACE_SUGGESTIONS_LIST_ID,
  createPlaceListState,
  handlePlaceListKey,
  setPlaceListOpen,
  showPlaceOptions,
} from "./placeSuggestionList.js";

/**
 * The backend's place search (backend/api/places.py). It is asked through the API
 * client's generic getJson rather than a method of its own in api.js, so that this
 * code loads with the compose form instead of in the app's first download.
 */
export const PLACE_SEARCH_PATH = "/api/places";

/** Fewest typed characters (besides outer spaces) before places are searched and the
 * list opens: more than three, so a search has enough to match on. The backend accepts
 * shorter queries (its MIN_PLACE_QUERY_LENGTH); this asks for more. */
export const MIN_PLACE_QUERY_LENGTH = 4;

/** How long typing must pause before a search is sent, so one word is one search. */
export const PLACE_SEARCH_DELAY_MS = 250;

/** Description of the background search, for runInBackground's error log. */
const PLACE_SEARCH_TASK_NAME = "Suggesting places";

/**
 * One suggested place, as GET /api/places answers.
 * @typedef {object} PlaceSuggestion
 * @property {string} name - e.g. "Price Center"
 * @property {string|null} address - e.g. "9500 Gilman Drive", or null
 * @property {number} lat - latitude in degrees
 * @property {number} lng - longitude in degrees
 */

/**
 * Whether the typed text is long enough to search for places (and open the list).
 * @param {unknown} typedText - the Location name box's value
 * @returns {boolean} - true when it has MIN_PLACE_QUERY_LENGTH characters or more,
 *   not counting outer spaces
 */
export const isLongEnoughToSearch = (typedText) =>
  typeof typedText === "string" &&
  typedText.trim().length >= MIN_PLACE_QUERY_LENGTH;

/**
 * The places of an answer that can fill the form, each named once. The answer comes
 * over the network, so anything else in it is dropped.
 * @param {unknown} answer - GET /api/places's answer (untrusted)
 * @returns {PlaceSuggestion[]} - the usable places, in the answer's order
 */
export function usablePlaces(answer) {
  if (!Array.isArray(answer)) return [];
  const placesByName = new Map();
  for (const place of answer) {
    const name = typeof place?.name === "string" ? place.name.trim() : "";
    if (!name || placesByName.has(name)) continue;
    if (!isLatitude(place.lat) || !isLongitude(place.lng)) continue;
    const address =
      typeof place.address === "string" && place.address.trim()
        ? place.address.trim()
        : null;
    placesByName.set(name, { name, address, lat: place.lat, lng: place.lng });
  }
  return [...placesByName.values()];
}

/**
 * Fill the form's position from a picked place, and its address unless the host typed
 * one: an empty Address box, or one still holding an earlier pick's address, gets the
 * place's address (or is emptied when the place has none).
 * @param {HTMLFormElement} form - the compose form
 * @param {PlaceSuggestion} place - the picked place
 * @param {string|null} [addressFilledEarlier] - the address an earlier pick filled in
 * @returns {string|null} - the address this pick filled in, or null when the host's own
 *   address was kept
 */
export function fillPlace(form, place, addressFilledEarlier = null) {
  const { elements } = form;
  elements.locationName.value = place.name;
  fillFormPosition(form, place);
  const currentAddress = elements.address.value.trim();
  if (currentAddress && currentAddress !== addressFilledEarlier) return null;
  elements.address.value = place.address ?? "";
  return elements.address.value;
}

/**
 * Create the request for places matching what was typed (GET /api/places?q=).
 * @param {{getJson?: (path: string, params?: object) => Promise<{data: unknown}>}}
 *   [api] - the AppView client (api.js)
 * @returns {((query: string) => Promise<unknown>)|undefined} - sends one search and
 *   resolves to its answer (untrusted; checked by usablePlaces), or undefined when
 *   there is no client to ask, so nothing is suggested
 */
export function createPlaceSearchRequest(api) {
  if (typeof api?.getJson !== "function") return undefined;
  return async (query) =>
    (await api.getJson(PLACE_SEARCH_PATH, { q: query })).data;
}

/**
 * Create the search that keeps the suggestion list in step with what is typed. Only
 * the newest search may fill the list: an older one that answers late is ignored.
 * Text too short to search empties the list without asking the backend.
 * @param {{searchPlaces: (query: string) => Promise<unknown>,
 *   onPlacesFound: (places: PlaceSuggestion[]) => void}} dependencies - the place
 *   search (GET /api/places) and who receives the places to offer
 * @returns {(typedText: string) => Promise<void>} - searches for what was typed
 */
export function createPlaceSearch({ searchPlaces, onPlacesFound }) {
  let newestSearchNumber = 0;
  return async (typedText) => {
    newestSearchNumber += 1;
    const searchNumber = newestSearchNumber;
    if (!isLongEnoughToSearch(typedText)) return onPlacesFound([]);
    let places = [];
    try {
      places = usablePlaces(await searchPlaces(typedText.trim()));
    } catch {
      // Suggestions are a help: when the search is off or fails, none are offered.
    }
    if (searchNumber === newestSearchNumber) onPlacesFound(places);
  };
}

/**
 * Open the list and search as the host types or comes back to the box, and close it
 * when they leave. Typing waits for a pause (searchLater) before searching; text too
 * short to search closes the list and drops what it offered at once.
 * @param {import("./placeSuggestionList.js").PlaceListState} listState - the list
 * @param {{searchNow: (typedText: string) => Promise<void>,
 *   searchLater: {cancel(): void} & ((typedText: string) => void)}} searches - the
 *   search, sent now or after the typing pause
 * @returns {void}
 */
function wireLocationNameBox(listState, { searchNow, searchLater }) {
  const { input } = listState;
  let searchedText = null;
  const searchForBox = () => {
    const typedEnough = isLongEnoughToSearch(input.value);
    setPlaceListOpen(listState, typedEnough);
    if (!typedEnough) {
      searchedText = null;
      searchLater.cancel();
      runInBackground(searchNow(input.value), PLACE_SEARCH_TASK_NAME);
    } else if (input.value.trim() !== searchedText) {
      searchedText = input.value.trim();
      searchLater(input.value);
    }
  };
  input.addEventListener("input", searchForBox);
  input.addEventListener("focus", searchForBox);
  input.addEventListener("blur", () => setPlaceListOpen(listState, false));
  input.addEventListener("keydown", (keyEvent) =>
    handlePlaceListKey(listState, keyEvent),
  );
}

/**
 * Offer places while the host types a location name in the box, and fill the
 * position when they pick one.
 * @param {{form: HTMLFormElement,
 *   searchPlaces?: (query: string) => Promise<unknown>,
 *   onPlacePicked?: (place: PlaceSuggestion) => void,
 *   delayMs?: number}} dependencies - the compose form, the place search (without it
 *   nothing is suggested), who learns of a picked place (the live validation, to
 *   re-check the filled fields) and the typing pause before a search
 * @returns {{cancel: () => void}} - cancel() drops a search still waiting to be sent
 */
export function wirePlaceSuggestions({
  form,
  searchPlaces,
  onPlacePicked = () => {},
  delayMs = PLACE_SEARCH_DELAY_MS,
}) {
  const list = form.querySelector(`#${PLACE_SUGGESTIONS_LIST_ID}`);
  const input = form.elements.locationName;
  if (typeof searchPlaces !== "function" || !list || !input)
    return { cancel: () => {} };
  let addressFilledEarlier = null;
  const listState = createPlaceListState({
    input,
    list,
    onPick: (place) => {
      searchLater.cancel();
      addressFilledEarlier = fillPlace(form, place, addressFilledEarlier);
      onPlacePicked(place);
    },
  });
  const searchNow = createPlaceSearch({
    searchPlaces,
    onPlacesFound: (places) => showPlaceOptions(listState, places),
  });
  const searchLater = debounce(
    (typedText) =>
      runInBackground(searchNow(typedText), PLACE_SEARCH_TASK_NAME),
    delayMs,
  );
  wireLocationNameBox(listState, { searchNow, searchLater });
  return { cancel: searchLater.cancel };
}
