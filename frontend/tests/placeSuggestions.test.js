import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildForm } from "../src/views/compose/composeForm.js";
import {
  PLACE_FIELD_CLASS,
  PLACE_SUGGESTIONS_LIST_ID,
} from "../src/views/compose/placeSuggestionList.js";
import {
  MIN_PLACE_QUERY_LENGTH,
  PLACE_SEARCH_DELAY_MS,
  PLACE_SEARCH_PATH,
  createPlaceSearch,
  createPlaceSearchRequest,
  fillPlace,
  isLongEnoughToSearch,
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
 * The form's suggestion list.
 * @param {HTMLFormElement} composeForm - the compose form
 * @returns {HTMLUListElement} - the list
 */
const suggestionListOf = (composeForm) =>
  composeForm.querySelector(`#${PLACE_SUGGESTIONS_LIST_ID}`);

/**
 * The names the form's suggestion list shows, or none while it is hidden.
 * @param {HTMLFormElement} composeForm - the compose form
 * @returns {string[]} - the shown names, in order
 */
const shownNames = (composeForm) => {
  const suggestionList = suggestionListOf(composeForm);
  if (suggestionList.hidden) return [];
  return [...suggestionList.querySelectorAll("strong")].map(
    (name) => name.textContent,
  );
};

/**
 * Press a key in the Location name box.
 * @param {HTMLFormElement} composeForm - the compose form
 * @param {string} key - the key's name, e.g. "ArrowDown"
 * @returns {KeyboardEvent} - the dispatched event
 */
function pressKey(composeForm, key) {
  const keyEvent = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  composeForm.elements.locationName.dispatchEvent(keyEvent);
  return keyEvent;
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

describe("isLongEnoughToSearch", () => {
  it("needs more than three characters besides outer spaces", () => {
    expect(MIN_PLACE_QUERY_LENGTH).toBe(4);
    expect(isLongEnoughToSearch("geis")).toBe(true);
    expect(isLongEnoughToSearch("  gei  ")).toBe(false);
    for (const typedText of ["", "   ", undefined, null, 1234])
      expect(isLongEnoughToSearch(typedText)).toBe(false);
  });
});

describe("the Location name box", () => {
  it("tells the host how much to type, and that classrooms work too", () => {
    const composeForm = attachedComposeForm();
    const hintId = composeForm.elements.locationName
      .getAttribute("aria-describedby")
      .split(" ")[0];
    const hint = composeForm.querySelector(`#${hintId}`).textContent;
    expect(hint).toContain(`${MIN_PLACE_QUERY_LENGTH} or more characters`);
    expect(hint).toContain("WLH 2005");
  });

  it("is a combobox with its suggestion list right under it", () => {
    const composeForm = attachedComposeForm();
    const locationNameInput = composeForm.elements.locationName;
    expect(locationNameInput.getAttribute("role")).toBe("combobox");
    expect(locationNameInput.getAttribute("aria-controls")).toBe(
      PLACE_SUGGESTIONS_LIST_ID,
    );
    expect(locationNameInput.getAttribute("autocomplete")).toBe("off");
    expect(locationNameInput.hasAttribute("list")).toBe(false);
    const placeField = locationNameInput.parentElement;
    expect(placeField.classList.contains(PLACE_FIELD_CLASS)).toBe(true);
    expect(locationNameInput.nextElementSibling).toBe(
      suggestionListOf(composeForm),
    );
    expect(suggestionListOf(composeForm).hidden).toBe(true);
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
 * A place search and the places it last found.
 * @param {(query: string) => Promise<unknown>} searchPlaces - the fake GET /api/places
 * @returns {{search: (typedText: string) => Promise<void>,
 *   foundPlaces: () => object[]|undefined}} - the search, and the places it last
 *   found
 */
function placeSearchWith(searchPlaces) {
  let lastFoundPlaces;
  const search = createPlaceSearch({
    searchPlaces,
    onPlacesFound: (places) => {
      lastFoundPlaces = places;
    },
  });
  return { search, foundPlaces: () => lastFoundPlaces };
}

describe("createPlaceSearch", () => {
  it("searches for the trimmed text and finds the usable places", async () => {
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY, { name: "" }]);
    const { search, foundPlaces } = placeSearchWith(searchPlaces);
    await search("  geisel  ");
    expect(searchPlaces).toHaveBeenCalledWith("geisel");
    expect(foundPlaces()).toEqual([GEISEL_LIBRARY]);
  });

  it("does not search text of three characters or fewer, and finds nothing", async () => {
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY]);
    const { search, foundPlaces } = placeSearchWith(searchPlaces);
    await search(" gei  ");
    expect(searchPlaces).not.toHaveBeenCalled();
    expect(foundPlaces()).toEqual([]);
  });

  it("finds nothing when the search fails or is off", async () => {
    const { search, foundPlaces } = placeSearchWith(async () => {
      throw new Error("place search is unavailable");
    });
    await search("geisel");
    expect(foundPlaces()).toEqual([]);
  });

  it("ignores an older search that answers after a newer one", async () => {
    const answerForQuery = {};
    const searchPlaces = (query) =>
      new Promise((resolve) => {
        answerForQuery[query] = resolve;
      });
    const { search, foundPlaces } = placeSearchWith(searchPlaces);
    const olderSearch = search("geis");
    const newerSearch = search("sun god");
    answerForQuery["sun god"]([SUN_GOD_STATUE]);
    await newerSearch;
    answerForQuery.geis([GEISEL_LIBRARY]);
    await olderSearch;
    expect(foundPlaces()).toEqual([SUN_GOD_STATUE]);
  });
});

/**
 * A new-event compose form wired to a fake place search, with the box focused.
 * @param {(query: string) => Promise<unknown>} searchPlaces - the fake GET /api/places
 * @param {(place: object) => void} [onPlacePicked] - learns of a picked place
 * @returns {HTMLFormElement} - the form
 */
function wiredComposeForm(searchPlaces, onPlacePicked) {
  const composeForm = attachedComposeForm();
  wirePlaceSuggestions({ form: composeForm, searchPlaces, onPlacePicked });
  composeForm.elements.locationName.focus();
  return composeForm;
}

describe("wirePlaceSuggestions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("searches once typing pauses past three characters, and shows the places", async () => {
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY, SUN_GOD_STATUE]);
    const composeForm = wiredComposeForm(searchPlaces);
    for (const typedText of ["g", "ge", "gei"]) {
      typeLocationName(composeForm, typedText);
      await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    }
    expect(searchPlaces).not.toHaveBeenCalled();
    typeLocationName(composeForm, "geis");
    typeLocationName(composeForm, "geise");
    expect(searchPlaces).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(searchPlaces).toHaveBeenCalledTimes(1);
    expect(searchPlaces).toHaveBeenCalledWith("geise");
    expect(shownNames(composeForm)).toEqual(["Geisel Library", "Sun God"]);
    expect(
      composeForm.elements.locationName.getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("fills the form when a place is clicked, and closes the list", async () => {
    const onPlacePicked = vi.fn();
    const composeForm = wiredComposeForm(
      async () => [GEISEL_LIBRARY, SUN_GOD_STATUE],
      onPlacePicked,
    );
    typeLocationName(composeForm, "geisel");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    suggestionListOf(composeForm).querySelector("li").click();
    expect(onPlacePicked).toHaveBeenCalledWith(GEISEL_LIBRARY);
    expect(composeForm.elements.locationName.value).toBe("Geisel Library");
    expect(composeForm.elements.lat.value).toBe("32.881139");
    expect(composeForm.elements.address.value).toBe("9500 Gilman Drive");
    expect(shownNames(composeForm)).toEqual([]);
  });

  it("picks the highlighted place with the arrow keys and Enter", async () => {
    const composeForm = wiredComposeForm(async () => [
      GEISEL_LIBRARY,
      SUN_GOD_STATUE,
    ]);
    typeLocationName(composeForm, "campus");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    pressKey(composeForm, "ArrowDown");
    pressKey(composeForm, "ArrowDown");
    expect(pressKey(composeForm, "Enter").defaultPrevented).toBe(true);
    expect(composeForm.elements.locationName.value).toBe("Sun God");
    expect(composeForm.elements.lng.value).toBe("-117.240500");
  });

  it("closes the list on Escape without closing the compose dialog", async () => {
    const composeForm = wiredComposeForm(async () => [GEISEL_LIBRARY]);
    const dialogKeyListener = vi.fn();
    document.body.addEventListener("keydown", dialogKeyListener);
    typeLocationName(composeForm, "geisel");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(pressKey(composeForm, "Escape").defaultPrevented).toBe(true);
    expect(shownNames(composeForm)).toEqual([]);
    expect(dialogKeyListener).not.toHaveBeenCalled();
    pressKey(composeForm, "Escape");
    expect(dialogKeyListener).toHaveBeenCalledTimes(1);
    document.body.removeEventListener("keydown", dialogKeyListener);
  });

  it("closes when the host leaves the box, and reopens without searching again", async () => {
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY]);
    const composeForm = wiredComposeForm(searchPlaces);
    typeLocationName(composeForm, "geisel");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    composeForm.elements.locationName.blur();
    expect(shownNames(composeForm)).toEqual([]);
    composeForm.elements.locationName.focus();
    expect(shownNames(composeForm)).toEqual(["Geisel Library"]);
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(searchPlaces).toHaveBeenCalledTimes(1);
  });

  it("searches for an edited event's place name when the box is focused", async () => {
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY]);
    const composeForm = attachedComposeForm({
      location: { name: "Geisel Library" },
    });
    wirePlaceSuggestions({ form: composeForm, searchPlaces });
    expect(searchPlaces).not.toHaveBeenCalled();
    composeForm.elements.locationName.focus();
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(searchPlaces).toHaveBeenCalledWith("Geisel Library");
    expect(shownNames(composeForm)).toEqual(["Geisel Library"]);
  });

  it("empties the list when the text gets too short, ignoring a late answer", async () => {
    let answerSearch;
    const searchPlaces = vi.fn(
      () =>
        new Promise((resolve) => {
          answerSearch = resolve;
        }),
    );
    const composeForm = wiredComposeForm(searchPlaces);
    typeLocationName(composeForm, "geis");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    typeLocationName(composeForm, "gei");
    answerSearch([GEISEL_LIBRARY]);
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(shownNames(composeForm)).toEqual([]);
    expect(suggestionListOf(composeForm).children).toHaveLength(0);
    typeLocationName(composeForm, "geis");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(searchPlaces).toHaveBeenCalledTimes(2);
  });

  it("replaces an earlier pick's address when another place is picked", async () => {
    const composeForm = wiredComposeForm(async () => [
      GEISEL_LIBRARY,
      SUN_GOD_STATUE,
    ]);
    typeLocationName(composeForm, "campus");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    suggestionListOf(composeForm).children[0].click();
    typeLocationName(composeForm, "campus places");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    suggestionListOf(composeForm).children[1].click();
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
    suggestionListOf(composeForm).remove();
    const searchPlaces = vi.fn(async () => [GEISEL_LIBRARY]);
    wirePlaceSuggestions({ form: composeForm, searchPlaces });
    typeLocationName(composeForm, "geisel");
    await vi.advanceTimersByTimeAsync(PLACE_SEARCH_DELAY_MS);
    expect(searchPlaces).not.toHaveBeenCalled();
  });
});
