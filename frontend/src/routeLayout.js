/**
 * Shows the right panes for the current route. The list route shows the event list and
 * the map; an event's route shows its details in the list's place, beside the map
 * (#13); a group's page (#17) and My subscriptions take the map's place.
 * Leaving the list keeps its scroll position, and coming back restores it, with focus
 * on the card of the event that was open.
 * @module routeLayout
 */
import { runInBackground } from "./util.js";

/** `.events-layout[data-view]` per route view (CSS uses it for the mobile layout). */
export const LAYOUT_VIEW = Object.freeze({
  list: "map",
  event: "detail",
  group: "group",
  subscriptions: "subscriptions",
});

/** The page elements this module shows and hides. */
const LAYOUT_SELECTOR = ".events-layout";
const LIST_SELECTOR = "#list";
const EVENTS_HEADING_SELECTOR = "#events-heading";

/** The panes, and the views each one shows in. */
const PANE_VIEWS = Object.freeze({
  [LIST_SELECTOR]: ["list", "group", "subscriptions"],
  "#panel-detail": ["event"],
  "#panel-map": ["list", "event"],
  "#panel-group": ["group"],
  "#panel-subscriptions": ["subscriptions"],
});

/**
 * Show the panes of one view and hide the others.
 * @param {Document} pageDocument - the page
 * @param {"list"|"event"|"group"|"subscriptions"} view - the view to show
 * @returns {void}
 */
function showPanes(pageDocument, view) {
  pageDocument.querySelector(LAYOUT_SELECTOR).dataset.view = LAYOUT_VIEW[view];
  for (const [selector, views] of Object.entries(PANE_VIEWS))
    pageDocument.querySelector(selector).hidden = !views.includes(view);
}

/**
 * Put the list back where it was, and focus the card of the event that was open (or
 * the Events heading when that event is not listed).
 * @param {Document} pageDocument - the page
 * @param {number} scrollTop - the list's scroll position when it was left
 * @param {string|null} closedUri - the event that was open, or null
 * @returns {void}
 */
function restoreList(pageDocument, scrollTop, closedUri) {
  const list = pageDocument.querySelector(LIST_SELECTOR);
  list.scrollTop = scrollTop;
  if (!closedUri) return;
  const card = [...list.querySelectorAll(".card[data-uri]")].find(
    (element) => element.dataset.uri === closedUri,
  );
  const target =
    card?.querySelector(".card__title button") ??
    pageDocument.querySelector(EVENTS_HEADING_SELECTOR);
  // The list is back at its place first, so focusing only scrolls when the card is
  // not in view.
  target?.focus();
}

/**
 * Create the route layout.
 * @param {{detail: {open(uri: string|null): Promise<void>, close(): void},
 *   groupPage: {open(uri: string|null): Promise<void>, close(): void},
 *   subscriptionsPage: {open(): Promise<void>, close(): void},
 *   onListShown: (closedUri: string|null) => void,
 *   onEventShown?: (uri: string) => void, pageDocument?: Document}} dependencies - the
 *   three panes that load content when shown; what to do when the list comes back
 *   (redraw, and fly the map back to all the pins when an event was open); and what to
 *   do when an event opens (fly the map to its pin)
 * @returns {{apply(route: import('./router.js').Route): void}} - apply shows a route
 */
export function createRouteLayout({
  detail,
  groupPage,
  subscriptionsPage,
  onListShown,
  onEventShown = () => {},
  pageDocument = globalThis.document,
}) {
  // openedUri: the last event opened since the list was last shown (it may have been
  // left for My subscriptions or a group's page before coming back to the list).
  const shown = { view: null, openedUri: null, listScrollTop: 0 };
  return {
    apply(route) {
      const view = LAYOUT_VIEW[route?.view] ? route.view : "list";
      if (shown.view === "list" && view !== "list")
        shown.listScrollTop =
          pageDocument.querySelector(LIST_SELECTOR).scrollTop;
      const closedUri = view === "list" ? shown.openedUri : null;
      const cameBack = shown.view !== null && shown.view !== "list";
      // Recorded first, so a pane that fails to open cannot leave it out of date.
      if (view === "event") shown.openedUri = route.uri;
      else if (view === "list") shown.openedUri = null;
      shown.view = view;
      showPanes(pageDocument, view);
      if (view === "event") {
        runInBackground(detail.open(route.uri), "Opening the event");
        onEventShown(route.uri);
      } else detail.close();
      if (view === "group")
        runInBackground(groupPage.open(route.uri), "Opening the group");
      else groupPage.close();
      if (view === "subscriptions")
        runInBackground(subscriptionsPage.open(), "Opening My subscriptions");
      else subscriptionsPage.close();
      if (view === "list") {
        onListShown(closedUri);
        if (cameBack) restoreList(pageDocument, shown.listScrollTop, closedUri);
      }
    },
  };
}
