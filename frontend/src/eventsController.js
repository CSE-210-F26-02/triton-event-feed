/**
 * Loads, filters and updates the events the app lists, keeping the store in sync.
 *
 * Everything about *which* events are shown lives here: fetching pages from our backend
 * (the AppView), the filter bar's choices, "near me" sorting, the date filter, and
 * applying live notifications (an event was edited, cancelled or expired). Views only
 * read the store and call these functions; they never call the API for the list.
 * @module eventsController
 */
import {
  buildEventQuery,
  filterEventsByDate,
  sortByDistance,
} from "./filters.js";
import {
  dedupeEvents,
  keepPending,
  removeEvent,
  replaceEvent,
} from "./eventList.js";
import { runInBackground } from "./util.js";

/** Shown in the list when events cannot be loaded. */
export const OFFLINE_NO_EVENTS_MESSAGE =
  "You're offline and no saved events are available yet.";
export const LOAD_EVENTS_FAILED_MESSAGE =
  "Could not load events. Please try again.";

/** Filters whose change needs a new request (the others only re-sort or re-filter). */
const SERVER_SIDE_FILTER_KEYS = ["tags", "group", "searchText", "sort"];

/** Notification kinds after which the event is gone from the index. */
const REMOVED_NOTIFICATION_KINDS = new Set(["deleted", "expired"]);
const UPDATED_NOTIFICATION_KIND = "updated";

/**
 * @typedef {object} EventsContext
 * @property {ReturnType<typeof import('./api.js').createApi>} api - the AppView client
 * @property {import('./store.js').Store<object>} store - the app state
 * @property {ReturnType<typeof import('./geo.js').createGeo>} geo - the user's location
 * @property {(message: string, options?: {kind?: string}) => void} toast - shows a message
 * @property {{latest: number}} loadSequence - numbers each load, so only the newest
 *   one writes its result (an older, slower response is dropped)
 */

/**
 * Fetch one page, or every page when followAllPages() says so (the date filter needs
 * the whole range, because it filters on the client).
 * @param {EventsContext} context - the controller's dependencies
 * @param {{filters: object, cursor: string|null, events: object[],
 *   isCurrent: () => boolean}} start - where to start, and whether this load still counts
 * @returns {Promise<{events: object[], cursor: string|null, stale: boolean,
 *   savedAt: number|null}|null>} - the merged pages, or null when a newer load started
 * @throws {Error} when the API fails or returns the same cursor twice
 */
async function fetchEventPages(context, start) {
  const seenCursors = new Set();
  const page = {
    events: start.events,
    cursor: start.cursor,
    stale: false,
    savedAt: null,
  };
  do {
    const response = await context.api.listEvents(
      buildEventQuery(start.filters, { cursor: page.cursor }),
    );
    if (!start.isCurrent()) return null;
    page.events = dedupeEvents([...page.events, ...response.data.events]);
    page.cursor = response.data.cursor ?? null;
    page.stale ||= response.stale;
    page.savedAt = response.savedAt ?? page.savedAt;
    if (!context.store.get().dateFilter || !page.cursor) break;
    if (seenCursors.has(page.cursor)) throw new Error("Repeated event cursor");
    seenCursors.add(page.cursor);
  } while (page.cursor);
  return page;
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
  const { filters, cursor, events } = store.get();
  store.set({ loading: true, error: null });
  try {
    const page = await fetchEventPages(context, {
      filters,
      cursor: append ? cursor : null,
      events: append ? events : [],
      isCurrent,
    });
    if (!page) return;
    store.set({
      events: append
        ? page.events
        : keepPending(page.events, store.get().events),
      cursor: page.cursor,
      stale: page.stale,
      savedAt: page.savedAt,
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
 * The listed events after the date filter, nearest first when "near me" is on.
 * @param {EventsContext} context - the controller's dependencies
 * @returns {object[]} - the events to show
 */
function visibleEvents({ store, geo }) {
  const { events, filters, dateFilter } = store.get();
  const matching = filterEventsByDate(events, dateFilter);
  return filters.nearMe && geo.position
    ? sortByDistance(matching, geo.position)
    : matching;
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
 *   geo: EventsContext['geo'], toast: EventsContext['toast']}} dependencies - the
 *   services it reads from and writes to
 * @returns {{loadEvents(options?: {append?: boolean}): Promise<void>,
 *   loadFacets(): Promise<void>, changeFilters(patch: object): Promise<void>,
 *   visibleEvents(): object[], findEvent(uri: string): object|null,
 *   applyNotification(notification: object): Promise<void>,
 *   removeEvent(uri: string): void}} - the controller
 */
export function createEventsController({ api, store, geo, toast }) {
  const context = { api, store, geo, toast, loadSequence: { latest: 0 } };
  return {
    loadEvents: (options) => loadEvents(context, options),
    loadFacets: () => loadFacets(context),
    changeFilters: (patch) => changeFilters(context, patch),
    visibleEvents: () => visibleEvents(context),
    findEvent: (uri) =>
      store.get().events.find((event) => event.uri === uri) ?? null,
    applyNotification: (notification) =>
      applyNotification(context, notification),
    removeEvent: (uri) =>
      store.set({ events: removeEvent(store.get().events, uri) }),
  };
}
