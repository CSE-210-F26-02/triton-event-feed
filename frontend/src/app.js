/**
 * Application entry point and composition root: the only module that knows every
 * other one. It builds the services and views, connects them, and starts the app.
 *
 * Everything is built in dependency order, so nothing is used before it exists:
 *
 * 1. services (appServices.js): API client, store, router, login methods, events
 *    controller, signals;
 * 2. the login dialog and the subscription services (which may ask for a login);
 * 3. the views (panes, dialogs, filters, list, map, account header);
 * 4. connections between them (appConnections.js). Modules that react to each other's
 *    actions (the compose form and the detail pane, a login and the subscriptions) do
 *    so through signals (src/signal.js), subscribed once both sides exist; the router
 *    is given its route handler only after the panes it shows are built;
 * 5. the startup sequence (appStartup.js).
 *
 * The logic itself lives in the modules: what to list (events/eventsController.js), who may
 * write (records/writers.js), how to draw (appRenderer.js, routeLayout.js, views/), logins
 * (login/), subscriptions (subscriptions/). The state every view is drawn from, and who
 * writes each of its fields, is described in appState.js.
 *
 * Features the first screen does not need are loaded on first use, so the page's first
 * download stays small: the login code (DeferredLoginMethods), the login dialog
 * (login/loginDialogOpener.js), the compose form (createDeferredView), the event detail
 * pane (views/detail/deferredDetailView.js), and the lexicon validator (loaded by the
 * views that check records). Startup draws the page and loads events first, then
 * restores a saved login, but only if the browser holds a trace of one
 * (login/savedLoginHints.js); a logged-out visitor loads the login code only on
 * opening the login dialog.
 *
 * Offline (#30), the saved events stay readable, while every action that writes over
 * the network (Create event, New group, Edit, Delete, Subscribe) is wrapped here by the
 * connection guard (connectionGuard.js), which explains instead of starting it.
 * @module app
 */
import { connectSignals } from "./appConnections.js";
import { createAppRenderer } from "./appRenderer.js";
import { createServices } from "./appServices.js";
import { runStartup } from "./appStartup.js";
import { loadConfig, loadMockConfig } from "./config.js";
import { CONNECTION_REQUIRED_ACTIONS } from "./connectionGuard.js";
import {
  VIEW_UNAVAILABLE_MESSAGE,
  createDeferredView,
} from "./deferredView.js";
import { copyCoordinates } from "./events/directions.js";
import {
  readDateSelection,
  writeDateSelection,
} from "./events/dateQuickPicks.js";
import { copyEventLink } from "./events/eventLinks.js";
import { createLoginDialogOpener } from "./login/loginDialogOpener.js";
import { forgetLegacyLoginTokens } from "./login/savedLoginHints.js";
import { mockOptions } from "./mockMode.js";
import { createRouteLayout } from "./routeLayout.js";
import { notificationsTarget, requestServiceAuthToken } from "./serviceAuth.js";
import { configOrReport } from "./startupProblems.js";
import { initializeTheme } from "./theme.js";
import { createNotifications } from "./subscriptions/liveNotifications.js";
import { createSubscriptionController } from "./subscriptions/subscriptionController.js";
import { createSubscriptions } from "./subscriptions/subscriptionStore.js";
import { createLazyLoader, runInBackground } from "./util.js";
import { createAccountHeader } from "./views/accountHeader.js";
import { createDateFilter } from "./views/dateFilter.js";
import { createDateQuickPicks } from "./views/dateQuickPicks.js";
import { createDeferredDetailView } from "./views/detail/deferredDetailView.js";
import { createFilterBar } from "./views/filterBar.js";
import {
  addCreatedGroups,
  createDeferredGroupPageView,
} from "./views/group/deferredGroupPageView.js";
import { createListView } from "./views/list/listView.js";
import { createMapView } from "./views/map/mapView.js";
import { createOfflineBanner } from "./views/offlineBanner.js";
import { createMainMapToggle } from "./views/mainMapToggle.js";

/** Login reason shown when opening My subscriptions while logged out. */
const LOGIN_FOR_SUBSCRIPTIONS_REASON = "Log in to see your subscriptions.";

/** Login reason shown when pressing Create event while nobody can post (#3). */
export const LOGIN_TO_POST_REASON = "Log in to create an event.";

/** Id of the app-password login method: its sessions get the "Dev login" badge. */
const APP_PASSWORD_METHOD_ID = "app-password";

/** The element whose presence means "this is the app page"; main.js starts the app there. */
export const APP_ROOT_SELECTOR = "#list";

/** The page elements the views are drawn in (index.html). */
const VIEW_ROOT_SELECTORS = Object.freeze({
  detail: "#panel-detail",
  group: "#panel-group",
  subscriptions: "#panel-subscriptions",
  filterBar: "#filters",
  dateFilter: "#event-date-filter",
  quickPicks: "#date-quick-picks",
  list: APP_ROOT_SELECTOR,
  map: "#map",
  account: "#account",
  themeToggle: "#theme-toggle",
  offlineBanner: "#offline-banner",
  mapPanel: "#panel-map",
  mapToggle: "#map-toggle",
});

/**
 * @typedef {import('./appServices.js').AppServices} AppServices
 */

/**
 * The login dialog, as the views use it.
 * @typedef {{open(request?: {reason?: string,
 *   onLoggedIn?: () => (void|Promise<void>)}): Promise<void>}} LoginDialog
 */

/**
 * @typedef {object} SubscriptionServices
 * @property {ReturnType<typeof createNotifications>} notifications - the live
 *   notification client
 * @property {ReturnType<typeof createSubscriptions>} subscriptions - the subscription
 *   records in the user's own account
 * @property {ReturnType<typeof createSubscriptionController>} subscribing - what the
 *   Subscribe buttons do
 */

/**
 * @typedef {object} EventPanes
 * @property {{open(event?: object|null): Promise<void>, remove(event: object):
 *   Promise<void>}} compose - the compose form (loaded on first use)
 * @property {ReturnType<typeof createDeferredDetailView>} detail - the event detail
 *   pane (loaded on first use)
 * @property {ReturnType<typeof createDeferredGroupPageView>} groupPage - a group's page
 *   (#17, loaded on first use)
 * @property {{open(): Promise<void>}} groupForm - the "New group" form (loaded on
 *   first use)
 * @property {{open(): Promise<void>, refresh(): Promise<void>, close(): void}}
 *   subscriptionsPage - My subscriptions (loaded the first time it opens)
 */

/**
 * @typedef {object} ListViews
 * @property {ReturnType<typeof createFilterBar>} filterBar - the filters
 * @property {ReturnType<typeof createDateFilter>} datePicker - the date filter
 * @property {ReturnType<typeof createDateQuickPicks>} quickPicks - the quick date
 *   buttons
 * @property {ReturnType<typeof createListView>} listView - the event list
 * @property {ReturnType<typeof createMapView>} map - the map
 */

/**
 * Everything buildApp built: what the connections and the startup sequence use.
 * @typedef {object} BuiltApp
 * @property {AppServices} services - from createServices
 * @property {SubscriptionServices} subscriptionServices - subscriptions and live
 *   notifications
 * @property {EventPanes["compose"]} compose - the compose form
 * @property {EventPanes["detail"]} detail - the event detail pane
 * @property {EventPanes["groupPage"]} groupPage - a group's page
 * @property {EventPanes["subscriptionsPage"]} subscriptionsPage - My subscriptions
 * @property {{render(): void}} header - the account header
 * @property {() => void} render - redraws every view from the state
 * @property {{apply(route: import('./router.js').Route): void}} routeLayout - shows
 *   the pane of a route
 */

/**
 * Find one element of the app page.
 * @param {string} selector - a CSS selector, e.g. "#panel-detail"
 * @returns {Element|null} - the first match
 */
const findElement = (selector) => document.querySelector(selector);

/**
 * Create the login dialog opener, which tells the app about a login through the
 * session signal.
 * @param {AppServices} services - from createServices
 * @returns {LoginDialog} - opens the login dialog
 */
const createLoginDialog = ({ loginMethods, signals, toast }) =>
  createLoginDialogOpener({
    loginMethods,
    onLoggedIn: () => signals.session.emit({ loggedIn: true }),
    onLoadFailed: () => toast(VIEW_UNAVAILABLE_MESSAGE, { kind: "error" }),
  });

/**
 * Create the live notification client for the logged-in account.
 * @param {AppServices} services - from createServices
 * @returns {ReturnType<typeof createNotifications>} - the notification client
 */
function createLiveNotifications({ api, toast, store, signals, loginMethods }) {
  return createNotifications({
    api,
    toast,
    // Proof for the backend that this browser is the subscriber: a token from the
    // logged-in account's own PDS, and only ever for that account's own DID.
    getAuthToken: (subscriberDid) =>
      loginMethods.active?.did === subscriberDid
        ? requestServiceAuthToken(
            loginMethods.active,
            notificationsTarget(store.get().config),
          )
        : Promise.resolve(null),
    onNotification: (notification) =>
      runInBackground(
        signals.notificationReceived.emit(notification),
        "Applying a notification",
      ),
  });
}

/**
 * The Subscribe button logic, holding back subscribing and unsubscribing while offline
 * (#30): every Subscribe and Unsubscribe button goes through these two methods.
 * @param {ReturnType<typeof createSubscriptionController>} subscribing - the logic
 * @param {AppServices["connectionGuard"]} connectionGuard - holds actions back offline
 * @returns {ReturnType<typeof createSubscriptionController>} - the same logic, guarded
 */
const subscribingWhenOnline = (subscribing, { guard }) => ({
  ...subscribing,
  toggle: guard(CONNECTION_REQUIRED_ACTIONS.subscribe, subscribing.toggle),
  unsubscribe: guard(
    CONNECTION_REQUIRED_ACTIONS.subscribe,
    subscribing.unsubscribe,
  ),
});

/**
 * Build the subscription services (#19): the user's subscriptions are records in their
 * own account (on their PDS), and live notifications arrive from our backend.
 * @param {AppServices} services - from createServices
 * @param {LoginDialog} login - the login dialog
 * @returns {SubscriptionServices} - the notification client, the subscription records,
 *   and the Subscribe button logic
 */
function createSubscriptionServices(services, login) {
  const { toast, store, router, loginMethods, writers } = services;
  const notifications = createLiveNotifications(services);
  const subscriptions = createSubscriptions({
    getRepo: writers.accountWriter,
    onChange: (subscribed) => {
      store.set({ subscribed });
      notifications.watch(subscribed.size ? loginMethods.active?.did : null);
    },
  });
  const subscribing = createSubscriptionController({
    subscriptions,
    notifications,
    toast,
    isLoggedIn: () => Boolean(loginMethods.active),
    requestLogin: (request) => login.open(request),
    openEvent: (uri) => router.openEvent(uri),
  });
  return {
    notifications,
    subscriptions,
    subscribing: subscribingWhenOnline(subscribing, services.connectionGuard),
  };
}

/**
 * Build the compose form, loaded the first time it opens.
 * @param {AppServices} services - from createServices
 * @param {EventPanes["groupPage"]} groupPage - knows the groups just created here,
 *   offered before the AppView has indexed them
 * @returns {EventPanes["compose"]} - the compose form's stand-in
 */
function createComposePane({ api, geo, toast, signals, writers }, groupPage) {
  return createDeferredView({
    loadView: async () => {
      const { createComposeView } =
        await import("./views/compose/composeView.js");
      return createComposeView({
        getWriter: writers.current,
        geo,
        listOwnGroups: async (authorDid) =>
          addCreatedGroups(
            (await api.listGroupRecords(authorDid)).data,
            groupPage.createdGroupsBy(authorDid),
          ),
        api,
        toast,
        onSaved: (savedEvent) =>
          runInBackground(
            signals.eventSaved.emit(savedEvent),
            "Showing the event",
          ),
        onDeleted: (uri) =>
          runInBackground(signals.eventDeleted.emit(uri), "Removing the event"),
      });
    },
    methodNames: ["open", "remove"],
    onLoadFailed: () => toast(VIEW_UNAVAILABLE_MESSAGE, { kind: "error" }),
  });
}

/**
 * Build My subscriptions (#19), loaded the first time it opens: the first screen is the
 * event list and map, so the page's code stays out of the first download. Until then
 * there is nothing to refresh or close.
 * @param {AppServices} services - from createServices
 * @param {import('./views/subscriptionsView.js').SubscriptionsViewDependencies}
 *   dependencies - the page's services and callbacks
 * @returns {EventPanes["subscriptionsPage"]} - the page's stand-in
 */
function createSubscriptionsPane({ toast }, dependencies) {
  const root = findElement(VIEW_ROOT_SELECTORS.subscriptions);
  let page = null;
  const loadPage = createLazyLoader(async () => {
    const { createSubscriptionsView } =
      await import("./views/subscriptionsView.js");
    page = createSubscriptionsView(root, dependencies);
    return page;
  });
  return {
    async open() {
      try {
        await (await loadPage()).open();
      } catch (error) {
        toast(VIEW_UNAVAILABLE_MESSAGE, { kind: "error" });
        throw error;
      }
    },
    refresh: async () => page?.refresh(),
    close: () => page?.close(),
  };
}

/**
 * Build the "New group" form (#17), loaded the first time it opens.
 * @param {AppServices} services - from createServices
 * @returns {EventPanes["groupForm"]} - the group form's stand-in
 */
function createGroupFormPane({ toast, signals, writers }) {
  return createDeferredView({
    loadView: async () => {
      const { createGroupFormView } =
        await import("./views/group/groupFormView.js");
      return createGroupFormView({
        getWriter: writers.current,
        onCreated: (createdGroup) =>
          runInBackground(
            signals.groupCreated.emit(createdGroup),
            "Showing the group",
          ),
      });
    },
    methodNames: ["open"],
    onLoadFailed: () => toast(VIEW_UNAVAILABLE_MESSAGE, { kind: "error" }),
  });
}

/**
 * Leave the page the user is on for the event list, filtered by one more tag (pressing
 * a tag chip on a group's page).
 * @param {AppServices} services - from createServices
 * @param {string} tag - the tag pressed
 * @returns {void}
 */
function showTagInEventList({ store, router, events }, tag) {
  const activeTags = store.get().filters.tags;
  router.home();
  if (!activeTags.includes(tag))
    runInBackground(
      events.changeFilters({ tags: [...activeTags, tag] }),
      "Filtering by tag",
    );
}

/**
 * Build a group's page (#17): the group and its upcoming events, loaded the first time
 * a group opens.
 * @param {AppServices} services - from createServices
 * @param {SubscriptionServices["subscribing"]} subscribing - for the Subscribe buttons
 * @returns {EventPanes["groupPage"]} - the group page's stand-in
 */
function createGroupPane(services, subscribing) {
  const paneRoot = findElement(VIEW_ROOT_SELECTORS.group);
  return createDeferredGroupPageView({
    root: paneRoot,
    loadGroupPageView: async (createdGroups) => {
      const { createGroupPageView } =
        await import("./views/group/groupPageView.js");
      return createGroupPageView(paneRoot, {
        api: services.api,
        createdGroups,
        getSubscribed: () => services.store.get().subscribed,
        onClose: () => services.router.home(),
        onOpen: (uri) => services.router.openEvent(uri),
        onTagClick: (tag) => showTagInEventList(services, tag),
        onToggleSubscribe: (event) => subscribing.toggle(event),
      });
    },
    onLoadFailed: () =>
      services.toast(VIEW_UNAVAILABLE_MESSAGE, { kind: "error" }),
  });
}

/**
 * What the event detail pane needs from the rest of the app.
 * @param {AppServices} services - from createServices
 * @param {SubscriptionServices["subscribing"]} subscribing - for the Subscribe button
 * @param {EventPanes["compose"]} compose - for Edit and Delete
 * @returns {import('./views/detail/detailView.js').DetailDependencies} - the pane's
 *   services and callbacks
 */
const detailDependencies = (services, subscribing, compose) => ({
  api: services.api,
  mapConfig: services.appConfig.map,
  findEvent: services.events.findEvent,
  canEdit: services.writers.canEdit,
  isSubscribed: (uri) => services.store.get().subscribed.has(uri),
  onToggleSubscribe: (event) => subscribing.toggle(event),
  onEdit: services.connectionGuard.guard(
    CONNECTION_REQUIRED_ACTIONS.editEvent,
    (event) => compose.open(event),
  ),
  onDelete: services.connectionGuard.guard(
    CONNECTION_REQUIRED_ACTIONS.deleteEvent,
    (event) => compose.remove(event),
  ),
  onClose: () => services.router.home(),
  onOpenGroup: (groupUri) => services.router.openGroup(groupUri),
  onCopyLink: (uri) => copyEventLink(uri, { toast: services.toast }),
  onCopyCoordinates: (coordinatesText) =>
    runInBackground(
      copyCoordinates(coordinatesText, { toast: services.toast }),
      "Copying coordinates",
    ),
});

/**
 * Build the event detail pane, loaded the first time an event opens.
 * @param {AppServices} services - from createServices
 * @param {SubscriptionServices["subscribing"]} subscribing - for the Subscribe button
 * @param {EventPanes["compose"]} compose - for Edit and Delete
 * @returns {EventPanes["detail"]} - the detail pane's stand-in
 */
function createDetailPane(services, subscribing, compose) {
  const paneRoot = findElement(VIEW_ROOT_SELECTORS.detail);
  return createDeferredDetailView({
    root: paneRoot,
    loadDetailView: async () => {
      const { createDetailView } = await import("./views/detail/detailView.js");
      return createDetailView(
        paneRoot,
        detailDependencies(services, subscribing, compose),
      );
    },
    onClose: () => services.router.home(),
    onLoadFailed: () =>
      services.toast(VIEW_UNAVAILABLE_MESSAGE, { kind: "error" }),
  });
}

/**
 * Build the event panes and dialogs: compose form, group form, detail pane, group page,
 * My subscriptions.
 * @param {AppServices} services - from createServices
 * @param {SubscriptionServices} subscriptionServices - for the Subscribe buttons
 * @param {LoginDialog} login - the login dialog
 * @returns {EventPanes} - the views
 */
function createPanes(services, { subscribing }, login) {
  const { api, store, router, events, loginMethods } = services;
  const groupPage = createGroupPane(services, subscribing);
  const compose = createComposePane(services, groupPage);
  const groupForm = createGroupFormPane(services);
  const detail = createDetailPane(services, subscribing, compose);
  const subscriptionsPage = createSubscriptionsPane(services, {
    api,
    findEvent: events.findEvent,
    getSubscribed: () => store.get().subscribed,
    isLoggedIn: () => Boolean(loginMethods.active),
    onLogin: () => login.open({ reason: LOGIN_FOR_SUBSCRIPTIONS_REASON }),
    onClose: () => router.home(),
    onOpen: (uri) => router.openEvent(uri),
    onToggleSubscribe: (event) => subscribing.toggle(event),
    onUnsubscribe: (uri) => subscribing.unsubscribe(uri),
  });
  return { compose, groupForm, detail, groupPage, subscriptionsPage };
}

/**
 * Keep the applied date filter in the page address (?date=…, #13), so a reload or a
 * shared link shows the same days. The rest of the address (the #/event route) stays.
 * @param {object|null} dateFilter - the applied date selection, or null for none
 * @returns {void}
 */
function keepDateFilterInAddress(dateFilter) {
  const address = new URL(globalThis.location.href);
  writeDateSelection(address.searchParams, dateFilter);
  globalThis.history.replaceState(
    globalThis.history.state,
    "",
    `${address.pathname}${address.search}${address.hash}`,
  );
}

/**
 * Build the list-side views: filter bar, date filter, event list and map.
 * @param {AppServices} services - from createServices
 * @returns {ListViews} - the views
 */
function createListViews({ appConfig, geo, store, router, events }) {
  const listRoot = findElement(VIEW_ROOT_SELECTORS.list);
  // A date filter in the address (a reload or a shared link) applies from the start.
  store.set({
    dateFilter: readDateSelection(
      new URLSearchParams(globalThis.location.search),
    ),
  });
  const filterBar = createFilterBar(
    findElement(VIEW_ROOT_SELECTORS.filterBar),
    {
      onChange: (patch) => {
        // A new search starts at the top of the list (#13).
        if ("searchText" in patch) listRoot.scrollTop = 0;
        return events.changeFilters(patch);
      },
      geoSupported: geo.supported,
    },
  );
  const applyDateFilter = (dateFilter) => {
    keepDateFilterInAddress(dateFilter);
    listRoot.scrollTop = 0;
    store.set({ dateFilter });
    runInBackground(events.loadEvents(), "Reloading events");
  };
  const datePicker = createDateFilter(
    findElement(VIEW_ROOT_SELECTORS.dateFilter),
    {
      onChange: applyDateFilter,
      // The dots on days with events; on failure, the days of the listed events.
      loadMonthEvents: (firstDay, nextMonthDay) =>
        events
          .loadMonthEvents(firstDay, nextMonthDay)
          .catch(() => store.get().events),
    },
  );
  const quickPicks = createDateQuickPicks(
    findElement(VIEW_ROOT_SELECTORS.quickPicks),
    { onChange: applyDateFilter },
  );
  const listView = createListView(listRoot, {
    onLoadMore: () => events.loadEvents({ append: true }),
  });
  const map = createMapView(findElement(VIEW_ROOT_SELECTORS.map), {
    config: appConfig.map,
    onOpen: (uri) => router.openEvent(uri),
  });
  return { filterBar, datePicker, quickPicks, listView, map };
}

/**
 * The header's avatar lookups. The lookup code (login/accountAvatar.js) loads the first
 * time someone is logged in, so it stays out of the page's first download.
 * @param {import('./login/accountServerDiscovery.js').DiscoveryServices} atproto - where
 *   to look avatars up
 * @param {() => void} onFound - what to do once an avatar is found (redraw the header)
 * @returns {{avatarFor(did: string|null|undefined): (string|null)}} - the avatar URL
 *   when already known, else null (and the lookup starts)
 */
function createHeaderAvatars(atproto, onFound) {
  let cache = null;
  const loadCache = createLazyLoader(async () => {
    const { createAvatarCache } = await import("./login/accountAvatar.js");
    cache = createAvatarCache({ services: atproto, onFound });
    return cache;
  });
  return {
    avatarFor(did) {
      if (!did) return null;
      if (cache) return cache.avatarFor(did);
      runInBackground(
        loadCache().then((loaded) => loaded.avatarFor(did)),
        "Loading the avatar",
      );
      return null;
    },
  };
}

/**
 * Create event: open the form when the visitor can post (logged in, or demo mode);
 * otherwise ask them to log in, then open it (#3: writing needs a login).
 * @param {{writers: AppServices["writers"]}} services - who can post
 * @param {LoginDialog} login - the login dialog
 * @param {EventPanes["compose"]} compose - the compose form
 * @returns {void}
 */
function composeOrLogIn({ writers }, login, compose) {
  if (writers.current()) {
    runInBackground(compose.open(), "Opening the event form");
    return;
  }
  runInBackground(
    login.open({
      reason: LOGIN_TO_POST_REASON,
      onLoggedIn: () => compose.open(),
    }),
    "Opening the login dialog",
  );
}

/**
 * Build the account header (who is logged in, Log in / Log out, New group, Create
 * event).
 * @param {AppServices} services - from createServices
 * @param {LoginDialog} login - the login dialog
 * @param {Pick<EventPanes, "compose"|"groupForm">} forms - the compose and group forms
 * @returns {{render(): void}} - the header view
 */
function createHeader(services, login, { compose, groupForm }) {
  const { loginMethods, writers, router, signals, atproto } = services;
  const { guard } = services.connectionGuard;
  let header = null;
  const avatars = createHeaderAvatars(atproto, () => header?.render());
  header = createAccountHeader(findElement(VIEW_ROOT_SELECTORS.account), {
    themeToggle: findElement(VIEW_ROOT_SELECTORS.themeToggle),
    getState: () => {
      const account = loginMethods.active;
      return {
        account,
        avatarUrl: avatars.avatarFor(account?.did),
        isDevLogin: account?.id === APP_PASSWORD_METHOD_ID,
        isDemoMode: writers.isDemoMode,
        canPost: Boolean(writers.current()),
      };
    },
    onLogin: () => login.open(),
    onLogout: async () => {
      await loginMethods.active?.logout();
      await signals.session.emit({ loggedIn: false });
    },
    onCompose: guard(CONNECTION_REQUIRED_ACTIONS.postEvent, () =>
      composeOrLogIn(services, login, compose),
    ),
    onCreateGroup: guard(CONNECTION_REQUIRED_ACTIONS.createGroup, () =>
      groupForm.open(),
    ),
    onOpenSubscriptions: () => router.openSubscriptions(),
  });
  return header;
}

/**
 * Build every view and connect it to the services.
 * @param {AppServices} services - from createServices
 * @returns {BuiltApp} - everything the startup sequence needs
 */
function buildApp(services) {
  const login = createLoginDialog(services);
  const subscriptionServices = createSubscriptionServices(services, login);
  const panes = createPanes(services, subscriptionServices, login);
  const listViews = createListViews(services);
  const header = createHeader(services, login, panes);
  const mainMapToggle = createMainMapToggle({
    toggleButton: findElement(VIEW_ROOT_SELECTORS.mapToggle),
    mapPanel: findElement(VIEW_ROOT_SELECTORS.mapPanel),
    onToggle: () => {
      const { mainMapEnabled } = services.store.get();
      services.store.set({ mainMapEnabled: !mainMapEnabled });
    },
  });
  const offlineBanner = createOfflineBanner(
    findElement(VIEW_ROOT_SELECTORS.offlineBanner),
  );
  const render = createAppRenderer({
    store: services.store,
    events: services.events,
    views: { ...listViews, ...panes, mainMapToggle, offlineBanner },
    openEvent: (uri) => services.router.openEvent(uri),
    openGroup: (groupUri) => services.router.openGroup(groupUri),
    toggleSubscribe: (event) => subscriptionServices.subscribing.toggle(event),
  });
  const routeLayout = createRouteLayout({
    detail: panes.detail,
    groupPage: panes.groupPage,
    subscriptionsPage: panes.subscriptionsPage,
    onListShown: (closedUri) => {
      render();
      // Back from an event: the map flies from its pin back to all of them (#13).
      if (closedUri && services.store.get().mainMapEnabled !== false)
        listViews.map.restoreOverview();
    },
    onEventShown: (uri) => {
      if (services.store.get().mainMapEnabled !== false)
        listViews.map.focusEvent(uri);
    },
  });
  const app = { services, subscriptionServices, ...panes, header, render };
  connectSignals({ ...app, routeLayout });
  return { ...app, routeLayout };
}

/**
 * Start the app. Configuration (API location, AT Protocol services, map, and the
 * ?mock demo tokens) comes from frontend/.env via import.meta.env; see src/config.js
 * and frontend/.env.example.
 * @param {{config?: import('./config.js').AppConfig,
 *   mockConfig?: import('./config.js').MockConfig,
 *   createOAuthProvider?: ((appConfig: object) => (object|null))}} [options] - tests
 *   pass configs, and an OAuth provider factory (returning null turns OAuth off)
 * @returns {Promise<void>} - resolves once the app is running (or showed why not)
 */
export async function start({ config, mockConfig, createOAuthProvider } = {}) {
  initializeTheme({ toggle: findElement(VIEW_ROOT_SELECTORS.themeToggle) });
  forgetLegacyLoginTokens();
  const appConfig = config ?? configOrReport(() => loadConfig(import.meta.env));
  if (!appConfig) return;
  const mockSetup = await mockOptions(
    () => mockConfig ?? loadMockConfig(import.meta.env),
  );
  if (!mockSetup) return;
  const services = createServices({
    appConfig,
    mockSetup,
    createOAuthProvider,
  });
  await runStartup(buildApp(services));
}
