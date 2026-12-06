/**
 * Place suggestions for the compose form's "Location name" box. As the host types, the
 * names of matching places in the deployment's area (the campus) are offered in a
 * dropdown (the browser's own, from a <datalist>). Picking one fills in its map
 * position, and its street address when the Address box is empty, so the host need
 * not look up coordinates.
 *
 * The places come from the backend's GET /api/places (backend/api/places.py), which
 * searches OpenStreetMap data with Photon. When the search is off or fails, the box
 * works as a plain text box: suggestions are a help, never needed to save.
 * @module views/compose/placeSuggestions
 */
import { isLatitude, isLongitude } from "../../coordinates.js";
import { createElementTree } from "../../dom.js";
import { debounce, runInBackground } from "../../util.js";
import { fillFormPosition } from "./formPosition.js";

/**
 * The backend's place search (backend/api/places.py). It is asked through the API
 * client's generic getJson rather than a method of its own in api.js, so that this
 * code loads with the compose form instead of in the app's first download.
 */
export const PLACE_SEARCH_PATH = "/api/places";

/** Id of the suggestion list; the Location name input names it in its `list`. */
export const PLACE_SUGGESTIONS_LIST_ID = "compose-place-suggestions";

/** Fewest typed characters (besides spaces) before places are searched; the backend's
 * MIN_PLACE_QUERY_LENGTH. */
export const MIN_PLACE_QUERY_LENGTH = 2;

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
 * The suggestion list, empty until the host types. The Location name input points at
 * it with `list` (composeForm.js).
 * @returns {HTMLDataListElement} - the list
 */
export const buildPlaceSuggestionList = () =>
  /** @type {HTMLDataListElement} */ (
    createElementTree("datalist", { id: PLACE_SUGGESTIONS_LIST_ID })
  );

/**
 * Offer these places in the suggestion list, replacing what it offered.
 * @param {HTMLDataListElement} suggestionList - the list
 * @param {PlaceSuggestion[]} places - the places to offer
 * @returns {void}
 */
export function showPlaceSuggestions(suggestionList, places) {
  suggestionList.replaceChildren(
    ...places.map((place) =>
      createElementTree("option", { value: place.name }),
    ),
  );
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
 * The offered place with exactly this name: the one the host picked from the list.
 * @param {PlaceSuggestion[]} places - the places on offer
 * @param {string} typedName - the Location name box's value
 * @returns {PlaceSuggestion|undefined} - the place, or undefined when none is named so
 */
export const findPickedPlace = (places, typedName) =>
  places.find((place) => place.name === typedName.trim());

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
 * @param {{suggestionList: HTMLDataListElement,
 *   searchPlaces: (query: string) => Promise<unknown>,
 *   onPlacesShown: (places: PlaceSuggestion[]) => void}} dependencies - the list, the
 *   place search (GET /api/places) and who learns which places are on offer
 * @returns {(typedText: string) => Promise<void>} - searches for what was typed
 */
export function createPlaceSearch({
  suggestionList,
  searchPlaces,
  onPlacesShown,
}) {
  let newestSearchNumber = 0;
  const showPlaces = (places) => {
    showPlaceSuggestions(suggestionList, places);
    onPlacesShown(places);
  };
  return async (typedText) => {
    newestSearchNumber += 1;
    const searchNumber = newestSearchNumber;
    const query = typedText.trim();
    if (query.length < MIN_PLACE_QUERY_LENGTH) return showPlaces([]);
    let places = [];
    try {
      places = usablePlaces(await searchPlaces(query));
    } catch {
      // Suggestions are a help: when the search is off or fails, none are offered.
    }
    if (searchNumber === newestSearchNumber) showPlaces(places);
  };
}

/**
 * Offer places as the host types a location name, and fill the position when they
 * pick one.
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
  const suggestionList = form.querySelector(`#${PLACE_SUGGESTIONS_LIST_ID}`);
  const locationNameInput = form.elements.locationName;
  if (
    typeof searchPlaces !== "function" ||
    !suggestionList ||
    !locationNameInput
  )
    return { cancel: () => {} };
  let placesOnOffer = [];
  let addressFilledEarlier = null;
  const searchForTypedText = createPlaceSearch({
    suggestionList,
    searchPlaces,
    onPlacesShown: (places) => {
      placesOnOffer = places;
    },
  });
  const searchLater = debounce(
    (typedText) =>
      runInBackground(searchForTypedText(typedText), PLACE_SEARCH_TASK_NAME),
    delayMs,
  );
  locationNameInput.addEventListener("input", () => {
    const pickedPlace = findPickedPlace(placesOnOffer, locationNameInput.value);
    if (!pickedPlace) return searchLater(locationNameInput.value);
    searchLater.cancel();
    addressFilledEarlier = fillPlace(form, pickedPlace, addressFilledEarlier);
    onPlacePicked(pickedPlace);
  });
  return { cancel: searchLater.cancel };
}
