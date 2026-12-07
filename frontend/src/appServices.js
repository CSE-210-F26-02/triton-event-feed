/**
 * The app's services: the non-visual parts every view depends on (the backend client,
 * the store, the router, the login methods, who writes records, the events controller,
 * the signals modules use to react to each other). app.js builds them first, then
 * hands this one AppServices object to each view builder.
 * @module appServices
 */
import { createApi } from "./api.js";
import { createInitialAppState } from "./appState.js";
import { createConnectionGuard } from "./connectionGuard.js";
import { isBrowserOnline } from "./connectivity.js";
import { createEventsController } from "./events/eventsController.js";
import { createGeo } from "./geo.js";
import { DeferredLoginMethods } from "./login/deferredLoginMethods.js";
import { SESSION_EXPIRED_MESSAGE } from "./login/loginSetup.js";
import { createWriters } from "./records/writers.js";
import { createRouter } from "./router.js";
import { createSignal } from "./signal.js";
import { createStore } from "./store.js";
import { createToaster } from "./toast.js";
import { runInBackground } from "./util.js";

/** The live region toasts are announced in (index.html). */
const TOAST_REGION_SELECTOR = "#toasts";

/**
 * A function that shows a short message (src/toast.js).
 * @typedef {(message: string, options?: {kind?: string}) => void} Toast
 */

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
 * @property {import('./signal.js').Signal<object>} groupCreated - the group form saved
 *   a new group (#17): {uri, cid, record}
 */

/**
 * @typedef {object} AppServices
 * @property {import('./config.js').AppConfig} appConfig - the frontend config
 * @property {ReturnType<typeof createApi>} api - the backend (AppView) client
 * @property {Toast} toast - shows a short message
 * @property {ReturnType<typeof createGeo>} geo - the browser's location access
 * @property {import('./store.js').Store<import('./appState.js').AppState>} store - the
 *   app state; see appState.js for who writes each field
 * @property {ReturnType<typeof createRouter>} router - the URL hash router
 * @property {AppSignals} signals - how modules react to each other's actions
 * @property {DeferredLoginMethods} loginMethods - the login methods, loaded on first use
 * @property {ReturnType<typeof createWriters>} writers - who saves records (the
 *   logged-in account, or the dev-mode demo writer)
 * @property {ReturnType<typeof createEventsController>} events - loads, filters and
 *   updates the listed events
 * @property {import('./connectionGuard.js').ConnectionGuard} connectionGuard - holds
 *   back posting, editing and subscribing while offline, saying why (#30)
 * @property {import('./login/accountServerDiscovery.js').DiscoveryServices} atproto -
 *   the identity services and fetch for public account lookups (the header's avatar);
 *   in ?mock mode the fetch is the fake PDS
 */

/**
 * @typedef {object} ServiceSetup
 * @property {import('./config.js').AppConfig} appConfig - the frontend config
 * @property {import('./mockMode.js').MockSetup} mockSetup - the ?mock overrides
 * @property {((appConfig: object) => (object|null))} [createOAuthProvider] - builds the
 *   OAuth provider (returning null turns OAuth off); left out, the real one is used
 * @property {Document} [pageDocument] - the page (tests pass their own)
 * @property {{onLine?: boolean}} [pageNavigator] - the browser's navigator, read for
 *   whether it starts offline (tests pass their own)
 */

/**
 * Create the signals modules use to react to each other's actions.
 * @returns {AppSignals} - one new signal per kind of action
 */
export const createAppSignals = () => ({
  session: createSignal(),
  notificationReceived: createSignal(),
  eventSaved: createSignal(),
  eventDeleted: createSignal(),
  groupCreated: createSignal(),
});

/**
 * Create the login methods, whose code is loaded on first use. A session that expires
 * by itself shows a message and logs the user out.
 * @param {ServiceSetup} setup - the config, the ?mock overrides and the OAuth factory
 * @param {{toast: Toast, signals: AppSignals}} reporting - how to tell the user and
 *   the rest of the app
 * @returns {DeferredLoginMethods} - the login methods
 */
export function createDeferredLoginMethods(
  { appConfig, mockSetup, createOAuthProvider },
  { toast, signals },
) {
  return new DeferredLoginMethods(async () => {
    const { createLoginMethods } =
      await import("./login/loginMethodsFactory.js");
    return createLoginMethods({
      appConfig,
      mockSetup,
      createOAuthProvider,
      onSessionExpired: () => {
        toast(SESSION_EXPIRED_MESSAGE, { kind: "error" });
        runInBackground(
          signals.session.emit({ loggedIn: false }),
          "Logging out",
        );
      },
    });
  });
}

/**
 * Build the services every view depends on.
 * @param {ServiceSetup} setup - the config, the ?mock overrides and the OAuth factory
 * @returns {AppServices} - the services
 * @throws {TypeError} when the config or the ?mock setup is missing
 */
export function createServices(setup) {
  const {
    appConfig,
    mockSetup,
    pageDocument = globalThis.document,
    pageNavigator = globalThis.navigator,
  } = setup;
  if (!appConfig || !mockSetup)
    throw new TypeError("createServices needs appConfig and mockSetup");
  const api = createApi({ baseUrl: appConfig.apiBaseUrl, ...mockSetup.api });
  const toast = createToaster(
    pageDocument.querySelector(TOAST_REGION_SELECTOR),
  );
  const geo = createGeo();
  const store = createStore(
    createInitialAppState({ online: isBrowserOnline(pageNavigator) }),
  );
  const signals = createAppSignals();
  const loginMethods = createDeferredLoginMethods(setup, { toast, signals });
  const writers = createWriters({ getAccount: () => loginMethods.active });
  const events = createEventsController({ api, store, geo, toast });
  const router = createRouter();
  const connectionGuard = createConnectionGuard({
    isOnline: () => store.get().online,
    explain: (message) => toast(message),
  });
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
    connectionGuard,
    atproto: {
      fetchImpl: (...fetchArguments) => fetch(...fetchArguments),
      ...appConfig.atproto,
      ...mockSetup.atproto,
    },
  };
}
