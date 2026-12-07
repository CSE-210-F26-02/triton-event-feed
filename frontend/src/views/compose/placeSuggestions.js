/**
 * Place suggestions for the compose form's "Location name" box: a SuggestionBox
 * (views/compose/suggestionBox.js) that offers places in the deployment's area (the
 * campus) and classrooms ("WLH 2005"). Picking one fills in its map position, and its
 * street address when the Address box is empty, so the host need not look up
 * coordinates.
 *
 * The places come from the backend's GET /api/places (backend/api/places.py), which
 * knows the campus's building codes and searches OpenStreetMap data with Photon.
 * @module views/compose/placeSuggestions
 */
import { isLatitude, isLongitude } from "../../coordinates.js";
import { fillFormPosition } from "./formPosition.js";
import { SuggestionBox, createSuggestionRequest } from "./suggestionBox.js";

/** The backend's place search (backend/api/places.py). */
export const PLACE_SEARCH_PATH = "/api/places";

/** Id of the Location name's suggestion list (its box names it in aria-controls). */
export const PLACE_SUGGESTIONS_LIST_ID = "compose-place-suggestions";

/** What screen readers call the Location name's suggestion list. */
export const PLACE_SUGGESTIONS_LABEL = "Suggested places";

/**
 * One suggested place, as GET /api/places answers.
 * @typedef {object} PlaceSuggestion
 * @property {string} name - e.g. "Price Center" or "Warren Lecture Hall 2005"
 * @property {string|null} address - e.g. "9500 Gilman Drive", or null
 * @property {number} lat - latitude in degrees
 * @property {number} lng - longitude in degrees
 */

/**
 * Trimmed text, or null when the value is not text or is blank.
 * @param {unknown} value - a value from the network (untrusted)
 * @returns {string|null} - the text, or null
 */
const trimmedText = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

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
    const name = trimmedText(place?.name);
    if (!name || placesByName.has(name)) continue;
    if (!isLatitude(place.lat) || !isLongitude(place.lng)) continue;
    const address = trimmedText(place.address);
    placesByName.set(name, { name, address, lat: place.lat, lng: place.lng });
  }
  return [...placesByName.values()];
}

/**
 * Fill the form's position from a picked place, and its address unless the host typed
 * (or picked) one: an empty Address box, or one still holding an earlier place's
 * address, gets this place's address (or is emptied when the place has none).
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
 * @returns {((query: string) => Promise<unknown>)|undefined} - sends one search, or
 *   undefined when there is no client to ask, so nothing is suggested
 */
export const createPlaceSearchRequest = (api) =>
  createSuggestionRequest(api, PLACE_SEARCH_PATH);

/** The Location name box: suggests campus places and classrooms. */
export class PlaceSuggestionBox extends SuggestionBox {
  /** @type {HTMLFormElement} the compose form */
  #form;
  /** @type {(query: string) => Promise<unknown>} GET /api/places */
  #searchPlaces;
  /** @type {(place: PlaceSuggestion) => void} learns of a picked place */
  #onPlacePicked;
  /** @type {string|null} the address the last picked place filled in */
  #addressFilledEarlier = null;

  /**
   * Make the form's Location name box suggest places.
   * @param {{form: HTMLFormElement,
   *   searchPlaces: (query: string) => Promise<unknown>,
   *   onPlacePicked?: (place: PlaceSuggestion) => void,
   *   delayMs?: number}} options - the compose form, the place search, who learns of
   *   a picked place (the live validation, to re-check the filled fields) and the
   *   typing pause before a search
   * @throws {TypeError} when the form has no Location name box or list
   */
  constructor({ form, searchPlaces, onPlacePicked = () => {}, delayMs }) {
    super({
      input: form.elements.locationName,
      listElement: form.querySelector(`#${PLACE_SUGGESTIONS_LIST_ID}`),
      delayMs,
    });
    this.#form = form;
    this.#searchPlaces = searchPlaces;
    this.#onPlacePicked = onPlacePicked;
  }

  /**
   * Ask GET /api/places.
   * @param {string} query - what was typed, trimmed
   * @returns {Promise<unknown>} - the answer (untrusted)
   */
  requestSuggestions(query) {
    return this.#searchPlaces(query);
  }

  /**
   * The usable places of the answer.
   * @param {unknown} answer - GET /api/places's answer (untrusted)
   * @returns {PlaceSuggestion[]} - the places
   */
  readAnswer(answer) {
    return usablePlaces(answer);
  }

  /**
   * A place is shown by its name, then its street address.
   * @param {PlaceSuggestion} place - the place
   * @returns {import("./suggestionList.js").SuggestionDescription} - how it is shown
   */
  describeSuggestion(place) {
    return { title: place.name, detail: place.address };
  }

  /**
   * Fill the name, position and (unless the host chose one) address.
   * @param {PlaceSuggestion} place - the picked place
   * @returns {void}
   */
  fillForm(place) {
    this.#addressFilledEarlier = fillPlace(
      this.#form,
      place,
      this.#addressFilledEarlier,
    );
    this.#onPlacePicked(place);
  }
}

/**
 * Make the Location name box suggest places, when there is a place search to ask and
 * the form has the box and its list; otherwise it stays a plain text box.
 * @param {{form: HTMLFormElement,
 *   searchPlaces?: (query: string) => Promise<unknown>,
 *   onPlacePicked?: (place: PlaceSuggestion) => void,
 *   delayMs?: number}} options - see PlaceSuggestionBox
 * @returns {{cancel: () => void}} - cancel() drops a search still waiting to be sent
 */
export function wirePlaceSuggestions({ form, searchPlaces, ...options }) {
  if (
    typeof searchPlaces !== "function" ||
    !form.elements.locationName ||
    !form.querySelector(`#${PLACE_SUGGESTIONS_LIST_ID}`)
  )
    return { cancel: () => {} };
  return new PlaceSuggestionBox({ form, searchPlaces, ...options });
}
