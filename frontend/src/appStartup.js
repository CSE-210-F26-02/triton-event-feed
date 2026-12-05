/**
 * The startup sequence, run once app.js has built every view: show the page and load
 * the events first, then read the server config, restore a saved login and redraw what
 * depends on it.
 *
 *   - No trace of a saved login (mightHaveSavedLogin): the login code is not loaded at
 *     all until someone opens the login dialog, and the config is read right away.
 *   - A trace: the login code (about 80 KB) waits for the first events (at most
 *     LOGIN_CODE_MAX_WAIT_MS), so on a slow connection it does not compete with them.
 *   - Back from the Bluesky sign-in page, the URL holds the sign-in result instead of a
 *     route: the login is restored at once, and the router starts only after the
 *     login code has read it.
 * @module appStartup
 */
import {
  isOAuthCallbackUrl,
  reportRestoredLogins,
  returnToRoute,
} from "./login/loginSetup.js";
import { mightHaveSavedLogin } from "./login/savedLoginHints.js";
import { createDevWriter } from "./records/devWriter.js";
import { parseHash } from "./router.js";
import { runInBackground, settledOrTimedOut } from "./util.js";

/**
 * Longest wait for the first events before the login code (about 80 KB) starts loading
 * anyway: it waits for them so both do not share a slow connection, but a slow events
 * request must not keep a saved login from coming back.
 */
export const LOGIN_CODE_MAX_WAIT_MS = 3000;

/** The service worker that makes the app work offline (emitted by the build). */
export const SERVICE_WORKER_URL = "./sw.js";

/**
 * @typedef {object} StartupConditions
 * @property {boolean} routerWaitsForLogin - the page is a return from the Bluesky
 *   sign-in page, so the router starts only once the login code has read the URL
 * @property {boolean} restoreAtStartup - the browser holds a trace of a saved login,
 *   so the login code loads at startup
 */

/**
 * Read from the page URL and browser storage how this startup must run.
 * @returns {StartupConditions} - whether the router waits, and whether to restore
 */
export const detectStartupConditions = () => ({
  routerWaitsForLogin: isOAuthCallbackUrl(),
  restoreAtStartup: mightHaveSavedLogin(),
});

/**
 * Turn demo posting on when the backend runs in dev mode (best-effort: offline with
 * nothing cached, the app stays read-only). The dev writer itself is small; the record
 * fingerprint libraries it needs (CBOR, CIDs) load on its first save
 * (records/recordCid.js).
 * @param {Pick<import('./appServices.js').AppServices, "api"|"store"|"writers">}
 *   services - the backend client, the app state (receives the server config) and who
 *   saves records
 * @returns {Promise<void>} - resolves once the server config was read (or not)
 */
export async function loadServerConfig({ api, store, writers }) {
  try {
    const { data: serverConfig } = await api.config();
    store.set({ config: serverConfig });
    if (serverConfig?.devMode) writers.enableDemoMode(createDevWriter({ api }));
  } catch {
    /* offline with nothing cached: read-only */
  }
}

/**
 * Load the login code, restore a saved login, and tell the user about a login that
 * left the page. A login code that cannot load (offline, not cached yet) leaves the
 * user logged out instead of stopping the app.
 * @param {Pick<import('./appServices.js').AppServices, "loginMethods"|"toast">}
 *   services - the login methods and the toaster
 * @returns {Promise<string|null>} - the route the login started from, if any
 */
export async function restoreLogins({ loginMethods, toast }) {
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
export function followLoginReturnRoute(
  returnTo,
  { routerStarted, routeLayout },
) {
  const hashBefore = globalThis.location.hash;
  returnToRoute(returnTo);
  if (routerStarted && globalThis.location.hash !== hashBefore)
    routeLayout.apply(parseHash(globalThis.location.hash));
}

/**
 * Register the service worker for offline use (best-effort; failures are ignored).
 * @param {ServiceWorkerContainer|undefined} [serviceWorkerContainer] - the browser's
 *   service worker API (navigator.serviceWorker); missing in browsers without one
 * @returns {Promise<void>} - settles once registered (or failed); never rejects
 */
export async function registerServiceWorker(
  serviceWorkerContainer = globalThis.navigator?.serviceWorker,
) {
  if (!serviceWorkerContainer) return;
  try {
    const registration = await serviceWorkerContainer.register(
      SERVICE_WORKER_URL,
      { updateViaCache: "none" },
    );
    await registration.update();
  } catch {
    /* offline support is best-effort */
  }
}

/**
 * Draw the page, start the router (unless it waits for a login) and start loading the
 * tags, groups and first events.
 * @param {import('./app.js').BuiltApp} app - the app
 * @param {StartupConditions} conditions - how this startup runs
 * @returns {Promise<void>} - the first events load, to wait for (a failure is already
 *   logged and shown in the list)
 */
function showPageAndLoadEvents(app, { routerWaitsForLogin }) {
  const { router, events } = app.services;
  app.render();
  if (!routerWaitsForLogin) router.start(app.routeLayout.apply);
  runInBackground(events.loadFacets(), "Loading tags and groups");
  const firstEventsLoad = events.loadEvents();
  runInBackground(firstEventsLoad, "Loading events");
  return firstEventsLoad;
}

/**
 * Read the server config and, when the browser holds a trace of one, restore the saved
 * login (after the first events, or at most LOGIN_CODE_MAX_WAIT_MS).
 * @param {import('./app.js').BuiltApp} app - the app
 * @param {StartupConditions} conditions - how this startup runs
 * @param {Promise<void>} firstEventsLoad - the first events load
 * @returns {Promise<string|null>} - the route a restored login started from, if any
 */
async function readConfigAndRestoreLogin(app, conditions, firstEventsLoad) {
  const { routerWaitsForLogin, restoreAtStartup } = conditions;
  // Only the login code is big enough to slow the events down; a logged-out visit
  // skips it, so its config request need not wait.
  if (restoreAtStartup && !routerWaitsForLogin)
    await settledOrTimedOut(firstEventsLoad, LOGIN_CODE_MAX_WAIT_MS);
  const [, returnTo] = await Promise.all([
    loadServerConfig(app.services),
    restoreAtStartup ? restoreLogins(app.services) : null,
  ]);
  return returnTo;
}

/**
 * Show what the restored login changed (the route it started from, the account header,
 * edit rights), start the router if it waited, then load the subscriptions, warm the
 * event detail pane and register the service worker.
 * @param {import('./app.js').BuiltApp} app - the app
 * @param {StartupConditions} conditions - how this startup runs
 * @param {string|null} returnTo - the route a restored login started from, if any
 * @returns {void}
 */
function showRestoredLogin(app, { routerWaitsForLogin }, returnTo) {
  followLoginReturnRoute(returnTo, {
    routerStarted: !routerWaitsForLogin,
    routeLayout: app.routeLayout,
  });
  app.header.render();
  app.render(); // the restored login may edit some of the events shown
  if (routerWaitsForLogin) app.services.router.start(app.routeLayout.apply);
  runInBackground(
    app.subscriptionServices.subscribing.reload(),
    "Loading subscriptions",
  );
  runInBackground(app.detail.preload(), "Loading the event detail pane");
}

/**
 * Run the startup sequence (see the module comment).
 * @param {import('./app.js').BuiltApp} app - the app, every view built and connected
 * @param {StartupConditions} [conditions] - how this startup runs (default: read from
 *   the page URL and browser storage)
 * @returns {Promise<void>} - resolves once the login is restored and the route shown
 */
export async function runStartup(app, conditions = detectStartupConditions()) {
  const firstEventsLoad = showPageAndLoadEvents(app, conditions);
  const returnTo = await readConfigAndRestoreLogin(
    app,
    conditions,
    firstEventsLoad,
  );
  showRestoredLogin(app, conditions, returnTo);
  // Not awaited: offline support must not hold up startup, and the call never
  // rejects (it catches its own failures).
  void registerServiceWorker();
}
