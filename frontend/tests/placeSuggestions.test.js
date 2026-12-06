import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildForm } from "../src/views/compose/composeForm.js";
import {
  PLACE_SEARCH_PATH,
  PLACE_SUGGESTIONS_LIST_ID,
  PlaceSuggestionBox,
  createPlaceSearchRequest,
  fillPlace,
  usablePlaces,
  wirePlaceSuggestions,
} from "../src/views/compose/placeSuggestions.js";
import {
  MIN_SUGGESTION_QUERY_LENGTH,
  SUGGESTION_SEARCH_DELAY_MS,
  SuggestionBox,
} from "../src/views/compose/suggestionBox.js";
import { SUGGESTION_FIELD_CLASS } from "../src/views/compose/suggestionList.js";
import { pressKeyIn, shownTitles, typeInto } from "./suggestionHelpers.js";

/** Geisel Library as GET /api/places answers it (OpenStreetMap data, via Photon). */
const GEISEL_LIBRARY = Object.freeze({
  name: "Geisel Library",
  address: "9500 Gilman Drive",
  lat: 32.8811393,
  lng: -117.2375798,
});

/** A place OpenStreetMap has no street address for. */
const SUN_GOD_STATUE = Object.freeze({
  name: "Sun God",
  address: null,
  lat: 32.878,
  lng: -117.2405,
});

/** An address the host typed themselves before picking a place. */
const HOST_TYPED_ADDRESS = "Second floor, by the stairs";

/**
 * A compose form, attached to the page so its list can be found and its box focused.
 * @param {object|null} [event] - the event being edited, or null for a new one
 * @returns {HTMLFormElement} - the form
 */
function attachedComposeForm(event = null) {
  const composeForm = buildForm(event);
  document.body.append(composeForm);
  return composeForm;
}

/**
 * The form's place suggestion list.
 * @param {HTMLFormElement} composeForm - the compose form
 * @returns {HTMLUListElement} - the list
 */
const placeListOf = (composeForm) =>
  composeForm.querySelector(`#${PLACE_SUGGESTIONS_LIST_ID}`);

/**
 * A new-event form whose Location name box suggests from a fake place search, with
 * the box focused.
 * @param {(query: string) => Promise<unknown>} searchPlaces - the fake GET /api/places
 * @param {(place: object) => void} [onPlacePicked] - learns of a picked place
 * @returns {HTMLFormElement} - the form
 */
function formSuggestingPlaces(searchPlaces, onPlacePicked) {
  const composeForm = attachedComposeForm();
  wirePlaceSuggestions({ form: composeForm, searchPlaces, onPlacePicked });
  composeForm.elements.locationName.focus();
  return composeForm;
}

afterEach(() => {
  // Each test builds a fresh form with the same ids; leftovers would shadow them.
  document.body.replaceChildren();
});

describe("usablePlaces", () => {
  it("keeps named places with a valid position, trimmed, each name once", () => {
    const answer = [
      { ...GEISEL_LIBRARY, name: "  Geisel Library  ", kind: "library" },
      { ...GEISEL_LIBRARY, lat: 1, lng: 1 },
      { ...SUN_GOD_STATUE, address: "   " },
    ];
    expect(usablePlaces(answer)).toEqual([GEISEL_LIBRARY, SUN_GOD_STATUE]);
  });

  it("drops places without a name or a valid position", () => {
    const answer = [
      null,
      "Geisel Library",
      { ...GEISEL_LIBRARY, name: "" },
      { ...GEISEL_LIBRARY, name: 7 },
      { ...GEISEL_LIBRARY, lat: 91 },
      { ...GEISEL_LIBRARY, lng: -181 },
      { ...GEISEL_LIBRARY, lat: "32.88" },
      { ...GEISEL_LIBRARY, lng: Number.NaN },
    ];
    expect(usablePlaces(answer)).toEqual([]);
  });

  it("treats an answer that is not a list as no places", () => {
    for (const answer of [undefined, null, {}, "places", { detail: "off" }])
      expect(usablePlaces(answer)).toEqual([]);
  });
});

describe("the Location name box", () => {
  it("is a combobox with its suggestion list right under it", () => {
    const composeForm = attachedComposeForm();
    const locationNameInput = composeForm.elements.locationName;
    expect(locationNameInput.getAttribute("role")).toBe("combobox");
    expect(locationNameInput.getAttribute("aria-controls")).toBe(
      PLACE_SUGGESTIONS_LIST_ID,
    );
    expect(locationNameInput.getAttribute("autocomplete")).toBe("off");
    expect(locationNameInput.parentElement.className).toBe(
      SUGGESTION_FIELD_CLASS,
    );
    expect(locationNameInput.nextElementSibling).toBe(placeListOf(composeForm));
    expect(placeListOf(composeForm).hidden).toBe(true);
  });

  it("tells the host how much to type, and that classrooms work too", () => {
    const composeForm = attachedComposeForm();
    const hintId = composeForm.elements.locationName
      .getAttribute("aria-describedby")
      .split(" ")[0];
    const hint = composeForm.querySelector(`#${hintId}`).textContent;
    expect(hint).toContain(`${MIN_SUGGESTION_QUERY_LENGTH} or more characters`);
    expect(hint).toContain("WLH 2005");
  });
});

describe("createPlaceSearchRequest", () => {
  it("asks GET /api/places?q=", async () => {
    const api = { getJson: vi.fn(async () => ({ data: [GEISEL_LIBRARY] })) };
    expect(await createPlaceSearchRequest(api)("geisel")).toEqual([
      GEISEL_LIBRARY,
    ]);
    expect(api.getJson).toHaveBeenCalledWith(PLACE_SEARCH_PATH, {
      q: "geisel",
    });
    expect(createPlaceSearchRequest(undefined)).toBeUndefined();
  });
});

describe("fillPlace", () => {
  it("fills the name, position and address into an empty form", () => {
    const composeForm = attachedComposeForm();
    const filledAddress = fillPlace(composeForm, GEISEL_LIBRARY);
    const { elements } = composeForm;
    expect(elements.locationName.value).toBe("Geisel Library");
    expect(elements.lat.value).toBe("32.881139");
    expect(elements.lng.value).toBe("-117.237580");
    expect(elements.address.value).toBe("9500 Gilman Drive");
    expect(filledAddress).toBe("9500 Gilman Drive");
  });

  it("keeps an address the host typed, but still fills the position", () => {
    const composeForm = attachedComposeForm();
    composeForm.elements.address.value = HOST_TYPED_ADDRESS;
    expect(fillPlace(composeForm, GEISEL_LIBRARY)).toBeNull();
    expect(composeForm.elements.address.value).toBe(HOST_TYPED_ADDRESS);
    expect(composeForm.elements.lat.value).toBe("32.881139");
  });

  it("replaces or clears the address an earlier pick filled in", () => {
    const composeForm = attachedComposeForm();
    const firstAddress = fillPlace(composeForm, GEISEL_LIBRARY);
    expect(fillPlace(composeForm, SUN_GOD_STATUE, firstAddress)).toBe("");
    expect(composeForm.elements.address.value).toBe("");
  });
});

describe("PlaceSuggestionBox", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is a SuggestionBox showing each place's name and address", async () => {
    const composeForm = formSuggestingPlaces(async () => [
      GEISEL_LIBRARY,
      SUN_GOD_STATUE,
    ]);
    typeInto(composeForm.elements.locationName, "campus");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    expect(shownTitles(placeListOf(composeForm))).toEqual([
      "Geisel Library",
      "Sun God",
    ]);
    expect(placeListOf(composeForm).children[0].textContent).toContain(
      "9500 Gilman Drive",
    );
    // Built off the page: two forms there would share their ids.
    const box = new PlaceSuggestionBox({
      form: buildForm(null),
      searchPlaces: async () => [],
    });
    expect(box).toBeInstanceOf(SuggestionBox);
  });

  it("fills the form when a place is clicked", async () => {
    const onPlacePicked = vi.fn();
    const composeForm = formSuggestingPlaces(
      async () => [GEISEL_LIBRARY],
      onPlacePicked,
    );
    typeInto(composeForm.elements.locationName, "geisel");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    placeListOf(composeForm).querySelector("li").click();
    expect(onPlacePicked).toHaveBeenCalledWith(GEISEL_LIBRARY);
    expect(composeForm.elements.locationName.value).toBe("Geisel Library");
    expect(composeForm.elements.lat.value).toBe("32.881139");
    expect(composeForm.elements.address.value).toBe("9500 Gilman Drive");
  });

  it("replaces an earlier pick's address when another place is picked", async () => {
    const composeForm = formSuggestingPlaces(async () => [
      GEISEL_LIBRARY,
      SUN_GOD_STATUE,
    ]);
    const locationNameInput = composeForm.elements.locationName;
    typeInto(locationNameInput, "campus");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    pressKeyIn(locationNameInput, "ArrowDown");
    pressKeyIn(locationNameInput, "Enter");
    typeInto(locationNameInput, "campus places");
    await vi.advanceTimersByTimeAsync(SUGGESTION_SEARCH_DELAY_MS);
    placeListOf(composeForm).children[1].click();
    expect(composeForm.elements.address.value).toBe("");
    expect(composeForm.elements.lng.value).toBe("-117.240500");
  });
});

describe("wirePlaceSuggestions", () => {
  it("leaves a plain text box without a place search or a suggestion list", () => {
    const composeForm = attachedComposeForm();
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY]);
    expect(() =>
      wirePlaceSuggestions({ form: composeForm }).cancel(),
    ).not.toThrow();
    placeListOf(composeForm).remove();
    expect(() =>
      wirePlaceSuggestions({ form: composeForm, searchPlaces }).cancel(),
    ).not.toThrow();
    expect(searchPlaces).not.toHaveBeenCalled();
  });
});
