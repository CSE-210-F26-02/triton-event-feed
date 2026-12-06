/**
 * Loads, filters and updates the events the app lists, keeping the store in sync.
 *
 * Everything about *which* events are shown lives here: fetching pages from our backend
 * (the AppView), the filter bar's choices, "near me" sorting, the date filter, and
 * applying live notifications (an event was edited, cancelled or expired). Views only
 * read the store and call these functions; they never call the API for the list.
 * @module events/eventsController
 */
import { eventQueryDateRange, filterEventsByDate } from "./eventDays.js";
import { sortByDistance } from "./eventDistance.js";
import { buildEventQuery } from "./eventQuery.js";
import { matchesSearchChoice } from "./searchChoice.js";
import {
  dedupeEvents,
  keepPending,
  removeEvent,
  replaceEvent,
} from "./eventList.js";
import { runInBackground } from "../util.js";

/** Shown in the list when events cannot be loaded. */
export const OFFLINE_NO_EVENTS_MESSAGE =
  "You're offline and no saved events are available yet.";
export const LOAD_EVENTS_FAILED_MESSAGE =
  "Could not load events. Please try again.";

/** Events per request when the calendar looks up a month (the AppView's maximum). */
const CALENDAR_PAGE_SIZE = 100;

/** Filters whose change needs a new request (the others only re-sort or re-filter). */
const SERVER_SIDE_FILTER_KEYS = [
  "tags",
  "group",
  "searchText",
  "searchChoice",
  "sort",
];

/**
 * Picked search suggestions (#13) the AppView cannot match exactly: the text search
 * also finds other events, so every page is fetched and only the exact matches kept.
 */
const CLIENT_MATCHED_CHOICE_TYPES = new Set(["event", "place"]);

/** Notification kinds after which the event is gone from the index. */
const REMOVED_NOTIFICATION_KINDS = new Set(["deleted", "expired"]);
const UPDATED_NOTIFICATION_KIND = "updated";

/**
 * @typedef {object} EventsContext
 * @property {ReturnType<typeof import('../api.js').createApi>} api - the AppView client
 * @property {import('../store.js').Store<object>} store - the app state
 * @property {ReturnType<typeof import('../geo.js').createGeo>} geo - the user's location
 * @property {(message: string, options?: {kind?: string}) => void} toast - shows a message
 * @property {() => Date} now - the current time (injected for tests)
 * @property {{latest: number}} loadSequence - numbers each load, so only the newest
 *   one writes its result (an older, slower response is dropped)
 */

/**
 * @typedef {object} PageRequest
 * @property {object} filters - the filter bar's state
 * @property {object|null} dateFilter - the applied date selection, or null for none
 * @property {import('./eventQuery.js').EventDateRange|null} dateRange - the time range
 *   the server narrows a date-filtered list to (null: not narrowed)
 * @property {string|null} cursor - the page to start at (null: the first page)
 * @property {object[]} events - the events already listed, which the pages are added to
 * @property {() => boolean} isCurrent - whether this load still counts
 * @property {boolean} [keepSavedPagesWhenOffline] - true when answering from the saved
 *   unfiltered list: a later page that was never saved ends the list early (marked
 *   `incomplete`) instead of failing the whole load
 */

/**
 * @typedef {object} EventPages
 * @property {object[]} events - the merged events of every page fetched
 * @property {string|null} cursor - where the next page starts (null: no more to load)
 * @property {boolean} stale - true when any page was a saved (offline) copy
 * @property {number|null} savedAt - when the saved copy was made (ms since the epoch)
 * @property {boolean} incomplete - true when the saved list had pages that were never
 *   saved, so only the pages before them are listed
 */

/**
 * What a load asks for: the current filters, and where to start.
 * @param {EventsContext} context - the controller's dependencies
 * @param {boolean} append - true for "Load more" (continue after the listed events)
 * @param {() => boolean} isCurrent - whether this load still counts
 * @returns {PageRequest} - the request for fetchEventPages
 */
function pageRequestFor(context, append, isCurrent) {
  const { filters, cursor, events, dateFilter } = context.store.get();
  return {
    filters,
    dateFilter,
    dateRange: eventQueryDateRange(dateFilter, context.now()),
    cursor: append ? cursor : null,
    events: append ? events : [],
    isCurrent,
  };
}

/**
 * Add one API response to the pages fetched so far.
 * @param {EventPages} page - the pages so far (updated in place)
 * @param {{data: {events: object[], cursor?: string|null}, stale?: boolean,
 *   savedAt?: number|null}} response - one page from api.listEvents
 * @param {import('./searchChoice.js').SearchChoice|null|undefined} searchChoice - a
 *   picked search suggestion: only its exact matches are kept
 * @returns {void}
 */
function addResponseToPages(page, response, searchChoice) {
  const matching = response.data.events.filter((event) =>
    matchesSearchChoice(event, searchChoice),
  );
  page.events = dedupeEvents([...page.events, ...matching]);
  page.cursor = response.data.cursor ?? null;
  // A picked event is one event: once it is found there is nothing more to load.
  if (searchChoice?.type === "event" && page.events.length) page.cursor = null;
  page.stale ||= response.stale;
  page.savedAt = response.savedAt ?? page.savedAt;
}

/**
 * Whether a failed page ends the saved list early instead of failing the load: the
 * load answers from the saved unfiltered list, at least one of its pages was saved,
 * and this later page was never saved (the network is unreachable).
 * @param {unknown} error - why the page could not be fetched
 * @param {PageRequest} start - the load the page belongs to
 * @param {number} pagesFetched - how many pages of this load arrived before it
 * @returns {boolean} - true when the pages fetched so far should be listed
 */
function isUnsavedLaterPage(error, start, pagesFetched) {
  return Boolean(
    start.keepSavedPagesWhenOffline && error?.offline && pagesFetched > 0,
  );
}

/**
 * Fetch one page of events for a load.
 * @param {EventsContext} context - the controller's dependencies
 * @param {PageRequest} start - what to ask for
 * @param {string|null} cursor - where the page starts (null: the first page)
 * @returns {Promise<object>} - the api.listEvents response
 */
const fetchEventPage = (context, start, cursor) =>
  context.api.listEvents(
    buildEventQuery(start.filters, { cursor, dateRange: start.dateRange }),
  );

/**
 * Whether a load keeps fetching pages after this one: while a date filter is on (the
 * server narrows the list to the selection's overall time range, and the exact days are
 * filtered on the client), or while a picked event or place is matched on the client.
 * @param {PageRequest} start - the load
 * @param {EventPages} page - the pages so far
 * @returns {boolean} - true when the next page is needed
 */
function needsMorePages(start, page) {
  if (!page.cursor) return false;
  return Boolean(
    start.dateFilter ||
    CLIENT_MATCHED_CHOICE_TYPES.has(start.filters.searchChoice?.type),
  );
}

/**
 * Fetch one page, or every page the filters need (see needsMorePages).
 * @param {EventsContext} context - the controller's dependencies
 * @param {PageRequest} start - what to ask for, where to start, and whether this load
 *   still counts
 * @returns {Promise<EventPages|null>} - the merged pages, or null when a newer load
 *   started
 * @throws {Error} when the API fails (see isUnsavedLaterPage for the exception) or
 *   returns the same cursor twice
 */
async function fetchEventPages(context, start) {
  const seenCursors = new Set();
  const page = {
    events: start.events,
    cursor: start.cursor,
    stale: false,
    savedAt: null,
    incomplete: false,
  };
  let pagesFetched = 0;
  do {
    let response;
    try {
      response = await fetchEventPage(context, start, page.cursor);
    } catch (error) {
      if (!isUnsavedLaterPage(error, start, pagesFetched)) throw error;
      return start.isCurrent()
        ? { ...page, cursor: null, incomplete: true }
        : null;
    }
    if (!start.isCurrent()) return null;
    addResponseToPages(page, response, start.filters.searchChoice);
    pagesFetched += 1;
    if (!needsMorePages(start, page)) break;
    if (seenCursors.has(page.cursor)) throw new Error("Repeated event cursor");
    seenCursors.add(page.cursor);
  } while (page.cursor);
  return page;
}

/**
 * Whether a failed load may be answered from the saved unfiltered list instead: the
 * request was narrowed to a date range and failed because the network is unreachable
 * with nothing saved for that exact URL.
 * @param {unknown} error - why the narrowed load failed
 * @param {PageRequest} pageRequest - the load that failed
 * @returns {boolean} - true when the unfiltered list should be tried
 */
function canFallBackToUnfilteredList(error, pageRequest) {
  return Boolean(error?.offline && pageRequest.dateRange);
}

/**
 * Fetch the pages for a load. Offline, a date-filtered request has a URL that was never
 * saved (its `before`/`after` change with the selection), so when it fails the same
 * filters are asked for without the date range: the service worker or the API cache
 * can answer that from the last unfiltered list (marked stale like any saved answer),
 * and visibleEvents() still keeps only the selected days. Every saved page of that list
 * is followed; when a later page was never saved, the pages before it are listed and
 * marked `incomplete` (the list says more events may appear once back online). Only
 * when not even the first page was saved does the load fail offline.
 * @param {EventsContext} context - the controller's dependencies
 * @param {PageRequest} pageRequest - what to ask for
 * @returns {Promise<EventPages|null>} - the merged pages, or null when a newer load
 *   started
 * @throws {Error} when the API fails and no saved list can answer instead
 */
async function fetchEventPagesWithOfflineFallback(context, pageRequest) {
  try {
    return await fetchEventPages(context, pageRequest);
  } catch (error) {
    if (!canFallBackToUnfilteredList(error, pageRequest)) throw error;
    if (!pageRequest.isCurrent()) return null;
    return fetchEventPages(context, {
      ...pageRequest,
      dateRange: null,
      keepSavedPagesWhenOffline: true,
    });
  }
}

/**
 * Load events for the current filters into the store.
 * @param {EventsContext} context - the controller's dependencies
 * @param {{append?: boolean}} [options] - append: add the next page ("Load more")
 *   instead of replacing the list
 * @returns {Promise<void>} - resolves once the store holds the result or the error
 */
async function loadEvents(context, { append = false } = {}) {
  const { store } = context;
  const thisLoad = ++context.loadSequence.latest;
  const isCurrent = () => thisLoad === context.loadSequence.latest;
  const pageRequest = pageRequestFor(context, append, isCurrent);
  store.set({ loading: true, error: null });
  try {
    const page = await fetchEventPagesWithOfflineFallback(context, pageRequest);
    if (!page) return;
    store.set({
      events: append
        ? page.events
        : keepPending(page.events, store.get().events),
      cursor: page.cursor,
      stale: page.stale,
      savedAt: page.savedAt,
      savedListIncomplete: page.incomplete,
      loading: false,
    });
  } catch (error) {
    if (!isCurrent()) return;
    store.set({
      loading: false,
      error: error.offline
        ? OFFLINE_NO_EVENTS_MESSAGE
        : LOAD_EVENTS_FAILED_MESSAGE,
    });
  }
}

/**
 * Load the tag and group choices for the filter bar (empty when a request fails).
 * @param {EventsContext} context - the controller's dependencies
 * @returns {Promise<void>} - resolves once both lists are in the store
 */
async function loadFacets({ api, store }) {
  const [tags, groups] = await Promise.allSettled([api.tags(), api.groups()]);
  store.set({
    tags: tags.status === "fulfilled" ? tags.value.data : [],
    groups: groups.status === "fulfilled" ? groups.value.data : [],
  });
}

/**
 * Apply a filter change; asks for the user's location first when "near me" is turned on.
 * @param {EventsContext} context - the controller's dependencies
 * @param {object} patch - the filters that changed, e.g. {tags: ["food"]}
 * @returns {Promise<void>} - resolves once the filters are stored (a reload, when
 *   needed, continues in the background)
 */
async function changeFilters(context, patch) {
  const { store, geo, toast } = context;
  const filters = { ...store.get().filters, ...patch };
  // A picked club suggestion and the Group menu both choose a club: a new choice in
  // the menu replaces the picked one (else the list would need both, and be empty).
  if ("group" in patch && filters.searchChoice?.type === "club")
    Object.assign(filters, { searchChoice: null, searchText: "" });
  if (patch.nearMe && !geo.position) {
    store.set({ locating: true });
    try {
      await geo.request();
    } catch (error) {
      toast(error.message, { kind: "error" });
      filters.nearMe = false;
    }
    store.set({ locating: false });
  }
  if (!filters.nearMe) geo.clear();
  store.set({ filters });
  const needsReload = SERVER_SIDE_FILTER_KEYS.some(
    (filterKey) => filterKey in patch,
  );
  if (needsReload) runInBackground(loadEvents(context), "Reloading events");
}

/**
 * The listed events after the date filter and a picked search suggestion, nearest first
 * when "near me" is on.
 * @param {EventsContext} context - the controller's dependencies
 * @returns {object[]} - the events to show
 */
function visibleEvents({ store, geo }) {
  const { events, filters, dateFilter } = store.get();
  const matching = filterEventsByDate(events, dateFilter).filter((event) =>
    matchesSearchChoice(event, filters.searchChoice),
  );
  return filters.nearMe && geo.position
    ? sortByDistance(matching, geo.position)
    : matching;
}

/**
 * The events of one calendar month with the current filters, for the calendar's dots on
 * days with events (#13). Every page is fetched; a repeated cursor ends the list.
 * @param {EventsContext} context - the controller's dependencies
 * @param {string} firstDay - the month's first day, e.g. "2026-12-01"
 * @param {string} nextMonthDay - the next month's first day, e.g. "2027-01-01"
 * @returns {Promise<object[]>} - the month's events that match the filters
 * @throws {Error} when the API fails
 */
async function loadMonthEvents({ api, store, now }, firstDay, nextMonthDay) {
  const { filters } = store.get();
  const month = {
    mode: "range",
    dates: [],
    start: firstDay,
    end: nextMonthDay,
  };
  const dateRange = eventQueryDateRange(month, now());
  const events = [];
  const seenCursors = new Set();
  let cursor = null;
  do {
    seenCursors.add(cursor);
    const { data } = await api.listEvents(
      buildEventQuery(filters, {
        cursor,
        dateRange,
        limit: CALENDAR_PAGE_SIZE,
      }),
    );
    events.push(...data.events);
    cursor = data.cursor ?? null;
  } while (cursor && !seenCursors.has(cursor));
  return events.filter((event) =>
    matchesSearchChoice(event, filters.searchChoice),
  );
}

/**
 * Update the list for a live notification: drop cancelled or expired events, and
 * re-fetch edited ones (the old copy stays when that fails).
 * @param {EventsContext} context - the controller's dependencies
 * @param {{eventUri: string, kind: string}} notification - what happened to which event
 * @returns {Promise<void>} - resolves once the store is updated
 */
async function applyNotification({ api, store }, notification) {
  const { events } = store.get();
  if (REMOVED_NOTIFICATION_KINDS.has(notification.kind)) {
    store.set({ events: removeEvent(events, notification.eventUri) });
    return;
  }
  const isListed = events.some((event) => event.uri === notification.eventUri);
  if (notification.kind !== UPDATED_NOTIFICATION_KIND || !isListed) return;
  try {
    const { data: updatedEvent } = await api.getEvent(notification.eventUri);
    store.set({ events: replaceEvent(store.get().events, updatedEvent) });
  } catch {
    /* keep the old copy */
  }
}

/**
 * Create the events controller.
 * @param {{api: EventsContext['api'], store: EventsContext['store'],
 *   geo: EventsContext['geo'], toast: EventsContext['toast'],
 *   now?: EventsContext['now']}} dependencies - the services it reads from and writes
 *   to, and the clock (the real one by default)
 * @returns {{loadEvents(options?: {append?: boolean}): Promise<void>,
 *   loadFacets(): Promise<void>, changeFilters(patch: object): Promise<void>,
 *   visibleEvents(): object[], findEvent(uri: string): object|null,
 *   loadMonthEvents(firstDay: string, nextMonthDay: string): Promise<object[]>,
 *   applyNotification(notification: object): Promise<void>,
 *   removeEvent(uri: string): void}} - the controller
 */
export function createEventsController({
  api,
  store,
  geo,
  toast,
  now = () => new Date(),
}) {
  const context = { api, store, geo, toast, now, loadSequence: { latest: 0 } };
  return {
    loadEvents: (options) => loadEvents(context, options),
    loadFacets: () => loadFacets(context),
    changeFilters: (patch) => changeFilters(context, patch),
    visibleEvents: () => visibleEvents(context),
    loadMonthEvents: (firstDay, nextMonthDay) =>
      loadMonthEvents(context, firstDay, nextMonthDay),
    findEvent: (uri) =>
      store.get().events.find((event) => event.uri === uri) ?? null,
    applyNotification: (notification) =>
      applyNotification(context, notification),
    removeEvent: (uri) =>
      store.set({ events: removeEvent(store.get().events, uri) }),
  };
}
