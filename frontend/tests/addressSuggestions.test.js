import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADDRESS_SEARCH_PATH,
  ADDRESS_SUGGESTIONS_LIST_ID,
  AddressSuggestionBox,
  createAddressSearchRequest,
  describeAddress,
  fillAddress,
  usableAddresses,
  wireAddressSuggestions,
} from "../src/views/compose/addressSuggestions.js";
import { buildForm } from "../src/views/compose/composeForm.js";
import {
  PLACE_SUGGESTIONS_LIST_ID,
  wirePlaceSuggestions,
} from "../src/views/compose/placeSuggestions.js";
import {
  SUGGESTION_SEARCH_DELAY_MS,
  SuggestionBox,
} from "../src/views/compose/suggestionBox.js";
import { pressKeyIn, shownTitles, typeInto } from "./suggestionHelpers.js";

/** An off-campus address, as GET /api/addresses answers it. */
const HOLIDAY_COURT = Object.freeze({
  address: "3251 Holiday Court, San Diego, California 92037, United States",
  lat: 32.8698155,
  lng: -117.2329385,
});

/** An address in another country: suggestions are not limited to the campus. */
const DOWNING_STREET = Object.freeze({
  address: "10 Downing Street, London, SW1A 2AA, United Kingdom",
  lat: 51.5034878,
  lng: -0.1276965,
});

/**
 * A new-event compose form on the page.
 * @returns {HTMLFormElement} - the form
 */
function attachedComposeForm() {
  const composeForm = buildForm(null);
  document.body.append(composeForm);
  return composeForm;
}

/**
 * The form's address suggestion list.
 * @param {HTMLFormElement} composeForm - the compose form
 * @returns {HTMLUListElement} - the list
 */
const addressListOf = (composeForm) =>
  composeForm.querySelector(`#${ADDRESS_SUGGESTIONS_LIST_ID}`);

afterEach(() => {
  document.body.replaceChildren();
});

describe("usableAddresses", () => {
  it("keeps addresses with a valid position, trimmed, each once", () => {
    const answer = [
      { ...HOLIDAY_COURT, address: `  ${HOLIDAY_COURT.address} ` },
      { ...HOLIDAY_COURT, lat: 1, lng: 1 },
      DOWNING_STREET,
    ];
    expect(usableAddresses(answer)).toEqual([HOLIDAY_COURT, DOWNING_STREET]);
  });

  it("drops anything without an address or a valid position", () => {
    const answer = [
      null,
      "3251 Holiday Court",
      { ...HOLIDAY_COURT, address: "  " },
      { ...HOLIDAY_COURT, address: 3251 },
      { ...HOLIDAY_COURT, lat: 91 },
      { ...HOLIDAY_COURT, lng: "-117.23" },
    ];
    expect(usableAddresses(answer)).toEqual([]);
    for (const notAList of [undefined, {}, "addresses"])
      expect(usableAddresses(notAList)).toEqual([]);
  });
});

describe("describeAddress", () => {
  it("shows the street line, then the rest", () => {
    expect(describeAddress(HOLIDAY_COURT)).toEqual({
      title: "3251 Holiday Court",
      detail: "San Diego, California 92037, United States",
    });
    expect(describeAddress({ address: "Gilman Drive" })).toEqual({
      title: "Gilman Drive",
      detail: null,
    });
  });
});

describe("fillAddress", () => {
  it("fills the address and position, leaving the location name alone", () => {
    const composeForm = attachedComposeForm();
    composeForm.elements.locationName.value = "Holiday party";
    fillAddress(composeForm, HOLIDAY_COURT);
    const { elements } = composeForm;
    expect(elements.address.value).toBe(HOLIDAY_COURT.address);
    expect(elements.lat.value).toBe("32.869816");
    expect(elements.lng.value).toBe("-117.232939");
    expect(elements.locationName.value).toBe("Holiday party");
  });
});

describe("createAddressSearchRequest", () => {
  it("asks GET /api/addresses?q=", async () => {
    const api = { getJson: vi.fn(async () => ({ data: [HOLIDAY_COURT] })) };
    expect(await createAddressSearchRequest(api)("3251 holiday")).toEqual([
      HOLIDAY_COURT,
    ]);
    expect(api.getJson).toHaveBeenCalledWith(ADDRESS_SEARCH_PATH, {
      q: "3251 holiday",
    });
    expect(createAddressSearchRequest(undefined)).toBeUndefined();
  });
});

describe("the Address box", () => {
  it("is a combobox with its own suggestion list and hint", () => {
    const composeForm = attachedComposeForm();
    const addressInput = composeForm.elements.address;
    expect(addressInput.getAttribute("role")).toBe("combobox");
    expect(addressInput.getAttribute("aria-controls")).toBe(
      ADDRESS_SUGGESTIONS_LIST_ID,
    );
    expect(addressInput.nextElementSibling).toBe(addressListOf(composeForm));
    const hintId = addressInput.getAttribute("aria-describedby").split(" ")[0];
    expect(composeForm.querySelector(`#${hintId}`).textContent).toContain(
      "off campus",
    );
  });
});

describe("AddressSuggestionBox", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("suggests addresses anywhere and fills the picked one's position", async () => {
    const composeForm = attachedComposeForm();
    const searchAddresses = vi.fn(async () => [HOLIDAY_COURT, DOWNING_STREET]);
    const onAddressPicked = vi.fn();
    const box = wireAddressSuggestions({
      form: composeForm,
      searchAddresses,
      onAddressPicked,
    });
    expect(box).toBeInstanceOf(AddressSuggestionBox);
    expect(box).toBeInstanceOf(SuggestionBox);
    const addressInput = composeForm.elements.address;
    addressInput.focus();
    typeInto(addressInput, "downing");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    expect(searchAddresses).toHaveBeenCalledWith("downing");
    expect(shownTitles(addressListOf(composeForm))).toEqual([
      "3251 Holiday Court",
      "10 Downing Street",
    ]);
    pressKeyIn(addressInput, "ArrowUp");
    pressKeyIn(addressInput, "Enter");
    expect(onAddressPicked).toHaveBeenCalledWith(DOWNING_STREET);
    expect(composeForm.elements.lat.value).toBe("51.503488");
  });

  it("keeps a picked address when a place is picked afterwards", async () => {
    const composeForm = attachedComposeForm();
    wireAddressSuggestions({
      form: composeForm,
      searchAddresses: async () => [HOLIDAY_COURT],
    });
    wirePlaceSuggestions({
      form: composeForm,
      searchPlaces: async () => [
        {
          name: "Sun God",
          address: "9500 Gilman Drive",
          lat: 32.878,
          lng: -117.24,
        },
      ],
    });
    const { address: addressInput, locationName } = composeForm.elements;
    addressInput.focus();
    typeInto(addressInput, "3251 holiday");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    addressListOf(composeForm).querySelector("li").click();
    locationName.focus();
    typeInto(locationName, "sun god");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    composeForm
      .querySelector(`#${PLACE_SUGGESTIONS_LIST_ID}`)
      .querySelector("li")
      .click();
    expect(addressInput.value).toBe(HOLIDAY_COURT.address);
    expect(locationName.value).toBe("Sun God");
  });
});

describe("wireAddressSuggestions", () => {
  it("leaves a plain text box without an address search or a list", () => {
    const composeForm = attachedComposeForm();
    expect(() =>
      wireAddressSuggestions({ form: composeForm }).cancel(),
    ).not.toThrow();
    addressListOf(composeForm).remove();
    const searchAddresses = vi.fn();
    expect(() =>
      wireAddressSuggestions({ form: composeForm, searchAddresses }).cancel(),
    ).not.toThrow();
  });
});
