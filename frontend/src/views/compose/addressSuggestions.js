/**
 * Address suggestions for the compose form's "Address" box: a SuggestionBox
 * (views/compose/suggestionBox.js) that offers street addresses anywhere, not only on
 * campus. Picking one fills in the address and its map position, so an event off
 * campus needs no coordinates looked up either.
 *
 * The addresses come from the backend's GET /api/addresses
 * (backend/api/addresses.py), which searches OpenStreetMap data with Photon,
 * preferring addresses near the campus.
 * @module views/compose/addressSuggestions
 */
import { isLatitude, isLongitude } from "../../coordinates.js";
import { fillFormPosition } from "./formPosition.js";
import { SuggestionBox, createSuggestionRequest } from "./suggestionBox.js";

/** The backend's address search (backend/api/addresses.py). */
export const ADDRESS_SEARCH_PATH = "/api/addresses";

/** Id of the Address's suggestion list (its box names it in aria-controls). */
export const ADDRESS_SUGGESTIONS_LIST_ID = "compose-address-suggestions";

/** What screen readers call the Address's suggestion list. */
export const ADDRESS_SUGGESTIONS_LABEL = "Suggested addresses";

/** Between an address's street line and the rest ("3251 Holiday Court, San Diego,
 * ..."), as the backend writes it (ADDRESS_PART_SEPARATOR). */
const ADDRESS_LINE_SEPARATOR = ", ";

/**
 * One suggested address, as GET /api/addresses answers.
 * @typedef {object} AddressSuggestion
 * @property {string} address - e.g. "3251 Holiday Court, San Diego, California
 *   92037, United States"
 * @property {number} lat - latitude in degrees
 * @property {number} lng - longitude in degrees
 */

/**
 * The addresses of an answer that can fill the form, each once. The answer comes over
 * the network, so anything else in it is dropped.
 * @param {unknown} answer - GET /api/addresses's answer (untrusted)
 * @returns {AddressSuggestion[]} - the usable addresses, in the answer's order
 */
export function usableAddresses(answer) {
  if (!Array.isArray(answer)) return [];
  const suggestionsByAddress = new Map();
  for (const suggestion of answer) {
    const address =
      typeof suggestion?.address === "string" ? suggestion.address.trim() : "";
    if (!address || suggestionsByAddress.has(address)) continue;
    if (!isLatitude(suggestion.lat) || !isLongitude(suggestion.lng)) continue;
    suggestionsByAddress.set(address, {
      address,
      lat: suggestion.lat,
      lng: suggestion.lng,
    });
  }
  return [...suggestionsByAddress.values()];
}

/**
 * An address as the list shows it: its street line in bold, the rest after it.
 * @param {AddressSuggestion} suggestion - the address
 * @returns {import("./suggestionList.js").SuggestionDescription} - e.g. title "3251
 *   Holiday Court", detail "San Diego, California 92037, United States"
 */
export function describeAddress({ address }) {
  const separatorIndex = address.indexOf(ADDRESS_LINE_SEPARATOR);
  if (separatorIndex < 0) return { title: address, detail: null };
  return {
    title: address.slice(0, separatorIndex),
    detail: address.slice(separatorIndex + ADDRESS_LINE_SEPARATOR.length),
  };
}

/**
 * Fill the form's address and map position from a picked address. The Location name
 * is left alone: the host names the place themselves.
 * @param {HTMLFormElement} form - the compose form
 * @param {AddressSuggestion} suggestion - the picked address
 * @returns {void}
 */
export function fillAddress(form, suggestion) {
  form.elements.address.value = suggestion.address;
  fillFormPosition(form, suggestion);
}

/**
 * Create the request for addresses matching what was typed (GET /api/addresses?q=).
 * @param {{getJson?: (path: string, params?: object) => Promise<{data: unknown}>}}
 *   [api] - the AppView client (api.js)
 * @returns {((query: string) => Promise<unknown>)|undefined} - sends one search, or
 *   undefined when there is no client to ask, so nothing is suggested
 */
export const createAddressSearchRequest = (api) =>
  createSuggestionRequest(api, ADDRESS_SEARCH_PATH);

/** The Address box: suggests street addresses anywhere. */
export class AddressSuggestionBox extends SuggestionBox {
  /** @type {HTMLFormElement} the compose form */
  #form;
  /** @type {(query: string) => Promise<unknown>} GET /api/addresses */
  #searchAddresses;
  /** @type {(suggestion: AddressSuggestion) => void} learns of a picked address */
  #onAddressPicked;

  /**
   * Make the form's Address box suggest street addresses.
   * @param {{form: HTMLFormElement,
   *   searchAddresses: (query: string) => Promise<unknown>,
   *   onAddressPicked?: (suggestion: AddressSuggestion) => void,
   *   delayMs?: number}} options - the compose form, the address search, who learns
   *   of a picked address (the live validation, to re-check the filled fields) and
   *   the typing pause before a search
   * @throws {TypeError} when the form has no Address box or list
   */
  constructor({ form, searchAddresses, onAddressPicked = () => {}, delayMs }) {
    super({
      input: form.elements.address,
      listElement: form.querySelector(`#${ADDRESS_SUGGESTIONS_LIST_ID}`),
      delayMs,
    });
    this.#form = form;
    this.#searchAddresses = searchAddresses;
    this.#onAddressPicked = onAddressPicked;
  }

  /**
   * Ask GET /api/addresses.
   * @param {string} query - what was typed, trimmed
   * @returns {Promise<unknown>} - the answer (untrusted)
   */
  requestSuggestions(query) {
    return this.#searchAddresses(query);
  }

  /**
   * The usable addresses of the answer.
   * @param {unknown} answer - GET /api/addresses's answer (untrusted)
   * @returns {AddressSuggestion[]} - the addresses
   */
  readAnswer(answer) {
    return usableAddresses(answer);
  }

  /**
   * An address is shown by its street line, then the rest.
   * @param {AddressSuggestion} suggestion - the address
   * @returns {import("./suggestionList.js").SuggestionDescription} - how it is shown
   */
  describeSuggestion(suggestion) {
    return describeAddress(suggestion);
  }

  /**
   * Fill the address and its map position.
   * @param {AddressSuggestion} suggestion - the picked address
   * @returns {void}
   */
  fillForm(suggestion) {
    fillAddress(this.#form, suggestion);
    this.#onAddressPicked(suggestion);
  }
}

/**
 * Make the Address box suggest street addresses, when there is an address search to
 * ask and the form has the box and its list; otherwise it stays a plain text box.
 * @param {{form: HTMLFormElement,
 *   searchAddresses?: (query: string) => Promise<unknown>,
 *   onAddressPicked?: (suggestion: AddressSuggestion) => void,
 *   delayMs?: number}} options - see AddressSuggestionBox
 * @returns {{cancel: () => void}} - cancel() drops a search still waiting to be sent
 */
export function wireAddressSuggestions({ form, searchAddresses, ...options }) {
  if (
    typeof searchAddresses !== "function" ||
    !form.elements.address ||
    !form.querySelector(`#${ADDRESS_SUGGESTIONS_LIST_ID}`)
  )
    return { cancel: () => {} };
  return new AddressSuggestionBox({ form, searchAddresses, ...options });
}
