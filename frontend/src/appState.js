/**
 * The app's state: the one object the store (src/store.js) holds, field by field.
 *
 * Every view is drawn from this state (appRenderer.js), so to find out why something
 * on screen changed, look up its field below: each one names the module that writes
 * it. Writes go through the store's `set`, which shallow-merges a patch and redraws.
 * @module appState
 */
import { EMPTY_FILTERS } from "./events/eventQuery.js";

/**
 * @typedef {object} AppState
 * @property {object|null} config - the server config (GET /api/config: dev mode, the
 *   notifications service); written by appStartup.js (loadServerConfig)
 * @property {import('./events/eventQuery.js').FilterState} filters - the filter bar's
 *   choices; written by events/eventsController.js (changeFilters)
 * @property {object[]} events - the listed EventViews; written by
 *   events/eventsController.js (loading, notifications, deletes) and appConnections.js
 *   (showSavedEvent: the optimistic copy of a just-saved event)
 * @property {string|null} cursor - where the next page of events starts, or null on the
 *   last page; written by events/eventsController.js
 * @property {boolean} loading - true while a page of events loads; written by
 *   events/eventsController.js
 * @property {boolean} stale - true when the events shown are a saved (offline) copy;
 *   written by events/eventsController.js
 * @property {number|null} savedAt - when that saved copy was made (ms since the epoch);
 *   written by events/eventsController.js
 * @property {boolean} savedListIncomplete - true when, offline, only some pages of the
 *   saved list were available, so more events may appear once back online; written by
 *   events/eventsController.js
 * @property {string|null} error - why the events could not load, shown in the list;
 *   written by events/eventsController.js
 * @property {string[]} tags - the tag choices of the filter bar; written by
 *   events/eventsController.js (loadFacets)
 * @property {string[]} groups - the group choices of the filter bar; written by
 *   events/eventsController.js (loadFacets)
 * @property {Set<string>} subscribed - AT URIs of the events the user subscribed to;
 *   written by app.js (the subscription store's onChange)
 * @property {boolean} locating - true while the browser looks up the user's position
 *   for "Near me"; written by events/eventsController.js (changeFilters)
 * @property {import('./events/dateSelection.js').DateSelection|null} dateFilter - the
 *   applied date filter, or null for every date; written by app.js (the date filter's
 *   onChange)
 * @property {boolean} online - false while the browser reports being offline (#30: the
 *   offline banner, and the actions that need a connection are held back); written by
 *   appServices.js (at start) and appConnections.js (when it changes)
 * @property {boolean} mainMapEnabled - false when the user hid/disabled the main map
 *   pane (does not affect the map inside the event detail pane); written by app.js
 */

/**
 * The store's starting state: nothing loaded yet, every filter at its default.
 * @param {{online?: boolean}} [startingConditions] - online: whether the browser has a
 *   connection as the app starts (default true)
 * @returns {AppState} - a new state object (each call returns fresh arrays and sets)
 */
export const createInitialAppState = ({ online = true } = {}) => ({
  config: null,
  filters: { ...EMPTY_FILTERS },
  events: [],
  cursor: null,
  loading: false,
  stale: false,
  savedAt: null,
  savedListIncomplete: false,
  error: null,
  tags: [],
  groups: [],
  subscribed: new Set(),
  locating: false,
  dateFilter: null,
  online: online !== false,
  mainMapEnabled: true,
});
