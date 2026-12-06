/**
 * src/events/searchChoice.js and searchSuggestions.js (#13): search suggestions for
 * events, clubs and places, and the exact matching of a picked suggestion.
 */
import { describe, expect, it } from "vitest";
import { groupLabel, matchesSearchChoice } from "../src/events/searchChoice.js";
import { searchSuggestions } from "../src/events/searchSuggestions.js";

const GROUP_URI = "at://did:plc:club/app.communitymap.group/triton-eats";
const OTHER_GROUP_URI = "at://did:plc:club/app.communitymap.group/chess-club";

/**
 * An EventView with a name, a group and a place.
 * @param {string} key - the record key
 * @param {{name?: string, groupUri?: string|null, place?: string|null}} [fields] -
 *   what to change
 * @returns {object} - the event
 */
const eventView = (
  key,
  { name = `Event ${key}`, groupUri = GROUP_URI, place = "Price Center" } = {},
) => ({
  uri: `at://did:plc:host/app.communitymap.event/${key}`,
  name,
  group: groupUri ? { uri: groupUri, cid: "bafy" } : undefined,
  location: place ? { name: place } : undefined,
});

describe("matchesSearchChoice", () => {
  const taco = eventView("taco", { place: "Price Center" });
  it("matches every event when nothing is picked", () => {
    expect(matchesSearchChoice(taco, null)).toBe(true);
  });

  it("matches the exact event, club or place", () => {
    expect(
      matchesSearchChoice(taco, { type: "event", value: taco.uri, label: "" }),
    ).toBe(true);
    expect(
      matchesSearchChoice(taco, {
        type: "event",
        value: "at://other",
        label: "",
      }),
    ).toBe(false);
    expect(
      matchesSearchChoice(taco, { type: "club", value: GROUP_URI, label: "" }),
    ).toBe(true);
    expect(
      matchesSearchChoice(taco, {
        type: "club",
        value: OTHER_GROUP_URI,
        label: "",
      }),
    ).toBe(false);
    expect(
      matchesSearchChoice(taco, {
        type: "place",
        value: "price center",
        label: "",
      }),
    ).toBe(true);
    expect(
      matchesSearchChoice(eventView("x", { place: null }), {
        type: "place",
        value: "price center",
        label: "",
      }),
    ).toBe(false);
  });
});

describe("searchSuggestions", () => {
  it("suggests nothing for an empty search", () => {
    expect(searchSuggestions("   ", { events: [eventView("a")] })).toEqual([]);
  });

  it("suggests matching events, then clubs, then places", () => {
    const events = [
      eventView("taco", { name: "Taco Tuesday", place: "Price Center" }),
      eventView("chess", {
        name: "Chess night",
        groupUri: OTHER_GROUP_URI,
        place: "Geisel Library",
      }),
    ];
    const suggestions = searchSuggestions("ta", {
      events,
      groups: [{ value: GROUP_URI, count: 1, label: "Taco Club" }],
    });
    expect(suggestions).toEqual([
      {
        type: "event",
        value: events[0].uri,
        label: "Taco Tuesday",
        context: ["triton-eats", "Price Center"],
      },
      {
        type: "club",
        value: GROUP_URI,
        label: "Taco Club",
        context: ["Club"],
      },
    ]);
  });

  it("finds events by club or place, and offers each place once", () => {
    const events = [
      eventView("a", { name: "Lunch", place: "Price Center" }),
      eventView("b", { name: "Dinner", place: "price center" }),
    ];
    const suggestions = searchSuggestions("PRICE", { events });
    expect(suggestions.filter(({ type }) => type === "event")).toHaveLength(2);
    expect(suggestions.filter(({ type }) => type === "place")).toEqual([
      {
        type: "place",
        value: "price center",
        label: "price center",
        context: ["Place"],
      },
    ]);
  });

  it("offers only the selected group's club, and caps each kind", () => {
    const events = Array.from({ length: 6 }, (_unused, index) =>
      eventView(`e${index}`, {
        name: `Run ${index}`,
        place: `Run field ${index}`,
      }),
    );
    const suggestions = searchSuggestions("run", {
      events,
      groups: [
        { value: OTHER_GROUP_URI, count: 2, label: "Runners" },
        { value: GROUP_URI, count: 6 },
      ],
      currentGroup: GROUP_URI,
    });
    const counts = Object.groupBy(suggestions, ({ type }) => type);
    expect(counts.event).toHaveLength(4);
    expect(counts.club).toBeUndefined();
    expect(counts.place).toHaveLength(3);
  });

  it("labels a group by its record key when /api/groups gives no label", () => {
    expect(groupLabel({ value: GROUP_URI })).toBe("triton-eats");
    expect(groupLabel({ value: GROUP_URI, label: "Triton Eats" })).toBe(
      "Triton Eats",
    );
  });
});
