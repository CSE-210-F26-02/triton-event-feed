/**
 * Application entry point and composition root: the only module that knows every
 * other one. It builds the services and views, connects them, and starts the app.
 *
 * Everything is built in dependency order, so nothing is used before it exists:
 *
 * 1. services: API client, store, router, login methods, events controller;
 * 2. the login dialog and the subscription services (which may ask for a login);
 * 3. the views (panes, dialogs, filters, list, map, account header);
 * 4. connections between them. Modules that react to each other's actions (the compose
 *    form and the detail pane, a login and the subscriptions) do so through signals
 *    (src/signal.js), subscribed here once both sides exist; the router is given its
 *    route handler in `start(...)` only after the panes it shows are built.
 *
 * The logic itself lives in the modules: what to list (eventsController.js), who may
 * write (writers.js), how to draw (appRenderer.js, routeLayout.js, views/), logins
 * (login/), subscriptions (subscriptions.js, subscriptionController.js).
 *
 * Features the first screen does not need are loaded on first use, so the page's first
 * download stays small: the login code (DeferredLoginMethods, loaded while the events
 * load), the login dialog and the compose form (createDeferredView), and the lexicon
 * validator (loaded by the views that check records). Startup draws the page and loads
 * events first, then restores a saved login (runStartup).
 * @module app
 */
import { createApi } from "./api.js";
import { createAppRenderer } from "./appRenderer.js";
import { loadConfig, loadMockConfig } from "./config.js";
import { copyEventLink } from "./eventLinks.js";
import { pendingEventView, upsertEvent } from "./eventList.js";
import { createEventsController } from "./eventsController.js";
import { EMPTY_FILTERS } from "./filters.js";
import { createGeo } from "./geo.js";
import {
  VIEW_UNAVAILABLE_MESSAGE,
  createDeferredView,
} from "./deferredView.js";
import { DeferredLoginMethods } from "./login/deferredLoginMethods.js";
import {
  SESSION_EXPIRED_MESSAGE,
  isOAuthCallbackUrl,
  reportRestoredLogins,
  returnToRoute,
} from "./login/loginSetup.js";
import { mockOptions } from "./mockMode.js";
import { createNotifications } from "./notifications.js";
import { createRouteLayout } from "./routeLayout.js";
import { createRouter, parseHash } from "./router.js";
import { notificationsTarget, requestServiceAuthToken } from "./serviceAuth.js";
import { createSignal } from "./signal.js";
import { configOrReport, reportStartupFailure } from "./startupProblems.js";
import { createStore } from "./store.js";
import { createSubscriptionController } from "./subscriptionController.js";
import { createSubscriptions } from "./subscriptions.js";
import { createToaster } from "./toast.js";
import { runInBackground, settledOrTimedOut } from "./util.js";
import { createAccountHeader } from "./views/accountHeader.js";
import { createDateFilter } from "./views/dateFilter.js";
import { createDetailView } from "./views/detailView.js";
import { createFilterBar } from "./views/filterBar.js";
import { createListView } from "./views/listView.js";
import { createLoginView } from "./views/loginView.js";
import { createMapView } from "./views/mapView.js";
import { createSubscriptionsView } from "./views/subscriptionsView.js";
import { createWriters } from "./writers.js";

/** Login reason shown when opening My subscriptions while logged out. */
const LOGIN_FOR_SUBSCRIPTIONS_REASON = "Log in to see your subscriptions.";

/**
 * Wait before re-fetching after a write, so Jetstream has had time to deliver the new
 * record to the AppView (our backend) and it can be listed.
 */
const INDEXER_RECONCILE_DELAY_MS = 1500;

/**
 * Longest wait for the first events before the login code (about 80 KB) starts loading
 * anyway: it waits for them so both do not share a slow connection, but a slow events
 * request must not keep a saved login from coming back.
 */
const LOGIN_CODE_MAX_WAIT_MS = 3000;

/** Toasts after the compose form saved or deleted an event. */
const EVENT_POSTED_MESSAGE = "Event posted.";
const EVENT_SAVED_MESSAGE = "Event saved.";
const EVENT_DELETED_MESSAGE = "Event deleted.";

/** The service worker that makes the app work offline (emitted by the build). */
const SERVICE_WORKER_URL = "./sw.js";

/** The element whose presence means "this is the app page": start automatically. */
const APP_ROOT_SELECTOR = "#list";

/**
 * Find one element of the app page.
 * @param {string} selector - a CSS selector, e.g. "#panel-detail"
 * @returns {Element|null} - the first match
 */
const findElement = (selector) => document.querySelector(selector);

/**
 * The store's starting state.
 * @returns {object} - nothing loaded yet, every filter at its default
 */
const initialState = () => ({
  config: null,
  filters: { ...EMPTY_FILTERS },
  events: [],
  cursor: null,
  loading: false,
  stale: false,
  savedAt: null,
  error: null,
  tags: [],
  groups: [],
  subscribed: new Set(),
  locating: false,
  dateFilter: null,
});

/**
 * @typedef {object} AppSignals
 * @property {import('./signal.js').Signal<{loggedIn: boolean}>} session - a login,
 *   logout or expired session
 * @property {import('./signal.js').Signal<object>} notificationReceived - a live
 *   notification about a subscribed event
 * @property {import('./signal.js').Signal<object>} eventSaved - the compose form saved
 *   an event: {uri, cid, record, isNew}
 * @property {import('./signal.js').Signal<string>} eventDeleted - the compose form
 *   deleted the event with this AT URI
 */

/**
 * Build the services every view depends on.
 * @param {{appConfig: import('./config.js').AppConfig,
 *   mockSetup: import('./mockMode.js').MockSetup,
 *   createAuthProvider?: ((appConfig: object) => (object|null))}} setup - the config,
 *   the ?mock overrides and the OAuth factory (left out: the real one)
 * @returns {object} - api, toast, geo, store, router, signals, loginMethods, writers,
 *   events and appConfig
 */
function createServices({ appConfig, mockSetup, createAuthProvider }) {
  const api = createApi({ baseUrl: appConfig.apiBaseUrl, ...mockSetup.api });
  const toast = createToaster(findElement("#toasts"));
  const geo = createGeo();
  const store = createStore(initialState());
  /** @type {AppSignals} */
  const signals = {
    session: createSignal(),
    notificationReceived: createSignal(),
    eventSaved: createSignal(),
    eventDeleted: createSignal(),
  };
  const loginMethods = new DeferredLoginMethods(async () => {
    const { createLoginMethods } =
      await import("./login/loginMethodsFactory.js");
    return createLoginMethods({
      appConfig,
      mockSetup,
      createAuthProvider,
      onSessionExpired: () => {
        toast(SESSION_EXPIRED_MESSAGE, { kind: "error" });
        runInBackground(
          signals.session.emit({ loggedIn: false }),
          "Logging out",
        );
      },
    });
  });
  const writers = createWriters({ getAccount: () => loginMethods.active });
  const events = createEventsController({ api, store, geo, toast });
  const router = createRouter();
  return {
    appConfig,
    api,
    toast,
    geo,
    store,
    router,
    signals,
    loginMethods,
    writers,
    events,
  };
}

/**
 * Build the subscription services (#19): the user's subscriptions are records in their
 * own account (on their PDS), and live notifications arrive from our backend.
 * @param {object} services - from createServices
 * @param {{open(request?: object): void}} login - the login dialog
 * @returns {{notifications: object, subscriptions: object, subscribing: object}} - the
 *   notification client, the subscription records, and the Subscribe button logic
 */
function createSubscriptionServices(services, login) {
  const { api, toast, store, router, signals, loginMethods, writers } =
    services;
  const notifications = createNotifications({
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
  return { notifications, subscriptions, subscribing };
}

/**
 * Build the event panes and dialogs: compose form, detail pane, My subscriptions.
 * @param {object} services - from createServices
 * @param {{subscribing: object}} subscriptionServices - for the Subscribe buttons
 * @param {{open(request?: object): void}} login - the login dialog
 * @returns {{compose: object, detail: object, subscriptionsPage: object}} - the views
 */
function createPanes(services, { subscribing }, login) {
  const { api, appConfig, geo, toast, store, router, signals } = services;
  const { writers, events } = services;
  const compose = createDeferredView({
    loadView: async () => {
      const { createComposeView } = await import("./views/composeView.js");
      return createComposeView({
        getWriter: writers.current,
        geo,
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
  const detail = createDetailView(findElement("#panel-detail"), {
    api,
    mapConfig: appConfig.map,
    findEvent: events.findEvent,
    canEdit: writers.canEdit,
    isSubscribed: (uri) => store.get().subscribed.has(uri),
    onToggleSubscribe: (event) => subscribing.toggle(event),
    onEdit: (event) => compose.open(event),
    onDelete: (event) => compose.remove(event),
    onClose: () => router.home(),
    onCopyLink: (uri) => copyEventLink(uri, { toast }),
  });
  const subscriptionsPage = createSubscriptionsView(
    findElement("#panel-subscriptions"),
    {
      api,
      findEvent: events.findEvent,
      getSubscribed: () => store.get().subscribed,
      isLoggedIn: () => Boolean(services.loginMethods.active),
      onLogin: () => login.open({ reason: LOGIN_FOR_SUBSCRIPTIONS_REASON }),
      onClose: () => router.home(),
      onOpen: (uri) => router.openEvent(uri),
      onToggleSubscribe: (event) => subscribing.toggle(event),
      onUnsubscribe: (uri) => subscribing.unsubscribe(uri),
    },
  );
  return { compose, detail, subscriptionsPage };
}

/**
 * Build the list-side views: filter bar, date filter, event list and map.
 * @param {object} services - from createServices
 * @returns {{filterBar: object, datePicker: object, listView: object, map: object}} -
 *   the views
 */
function createListViews({ appConfig, geo, store, router, events }) {
  const filterBar = createFilterBar(findElement("#filters"), {
    onChange: events.changeFilters,
    geoSupported: geo.supported,
  });
  const datePicker = createDateFilter(findElement("#event-date-filter"), {
    onChange: (dateFilter) => {
      store.set({ dateFilter });
      runInBackground(events.loadEvents(), "Reloading events");
    },
  });
  const listView = createListView(findElement("#list"), {
    onLoadMore: () => events.loadEvents({ append: true }),
  });
  const map = createMapView(findElement("#map"), {
    config: appConfig.map,
    onOpen: (uri) => router.openEvent(uri),
  });
  return { filterBar, datePicker, listView, map };
}

/**
 * Build the account header (who is logged in, Log in / Log out, New event).
 * @param {object} services - from createServices
 * @param {{open(request?: object): void}} login - the login dialog
 * @param {{open(event?: object|null): void}} compose - the compose form
 * @returns {{render(): void}} - the header view
 */
function createHeader(
  { loginMethods, writers, router, signals },
  login,
  compose,
) {
  return createAccountHeader(findElement("#account"), {
    getState: () => ({
      account: loginMethods.active,
      isDemoMode: writers.isDemoMode,
      canPost: Boolean(writers.current()),
    }),
    onLogin: () => login.open(),
    onLogout: async () => {
      await loginMethods.active?.logout();
      await signals.session.emit({ loggedIn: false });
    },
    onCompose: () => compose.open(),
    onOpenSubscriptions: () => router.openSubscriptions(),
  });
}

/**
 * Show a just-saved event right away (optimistic UI, #8): it is already in the host's
 * account, so list and open it now; a reload after INDEXER_RECONCILE_DELAY_MS swaps in
 * the AppView's copy once Jetstream has delivered it.
 * @param {{uri: string, cid?: string, record: object, isNew: boolean}} savedEvent -
 *   what the compose form wrote
 * @param {{services: object, detail: object}} app - the services and the detail pane
 * @returns {void}
 */
function showSavedEvent(savedEvent, { services, detail }) {
  const { store, toast, router, writers, events } = services;
  const pendingEvent = pendingEventView(
    savedEvent,
    writers.current(),
    Date.now(),
    events.findEvent(savedEvent.uri),
  );
  store.set({ events: upsertEvent(store.get().events, pendingEvent) });
  toast(savedEvent.isNew ? EVENT_POSTED_MESSAGE : EVENT_SAVED_MESSAGE);
  router.openEvent(pendingEvent.uri);
  setTimeout(() => {
    runInBackground(events.loadEvents(), "Reloading events");
    runInBackground(events.loadFacets(), "Reloading tags and groups");
    if (detail.currentUri)
      runInBackground(detail.open(detail.currentUri), "Refreshing the event");
  }, INDEXER_RECONCILE_DELAY_MS);
}

/**
 * Subscribe each module to the signals it reacts to, and redraw on every state change.
 * @param {{services: object, subscriptionServices: object, detail: object,
 *   header: {render(): void}, render: () => void}} app - everything built so far
 * @returns {void}
 */
function connectSignals(app) {
  const { services, subscriptionServices, detail, header, render } = app;
  const { signals, store, toast, router, events } = services;
  signals.session.subscribe(({ loggedIn }) => {
    if (!loggedIn) subscriptionServices.subscriptions.clear();
    header.render();
    render(); // edit rights may have changed
    if (loggedIn) return subscriptionServices.subscribing.reload();
  });
  signals.notificationReceived.subscribe((notification) => {
    if (detail.currentUri === notification.eventUri)
      runInBackground(
        detail.open(notification.eventUri),
        "Refreshing the updated event",
      );
    return events.applyNotification(notification);
  });
  signals.eventSaved.subscribe((savedEvent) => showSavedEvent(savedEvent, app));
  signals.eventDeleted.subscribe((uri) => {
    toast(EVENT_DELETED_MESSAGE);
    events.removeEvent(uri);
    if (detail.currentUri === uri) router.home();
  });
  store.subscribe(() => render());
  window.addEventListener("online", () => {
    if (store.get().stale || store.get().error)
      runInBackground(events.loadEvents(), "Reloading events");
    subscriptionServices.notifications.reconnectNow();
  });
}

/**
 * Turn demo posting on when the backend runs in dev mode (best-effort: offline with
 * nothing cached, the app stays read-only). The dev writer is loaded only then: it
 * brings the record encoding libraries (CBOR, CIDs) that no other part of the app
 * needs, so a production page never downloads them.
 * @param {object} services - from createServices
 * @returns {Promise<void>} - resolves once the server config was read (or not)
 */
async function loadServerConfig({ api, store, writers }) {
  try {
    const { data: serverConfig } = await api.config();
    store.set({ config: serverConfig });
    if (!serverConfig?.devMode) return;
    const { createDevWriter } = await import("./devWriter.js");
    writers.enableDemoMode(createDevWriter({ api }));
  } catch {
    /* offline with nothing cached (or the dev writer failed to load): read-only */
  }
}

/**
 * Load the login code, restore a saved login, and tell the user about a login that
 * left the page. A login code that cannot load (offline, not cached yet) leaves the
 * user logged out instead of stopping the app.
 * @param {{loginMethods: DeferredLoginMethods, toast: Function}} services - the login
 *   methods and the toaster
 * @returns {Promise<string|null>} - the route the login started from, if any
 */
async function restoreLogins({ loginMethods, toast }) {
  try {
    return reportRestoredLogins(await loginMethods.restoreAll(), toast);
  } catch (error) {
    console.warn("Saved logins could not be restored:", error);
    return null;
  }
}

/**
 * Go back to the route a login started from. Before the router runs, rewriting the URL
 * is enough (the router reads it when it starts); once it runs, the new route is shown
 * too, since rewriting the URL does not tell the router.
 * @param {string|null} returnTo - from restoreLogins
 * @param {{routerStarted: boolean, routeLayout: {apply(route: object): void}}} routing -
 *   whether the router already runs, and what shows a route
 * @returns {void}
 */
function followLoginReturnRoute(returnTo, { routerStarted, routeLayout }) {
  const hashBefore = globalThis.location.hash;
  returnToRoute(returnTo);
  if (routerStarted && globalThis.location.hash !== hashBefore)
    routeLayout.apply(parseHash(globalThis.location.hash));
}

/**
 * Show the page and load the events, then load the login code, restore a saved login
 * and redraw what depends on it. The login code (and, in dev mode, the dev writer)
 * waits for the first events, so on a slow connection they do not compete with what
 * the first screen shows. Back from the Bluesky sign-in page, the URL holds the
 * sign-in result instead of a route: the login is then restored at once, and the
 * router starts only after the login code has read it.
 * @param {{services: object, subscriptionServices: object, header: {render(): void},
 *   render: () => void, routeLayout: {apply(route: object): void}}} app - the app
 * @returns {Promise<void>} - resolves once the login is restored and the route shown
 */
async function runStartup(app) {
  const { services, subscriptionServices, header, render, routeLayout } = app;
  const { router, events } = services;
  const routerWaitsForLogin = isOAuthCallbackUrl();
  render();
  if (!routerWaitsForLogin) router.start(routeLayout.apply);
  runInBackground(events.loadFacets(), "Loading tags and groups");
  const firstEventsLoad = events.loadEvents();
  runInBackground(firstEventsLoad, "Loading events");
  if (!routerWaitsForLogin)
    await settledOrTimedOut(firstEventsLoad, LOGIN_CODE_MAX_WAIT_MS);
  const [, returnTo] = await Promise.all([
    loadServerConfig(services),
    restoreLogins(services),
  ]);
  followLoginReturnRoute(returnTo, {
    routerStarted: !routerWaitsForLogin,
    routeLayout,
  });
  header.render();
  render(); // the restored login may edit some of the events shown
  if (routerWaitsForLogin) router.start(routeLayout.apply);
  runInBackground(
    subscriptionServices.subscribing.reload(),
    "Loading subscriptions",
  );
  registerServiceWorker();
}

/**
 * Build every view and connect it to the services.
 * @param {object} services - from createServices
 * @returns {object} - everything runStartup needs
 */
function buildApp(services) {
  const { loginMethods, signals, toast } = services;
  const login = createDeferredView({
    loadView: async () => {
      await loginMethods.load();
      return createLoginView({
        methods: loginMethods.all,
        onLoggedIn: () => signals.session.emit({ loggedIn: true }),
      });
    },
    methodNames: ["open"],
    onLoadFailed: () => toast(VIEW_UNAVAILABLE_MESSAGE, { kind: "error" }),
  });
  const subscriptionServices = createSubscriptionServices(services, login);
  const panes = createPanes(services, subscriptionServices, login);
  const listViews = createListViews(services);
  const header = createHeader(services, login, panes.compose);
  const render = createAppRenderer({
    store: services.store,
    events: services.events,
    views: { ...listViews, ...panes },
    openEvent: (uri) => services.router.openEvent(uri),
    toggleSubscribe: (event) => subscriptionServices.subscribing.toggle(event),
  });
  const routeLayout = createRouteLayout({
    detail: panes.detail,
    subscriptionsPage: panes.subscriptionsPage,
    onListShown: render,
  });
  const app = { services, subscriptionServices, ...panes, header, render };
  connectSignals(app);
  return { ...app, routeLayout };
}

/**
 * Start the app. Configuration (API location, AT Protocol services, map, and the
 * ?mock demo tokens) comes from frontend/.env via import.meta.env; see src/config.js
 * and frontend/.env.example.
 * @param {{config?: import('./config.js').AppConfig,
 *   mockConfig?: import('./config.js').MockConfig,
 *   createAuthProvider?: ((appConfig: object) => (object|null))}} [options] - tests
 *   pass configs, and an AuthProvider factory (returning null turns OAuth off)
 * @returns {Promise<void>} - resolves once the app is running (or showed why not)
 */
export async function start({ config, mockConfig, createAuthProvider } = {}) {
  const appConfig = config ?? configOrReport(() => loadConfig(import.meta.env));
  if (!appConfig) return;
  const mockSetup = await mockOptions(
    () => mockConfig ?? loadMockConfig(import.meta.env),
  );
  if (!mockSetup) return;
  const services = createServices({ appConfig, mockSetup, createAuthProvider });
  await runStartup(buildApp(services));
}

/**
 * Register the service worker for offline use (best-effort; failures are ignored).
 * @returns {void}
 */
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker
    .register(SERVICE_WORKER_URL, { updateViaCache: "none" })
    .then((registration) => registration.update())
    .catch(() => {
      /* offline support is best-effort */
    });
}

if (
  typeof window !== "undefined" &&
  !globalThis.__CM_NO_AUTOSTART__ &&
  document.querySelector(APP_ROOT_SELECTOR)
) {
  start().catch((error) => reportStartupFailure(error));
}
