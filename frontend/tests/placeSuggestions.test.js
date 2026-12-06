import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildForm } from "../src/views/compose/composeForm.js";
import {
  PLACE_SEARCH_DELAY_MS,
  PLACE_SUGGESTIONS_LIST_ID,
  PLACE_SEARCH_PATH,
  buildPlaceSuggestionList,
  createPlaceSearch,
  createPlaceSearchRequest,
  fillPlace,
  findPickedPlace,
  showPlaceSuggestions,
  usablePlaces,
  wirePlaceSuggestions,
} from "../src/views/compose/placeSuggestions.js";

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
 * A compose form for a new event, attached to the page so its datalist can be found.
 * @returns {HTMLFormElement} - the form
 */
function attachedComposeForm() {
  const composeForm = buildForm(null);
  document.body.append(composeForm);
  return composeForm;
}

/**
 * Type into the Location name box as a browser would, firing its input event.
 * @param {HTMLFormElement} composeForm - the compose form
 * @param {string} typedText - what ends up in the box
 * @returns {void}
 */
function typeLocationName(composeForm, typedText) {
  const locationNameInput = composeForm.elements.locationName;
  locationNameInput.value = typedText;
  locationNameInput.dispatchEvent(new Event("input"));
}

/**
 * The names the form's suggestion list offers.
 * @param {HTMLFormElement} composeForm - the compose form
 * @returns {string[]} - the offered names, in order
 */
const offeredNames = (composeForm) =>
  [...composeForm.querySelectorAll(`#${PLACE_SUGGESTIONS_LIST_ID} option`)].map(
    (option) => option.value,
  );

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

describe("suggestion list", () => {
  it("starts empty and offers the given places by name, replacing earlier ones", () => {
    const suggestionList = buildPlaceSuggestionList();
    expect(suggestionList.tagName).toBe("DATALIST");
    expect(suggestionList.id).toBe(PLACE_SUGGESTIONS_LIST_ID);
    expect(suggestionList.children).toHaveLength(0);
    showPlaceSuggestions(suggestionList, [GEISEL_LIBRARY, SUN_GOD_STATUE]);
    showPlaceSuggestions(suggestionList, [SUN_GOD_STATUE]);
    const offered = [...suggestionList.children].map((option) => option.value);
    expect(offered).toEqual(["Sun God"]);
  });

  it("is linked to the compose form's Location name box", () => {
    const composeForm = attachedComposeForm();
    expect(composeForm.elements.locationName.getAttribute("list")).toBe(
      PLACE_SUGGESTIONS_LIST_ID,
    );
    expect(
      composeForm.querySelector(`#${PLACE_SUGGESTIONS_LIST_ID}`),
    ).not.toBeNull();
  });
});

describe("findPickedPlace", () => {
  it("finds the offered place named exactly as typed, ignoring outer spaces", () => {
    const places = [GEISEL_LIBRARY, SUN_GOD_STATUE];
    expect(findPickedPlace(places, " Sun God ")).toBe(SUN_GOD_STATUE);
    expect(findPickedPlace(places, "sun god")).toBeUndefined();
    expect(findPickedPlace(places, "Geisel")).toBeUndefined();
    expect(findPickedPlace([], "Sun God")).toBeUndefined();
  });
});

describe("createPlaceSearchRequest", () => {
  it("asks the AppView client for GET /api/places?q= and answers with its data", async () => {
    const api = { getJson: vi.fn(async () => ({ data: [GEISEL_LIBRARY] })) };
    const requestPlaces = createPlaceSearchRequest(api);
    expect(await requestPlaces("geisel")).toEqual([GEISEL_LIBRARY]);
    expect(api.getJson).toHaveBeenCalledWith(PLACE_SEARCH_PATH, {
      q: "geisel",
    });
  });

  it("is missing without a client that can GET, so nothing is suggested", () => {
    for (const api of [undefined, null, {}, { getJson: "not a function" }])
      expect(createPlaceSearchRequest(api)).toBeUndefined();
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

/**
 * A place search with its suggestion list and the places it last showed.
 * @param {(query: string) => Promise<unknown>} searchPlaces - the fake GET /api/places
 * @returns {{search: (typedText: string) => Promise<void>,
 *   suggestionList: HTMLDataListElement, shownPlaces: () => object[]|undefined}} -
 *   the search, its list, and the places it last offered
 */
function placeSearchWith(searchPlaces) {
  const suggestionList = buildPlaceSuggestionList();
  let lastShownPlaces;
  const search = createPlaceSearch({
    suggestionList,
    searchPlaces,
    onPlacesShown: (places) => {
      lastShownPlaces = places;
    },
  });
  return { search, suggestionList, shownPlaces: () => lastShownPlaces };
}

describe("createPlaceSearch", () => {
  it("searches for the trimmed text and offers the usable places", async () => {
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY, { name: "" }]);
    const { search, suggestionList, shownPlaces } =
      placeSearchWith(searchPlaces);
    await search("  geisel  ");
    expect(searchPlaces).toHaveBeenCalledWith("geisel");
    expect(shownPlaces()).toEqual([GEISEL_LIBRARY]);
    expect(suggestionList.children).toHaveLength(1);
  });

  it("does not search text too short to match, and clears the list", async () => {
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY]);
    const { search, shownPlaces } = placeSearchWith(searchPlaces);
    await search(" g  ");
    expect(searchPlaces).not.toHaveBeenCalled();
    expect(shownPlaces()).toEqual([]);
  });

  it("offers nothing when the search fails or is off", async () => {
    const { search, shownPlaces } = placeSearchWith(async () => {
      throw new Error("place search is unavailable");
    });
    await search("geisel");
    expect(shownPlaces()).toEqual([]);
  });

  it("ignores an older search that answers after a newer one", async () => {
    const answerForQuery = {};
    const searchPlaces = (query) =>
      new Promise((resolve) => {
        answerForQuery[query] = resolve;
      });
    const { search, shownPlaces } = placeSearchWith(searchPlaces);
    const olderSearch = search("ge");
    const newerSearch = search("sun");
    answerForQuery.sun([SUN_GOD_STATUE]);
    await newerSearch;
    answerForQuery.ge([GEISEL_LIBRARY]);
    await olderSearch;
    expect(shownPlaces()).toEqual([SUN_GOD_STATUE]);
  });
});

describe("wirePlaceSuggestions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("searches once typing pauses, then fills the form when a place is picked", async () => {
    const composeForm = attachedComposeForm();
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY, SUN_GOD_STATUE]);
    const onPlacePicked = vi.fn();
    wirePlaceSuggestions({ form: composeForm, searchPlaces, onPlacePicked });
    typeLocationName(composeForm, "ge");
    typeLocationName(composeForm, "gei");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(searchPlaces).toHaveBeenCalledTimes(1);
    expect(searchPlaces).toHaveBeenCalledWith("gei");
    expect(offeredNames(composeForm)).toEqual(["Geisel Library", "Sun God"]);
    typeLocationName(composeForm, "Geisel Library");
    expect(onPlacePicked).toHaveBeenCalledWith(GEISEL_LIBRARY);
    expect(composeForm.elements.lat.value).toBe("32.881139");
    expect(composeForm.elements.address.value).toBe("9500 Gilman Drive");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(searchPlaces).toHaveBeenCalledTimes(1);
  });

  it("replaces an earlier pick's address when another place is picked", async () => {
    const composeForm = attachedComposeForm();
    wirePlaceSuggestions({
      form: composeForm,
      searchPlaces: async () => [GEISEL_LIBRARY, SUN_GOD_STATUE],
    });
    typeLocationName(composeForm, "pl");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    typeLocationName(composeForm, "Geisel Library");
    typeLocationName(composeForm, "Sun God");
    expect(composeForm.elements.address.value).toBe("");
    expect(composeForm.elements.lng.value).toBe("-117.240500");
  });

  it("drops a search still waiting when cancelled", async () => {
    const composeForm = attachedComposeForm();
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY]);
    const placeSuggestions = wirePlaceSuggestions({
      form: composeForm,
      searchPlaces,
    });
    typeLocationName(composeForm, "geisel");
    placeSuggestions.cancel();
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(searchPlaces).not.toHaveBeenCalled();
  });

  it("leaves a plain text box without a place search or a suggestion list", async () => {
    const composeForm = attachedComposeForm();
    expect(() =>
      wirePlaceSuggestions({ form: composeForm }).cancel(),
    ).not.toThrow();
    composeForm.querySelector(`#${PLACE_SUGGESTIONS_LIST_ID}`).remove();
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY]);
    wirePlaceSuggestions({ form: composeForm, searchPlaces });
    typeLocationName(composeForm, "geisel");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(searchPlaces).not.toHaveBeenCalled();
  });
});
