/**
 * Connections between the app's modules: each module is subscribed to the signals it
 * reacts to (src/signal.js), and every view is redrawn when the state changes. app.js
 * calls connectSignals once every module exists.
 *
 * Who reacts to what:
 *   - session (login, logout, expired session): the subscriptions are cleared or
 *     reloaded, the account header and the event list redrawn (edit rights change);
 *   - notificationReceived: the listed event is updated, and the detail pane refreshed
 *     when it shows that event;
 *   - eventSaved: the event is shown at once (showSavedEvent), before it is indexed;
 *   - eventDeleted: the event is removed, and the detail pane closed when it showed it;
 *   - groupCreated: the new group's page opens at once (showCreatedGroup), before it is
 *     indexed;
 *   - the browser going offline or coming back online (#30): the state's `online` field
 *     follows it (the offline banner, the actions held back); back online, the events
 *     and the open event reload when they were a saved copy or failed, and the live
 *     notifications reconnect.
 * @module appConnections
 */
import { watchConnectivity } from "./connectivity.js";
import { pendingEventView, upsertEvent } from "./events/eventList.js";
import { runInBackground } from "./util.js";
import { createdGroupView } from "./views/group/deferredGroupPageView.js";

/**
 * Wait before re-fetching after a write, so Jetstream has had time to deliver the new
 * record to the AppView (our backend) and it can be listed.
 */
export const INDEXER_RECONCILE_DELAY_MS = 1500;

/** Toasts after the compose form saved or deleted an event. */
export const EVENT_POSTED_MESSAGE = "Event posted.";
export const EVENT_SAVED_MESSAGE = "Event saved.";
export const EVENT_DELETED_MESSAGE = "Event deleted.";

/**
 * Toast after the group form created a group (#17).
 * @param {string} groupName - the new group's name
 * @returns {string} - e.g. "Created group “UCSD Hiking Club”."
 */
export const groupCreatedMessage = (groupName) =>
  `Created group “${groupName}”.`;

/**
 * Reload the listed events and facets, and the event open in the detail pane, once
 * the AppView has had time to index a write.
 * @param {import('./app.js').BuiltApp} app - the services and the detail pane
 * @returns {void}
 */
function reconcileWithIndexer({ services, detail }) {
  const { events } = services;
  runInBackground(events.loadEvents(), "Reloading events");
  runInBackground(events.loadFacets(), "Reloading tags and groups");
  if (detail.currentUri)
    runInBackground(detail.open(detail.currentUri), "Refreshing the event");
}

/**
 * Show a just-saved event right away (optimistic UI, #8): it is already in the host's
 * account, so list and open it now; a reload after INDEXER_RECONCILE_DELAY_MS swaps in
 * the AppView's copy once Jetstream has delivered it.
 * @param {{uri: string, cid?: string, record: object, isNew: boolean}} savedEvent -
 *   what the compose form wrote
 * @param {import('./app.js').BuiltApp} app - the services and the detail pane
 * @returns {void}
 */
export function showSavedEvent(savedEvent, app) {
  const { store, toast, router, writers, events } = app.services;
  const pendingEvent = pendingEventView(
    savedEvent,
    writers.current(),
    Date.now(),
    events.findEvent(savedEvent.uri),
  );
  store.set({ events: upsertEvent(store.get().events, pendingEvent) });
  toast(savedEvent.isNew ? EVENT_POSTED_MESSAGE : EVENT_SAVED_MESSAGE);
  router.openEvent(pendingEvent.uri);
  setTimeout(() => reconcileWithIndexer(app), INDEXER_RECONCILE_DELAY_MS);
}

/**
 * Show a just-created group right away (#17): open its page from what was written, then,
 * after INDEXER_RECONCILE_DELAY_MS, reload the group choices of the filter bar and the
 * group's page from the AppView, which has indexed it by then.
 * @param {{uri: string, cid?: string, record: object}} createdGroup - what the group
 *   form wrote
 * @param {import('./app.js').BuiltApp} app - the services and the group page
 * @returns {void}
 */
export function showCreatedGroup(createdGroup, { services, groupPage }) {
  const { toast, router, writers, events } = services;
  const writer = writers.current();
  if (writer)
    groupPage.rememberCreatedGroup(createdGroupView(createdGroup, writer));
  toast(groupCreatedMessage(createdGroup.record.name));
  router.openGroup(createdGroup.uri);
  setTimeout(() => {
    runInBackground(events.loadFacets(), "Reloading tags and groups");
    if (groupPage.currentUri === createdGroup.uri)
      runInBackground(groupPage.open(createdGroup.uri), "Refreshing the group");
  }, INDEXER_RECONCILE_DELAY_MS);
}

/**
 * A login, logout or expired session: clear the subscriptions on logout, redraw the
 * header and the list, and reload the subscriptions after a login.
 * @param {import('./app.js').BuiltApp} app - the app
 * @param {{loggedIn: boolean}} sessionChange - whether someone is logged in now
 * @returns {Promise<void>|undefined} - the subscriptions reload, after a login
 */
export function handleSessionChange(app, { loggedIn }) {
  const { subscriptionServices, header, render } = app;
  if (!loggedIn) subscriptionServices.subscriptions.clear();
  header.render();
  render(); // edit rights may have changed
  if (loggedIn) return subscriptionServices.subscribing.reload();
  return undefined;
}

/**
 * A live notification about a subscribed event: update the listed event, and refresh
 * the detail pane when it shows that event.
 * @param {import('./app.js').BuiltApp} app - the app
 * @param {{eventUri: string}} notification - the notification
 * @returns {Promise<void>|void} - the listed event's update
 */
export function handleNotification({ services, detail }, notification) {
  if (detail.currentUri === notification.eventUri)
    runInBackground(
      detail.open(notification.eventUri),
      "Refreshing the updated event",
    );
  return services.events.applyNotification(notification);
}

/**
 * The compose form deleted an event: remove it, and leave its detail pane.
 * @param {import('./app.js').BuiltApp} app - the app
 * @param {string} deletedUri - the deleted event's AT URI
 * @returns {void}
 */
export function handleEventDeleted({ services, detail }, deletedUri) {
  services.toast(EVENT_DELETED_MESSAGE);
  services.events.removeEvent(deletedUri);
  if (detail.currentUri === deletedUri) services.router.home();
}

/**
 * The browser is back online: reload events that were a saved copy or failed, fetch the
 * open event afresh (it may be a saved copy too), and reconnect the live notifications.
 * @param {import('./app.js').BuiltApp} app - the app
 * @returns {void}
 */
export function handleBackOnline({ services, subscriptionServices, detail }) {
  const { stale, error } = services.store.get();
  if (stale || error)
    runInBackground(services.events.loadEvents(), "Reloading events");
  if (detail?.currentUri)
    runInBackground(detail.open(detail.currentUri), "Refreshing the event");
  subscriptionServices.notifications.reconnectNow();
}

/**
 * The browser went offline or came back online (#30): record it in the state (which
 * shows or hides the offline banner), and catch up once back online.
 * @param {import('./app.js').BuiltApp} app - the app
 * @param {boolean} online - whether the browser has a connection now
 * @returns {void}
 */
export function handleConnectivityChange(app, online) {
  app.services.store.set({ online });
  if (online) handleBackOnline(app);
}

/**
 * Subscribe each module to the signals it reacts to, and redraw on every state change.
 * @param {import('./app.js').BuiltApp} app - everything built so far
 * @param {{eventTarget?: EventTarget}} [options] - where "online" and "offline" are
 *   fired (the window; tests pass their own)
 * @returns {void}
 */
export function connectSignals(app, { eventTarget = globalThis.window } = {}) {
  const { signals, store } = app.services;
  signals.session.subscribe((sessionChange) =>
    handleSessionChange(app, sessionChange),
  );
  signals.notificationReceived.subscribe((notification) =>
    handleNotification(app, notification),
  );
  signals.eventSaved.subscribe((savedEvent) => showSavedEvent(savedEvent, app));
  signals.eventDeleted.subscribe((deletedUri) =>
    handleEventDeleted(app, deletedUri),
  );
  signals.groupCreated.subscribe((createdGroup) =>
    showCreatedGroup(createdGroup, app),
  );
  store.subscribe(() => app.render());
  watchConnectivity((online) => handleConnectivityChange(app, online), {
    eventTarget,
  });
}
