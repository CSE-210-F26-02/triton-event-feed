/**
 * Picked search suggestions (#13). While the user types in the search box, it suggests
 * matching events, clubs (groups) and places (events/searchSuggestions.js, loaded on
 * first use). Picking one makes the search exact: an event shows only that event, a
 * club only that group's events, a place only the events held there. Pure functions;
 * the search box is views/searchField.js.
 * @module events/searchChoice
 */

/**
 * A suggestion the user picked: what kind of thing it is, the value events are matched
 * by (an event's AT URI, a group's AT URI, or a lower-case place name), and the text
 * shown in the search box.
 * @typedef {{type: "event"|"club"|"place", value: string, label: string}} SearchChoice
 */

/** Separator before an AT URI's last part, its record key. */
const URI_PATH_SEPARATOR = "/";

/**
 * The name of an event's place, if it has one.
 * @param {object} event - an EventView
 * @returns {string|null} - the place name
 */
export const placeName = (event) =>
  typeof event?.location?.name === "string" && event.location.name
    ? event.location.name
    : null;

/**
 * Whether an event matches a picked suggestion (no suggestion: every event does).
 * @param {object} event - an EventView
 * @param {SearchChoice|null|undefined} choice - the picked suggestion
 * @returns {boolean} - true when the event should be listed
 */
export function matchesSearchChoice(event, choice) {
  if (!choice) return true;
  if (choice.type === "event") return event.uri === choice.value;
  if (choice.type === "club") return event.group?.uri === choice.value;
  return placeName(event)?.toLowerCase() === choice.value;
}

/**
 * The name shown for a group: the label /api/groups gives, else the last part of the
 * group record's address (its record key, the label until group records exist, #17).
 * @param {{value: string, label?: string}} groupFacet - one /api/groups entry
 * @returns {string} - the name to show
 */
export const groupLabel = (groupFacet) =>
  groupFacet.label || groupFacet.value.split(URI_PATH_SEPARATOR).pop();
