/**
 * Shows the right pane for the current route: the map (list route), one event's detail
 * pane, a group's page (#17), or My subscriptions. Only one of them is visible at a
 * time.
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
const PANE_SELECTORS = Object.freeze({
  list: "#panel-map",
  event: "#panel-detail",
  group: "#panel-group",
  subscriptions: "#panel-subscriptions",
});

/**
 * Show the pane for one view and hide the others.
 * @param {Document} pageDocument - the page
 * @param {"list"|"event"|"group"|"subscriptions"} view - the view to show
 * @returns {void}
 */
function showPane(pageDocument, view) {
  pageDocument.querySelector(LAYOUT_SELECTOR).dataset.view = LAYOUT_VIEW[view];
  for (const [paneView, selector] of Object.entries(PANE_SELECTORS))
    pageDocument.querySelector(selector).hidden = paneView !== view;
}

/**
 * Create the route layout.
 * @param {{detail: {open(uri: string|null): Promise<void>, close(): void},
 *   groupPage: {open(uri: string|null): Promise<void>, close(): void},
 *   subscriptionsPage: {open(): Promise<void>, close(): void},
 *   onListShown: () => void, pageDocument?: Document}} dependencies - the three panes
 *   that load content when shown, and what to do when the map becomes visible again
 *   (redraw, so Leaflet re-measures its container)
 * @returns {{apply(route: import('./router.js').Route): void}} - apply shows a route
 */
export function createRouteLayout({
  detail,
  groupPage,
  subscriptionsPage,
  onListShown,
  pageDocument = globalThis.document,
}) {
  return {
    apply(route) {
      const view = LAYOUT_VIEW[route?.view] ? route.view : "list";
      showPane(pageDocument, view);
      if (view === "event")
        runInBackground(detail.open(route.uri), "Opening the event");
      else detail.close();
      if (view === "group")
        runInBackground(groupPage.open(route.uri), "Opening the group");
      else groupPage.close();
      if (view === "subscriptions")
        runInBackground(subscriptionsPage.open(), "Opening My subscriptions");
      else subscriptionsPage.close();
      if (view === "list") onListShown();
    },
  };
}
