/**
 * Redraws every view from the store's current state. app.js calls it whenever the
 * state changes; each view decides itself what actually needs updating.
 * @module appRenderer
 */
import { toggleTag } from "./events/eventQuery.js";
import { runInBackground } from "./util.js";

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
 */

/**
 * Create the renderer.
 * @param {{store: import('./store.js').Store<object>,
 *   events: ReturnType<typeof import('./events/eventsController.js').createEventsController>,
 *   views: RenderedViews, openEvent: (uri: string) => void,
 *   openGroup: (groupUri: string) => void,
 *   toggleSubscribe: (event: object) => void}} dependencies - the state, the events
 *   controller, the views to draw, and what clicking an event, a group or Subscribe
 *   does
 * @returns {() => void} - redraws everything for the current state
 */
export function createAppRenderer({
  store,
  events,
  views,
  openEvent,
  openGroup,
  toggleSubscribe,
}) {
  const changeTag = (tag) =>
    events.changeFilters({ tags: toggleTag(store.get().filters.tags, tag) });
  const render = () => {
    const state = store.get();
    const shownEvents = events.visibleEvents();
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
      error: state.error,
      activeTags: state.filters.tags,
      subscribed: state.subscribed,
      onOpen: openEvent,
      onOpenGroup: openGroup,
      onTagClick: changeTag,
      onToggleSubscribe: toggleSubscribe,
      sort: state.filters.sort,
    });
    runInBackground(views.map.show(shownEvents), "Showing events on the map");
    views.detail.refreshActions();
    views.groupPage.refresh();
    runInBackground(
      views.subscriptionsPage.refresh(),
      "Refreshing My subscriptions",
    );
  };
  return render;
}
