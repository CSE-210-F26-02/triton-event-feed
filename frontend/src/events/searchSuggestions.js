/**
 * Search suggestions (#13): the events, clubs (groups) and places that match what the
 * user typed. Loaded the first time the user types in the search box
 * (views/searchField.js), so it stays out of the page's first download.
 * @module events/searchSuggestions
 */
import { describeGroup } from "../lexicon/eventView.js";
import { groupLabel, placeName } from "./searchChoice.js";

/**
 * One suggestion in the list under the search box: a SearchChoice plus the grey words
 * shown after its label (an event's club and place, or "Club" / "Place").
 * @typedef {import('./searchChoice.js').SearchChoice & {context: string[]}}
 *   SearchSuggestion
 */

/** How many suggestions of each kind are shown at most. */
const MAX_SUGGESTIONS = Object.freeze({ event: 4, club: 3, place: 3 });

/**
 * Suggestions for the events that match the typed text.
 * @param {object[]} matchingEvents - the events whose name, club or place matches
 * @returns {SearchSuggestion[]} - one suggestion per event, at most MAX_SUGGESTIONS.event
 */
const eventSuggestions = (matchingEvents) =>
  matchingEvents.slice(0, MAX_SUGGESTIONS.event).map((event) => ({
    type: "event",
    value: event.uri,
    label: event.name,
    context: [describeGroup(event.group)?.label, placeName(event)].filter(
      Boolean,
    ),
  }));

/**
 * The clubs to choose from: the groups /api/groups lists (only the selected one when
 * the group filter is set), plus the groups of the matching events.
 * @param {object[]} matchingEvents - the events that match the typed text
 * @param {{value: string, label?: string}[]} groups - /api/groups entries
 * @param {string} currentGroup - the group filter, or "" for all groups
 * @returns {Map<string, string>} - group AT URI → name
 */
function clubsToSuggest(matchingEvents, groups, currentGroup) {
  const clubs = new Map(
    groups
      .filter(({ value }) => !currentGroup || value === currentGroup)
      .map((groupFacet) => [groupFacet.value, groupLabel(groupFacet)]),
  );
  for (const event of matchingEvents) {
    const group = describeGroup(event.group);
    if (group && !clubs.has(group.uri)) clubs.set(group.uri, group.label);
  }
  return clubs;
}

/**
 * Suggestions for the clubs whose name matches the typed text.
 * @param {Map<string, string>} clubs - from clubsToSuggest
 * @param {(text: string) => boolean} matches - whether a text contains the typed text
 * @returns {SearchSuggestion[]} - at most MAX_SUGGESTIONS.club
 */
const clubSuggestions = (clubs, matches) =>
  [...clubs]
    .filter(([, label]) => matches(label))
    .slice(0, MAX_SUGGESTIONS.club)
    .map(([value, label]) => ({
      type: "club",
      value,
      label,
      context: ["Club"],
    }));

/**
 * Suggestions for the places whose name matches the typed text (each place once).
 * @param {object[]} matchingEvents - the events that match the typed text
 * @param {(text: string) => boolean} matches - whether a text contains the typed text
 * @returns {SearchSuggestion[]} - at most MAX_SUGGESTIONS.place
 */
function placeSuggestions(matchingEvents, matches) {
  const places = new Map();
  for (const event of matchingEvents) {
    const place = placeName(event);
    if (place && matches(place)) places.set(place.toLowerCase(), place);
  }
  return [...places].slice(0, MAX_SUGGESTIONS.place).map(([value, label]) => ({
    type: "place",
    value,
    label,
    context: ["Place"],
  }));
}

/**
 * The suggestions for what the user typed: events first, then clubs, then places.
 * @param {string} searchText - what is in the search box
 * @param {{events?: object[], groups?: {value: string, label?: string}[],
 *   currentGroup?: string}} choices - the listed events, the /api/groups entries, and
 *   the group filter
 * @returns {SearchSuggestion[]} - the suggestions (none for an empty search)
 */
export function searchSuggestions(
  searchText,
  { events = [], groups = [], currentGroup = "" } = {},
) {
  const query = searchText.trim().toLowerCase();
  if (!query) return [];
  const matches = (text) =>
    typeof text === "string" && text.toLowerCase().includes(query);
  const matchingEvents = events.filter(
    (event) =>
      matches(event.name) ||
      matches(describeGroup(event.group)?.label) ||
      matches(placeName(event)),
  );
  return [
    ...eventSuggestions(matchingEvents),
    ...clubSuggestions(
      clubsToSuggest(matchingEvents, groups, currentGroup),
      matches,
    ),
    ...placeSuggestions(matchingEvents, matches),
  ];
}
