/**
 * Redraws every view from the store's current state. app.js calls it whenever the
 * state changes; each view decides itself what actually needs updating.
 * @module appRenderer
 */
import { toggleTag } from "./events/eventQuery.js";
import { runInBackground } from "./util.js";
import { markPageConnection } from "./views/connectionRequired.js";

/**
 * @typedef {object} RenderedViews
 * @property {{render(filters: object, options: object): void}} filterBar - the filters
 * @property {{render(dateFilter: object|null): void}} datePicker - the date filter
 * @property {{render(dateFilter: object|null): void}} quickPicks - the quick date
 *   buttons
 * @property {{render(options: object): void}} listView - the event list
 * @property {{show(events: object[]): Promise<void>}} map - the map markers
 * @property {{refreshActions(): void}} detail - the open event's buttons
 * @property {{refresh(): void}} groupPage - the open group's page (#17)
 * @property {{refresh(): Promise<void>}} subscriptionsPage - My subscriptions
 * @property {{render(online: boolean): void}} offlineBanner - the offline banner (#30)
 * @property {{render(enabled: boolean): void}} [mainMapToggle] - shows or disables
 * the main map pane
 */

/**
 * Show whether the browser is offline (#30): the banner, and the page root's
 * data-connection attribute, which dims the buttons that need a connection.
 * @param {RenderedViews["offlineBanner"]} offlineBanner - the offline banner
 * @param {HTMLElement|null|undefined} pageRoot - the <html> element
 * @param {boolean} online - whether the browser has a connection
 * @returns {void}
 */
function renderConnection(offlineBanner, pageRoot, online) {
  offlineBanner.render(online);
  markPageConnection(pageRoot, online);
}

/**
 * Show or disable the main map pane and update its toggle button. The map inside
 * the event detail pane is unaffected.
 * @param {RenderedViews} views - the views to update
 * @param {{mainMapEnabled?: boolean}} state - the current app state
 * @param {object[]} shownEvents - the events to plot when the map is enabled
 * @returns {void} - nothing
 */
function renderMainMap(views, state, shownEvents) {
  const enabled = state.mainMapEnabled !== false;
  views.mainMapToggle?.render(enabled);
  if (enabled)
    runInBackground(views.map.show(shownEvents), "Showing events on the map");
}

/**
 * Create the renderer.
 * @param {{store: import('./store.js').Store<object>,
 *   events: ReturnType<typeof import('./events/eventsController.js').createEventsController>,
 *   views: RenderedViews, openEvent: (uri: string) => void,
 *   openGroup: (groupUri: string) => void,
 *   toggleSubscribe: (event: object) => void,
 *   pageRoot?: HTMLElement|null}} dependencies - the state, the events controller, the
 *   views to draw, what clicking an event, a group or Subscribe does, and the <html>
 *   element (marked online or offline; default: the page's)
 * @returns {() => void} - redraws everything for the current state
 */
export function createAppRenderer({
  store,
  events,
  views,
  openEvent,
  openGroup,
  toggleSubscribe,
  pageRoot = globalThis.document?.documentElement,
}) {
  const changeTag = (tag) =>
    events.changeFilters({ tags: toggleTag(store.get().filters.tags, tag) });
  const render = () => {
    const state = store.get();
    const shownEvents = events.visibleEvents();
    renderConnection(views.offlineBanner, pageRoot, state.online);
    views.filterBar.render(state.filters, {
      tags: state.tags,
      groups: state.groups,
      events: shownEvents,
      nearMeBusy: state.locating,
    });
    views.datePicker.render(state.dateFilter);
    views.quickPicks.render(state.dateFilter);
    views.listView.render({
      events: shownEvents,
      hasMore: Boolean(state.cursor),
      loading: state.loading,
      stale: state.stale,
      savedAt: state.savedAt,
      savedListIncomplete: state.savedListIncomplete,
      offline: !state.online,
      error: state.error,
      activeTags: state.filters.tags,
      subscribed: state.subscribed,
      onOpen: openEvent,
      onOpenGroup: openGroup,
      onTagClick: changeTag,
      onToggleSubscribe: toggleSubscribe,
      sort: state.filters.sort,
    });
    renderMainMap(views, state, shownEvents);
    views.detail.refreshActions();
    views.groupPage.refresh();
    runInBackground(
      views.subscriptionsPage.refresh(),
      "Refreshing My subscriptions",
    );
  };
  return render;
}
