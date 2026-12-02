/**
 * Live notifications for subscribed events (#19): puts the pieces together.
 *
 * Keyed by the subscriber's DID (their permanent account id): the backend learns who to
 * notify from the app.communitymap.subscription records in each user's own account
 * (delivered by Jetstream; see backend/ingest/processor.py) and serves each account's
 * notifications at /api/notifications and /api/notifications/stream.
 *
 * - notificationRequests.js: requests to the backend, proven with service auth tokens;
 * - notificationClient.js: the stream's state machine (connect, reconnect with backoff,
 *   catch up on what was missed);
 * - lastSeenNotifications.js: which notifications are new, and the newest one seen per
 *   DID, kept in localStorage;
 * - notificationPresenter.js: toasts, system notifications and asking permission once.
 * @module subscriptions/liveNotifications
 */
import { getStorage } from "../util.js";
import { createLastSeenNotificationStore } from "./lastSeenNotifications.js";
import {
  DEFAULT_BASE_DELAY_MS,
  NotificationStreamClient,
} from "./notificationClient.js";
import { createNotificationPresenter } from "./notificationPresenter.js";
import { createNotificationRequests } from "./notificationRequests.js";

/**
 * What app.js gets: the client's controls, as a plain object.
 * @typedef {object} LiveNotifications
 * @property {(subscriberId: string|null) => void} watch - start (or keep) the stream
 *   for a DID while it has subscriptions, stop it for null
 * @property {() => void} reconnectNow - reconnect at once (e.g. when back online)
 * @property {() => Promise<void>} catchUp - fetch what was missed and deliver it
 * @property {() => Promise<void>} askPermissionOnce - ask for system-notification
 *   permission, once per browser
 * @property {() => void} disconnect - close the stream and cancel a reconnect
 * @property {string|null} subscriberId - the watched DID (read-only)
 */

/**
 * The plain-object face of a client and its presenter, the shape app.js uses.
 * @param {NotificationStreamClient} client - the stream client
 * @param {{askPermissionOnce(): Promise<void>}} presenter - the presenter
 * @returns {LiveNotifications} - the controls
 */
function liveNotificationControls(client, presenter) {
  return {
    watch: (subscriberId) => client.watch(subscriberId),
    reconnectNow: () => client.reconnectNow(),
    catchUp: () => client.catchUp(),
    askPermissionOnce: () => presenter.askPermissionOnce(),
    disconnect: () => client.disconnect(),
    get subscriberId() {
      return client.subscriberId;
    },
  };
}

/**
 * Create the live notifications. Call `watch(did)` while the user has subscriptions
 * and `watch(null)` otherwise. (The option names EventSourceImpl / NotificationImpl
 * are kept from before the split, so existing callers keep working.)
 * @param {{api: import('./notificationRequests.js').NotificationApi,
 *   getAuthToken: (subscriberId: string) => Promise<string|null>,
 *   storage?: Storage|null, EventSourceImpl?: typeof EventSource|null,
 *   NotificationImpl?: typeof Notification|null, toast?: (message: string) => void,
 *   onNotification?: (notification: object) => void, baseDelayMs?: number}} options -
 *   `getAuthToken` returns a fresh service auth token for that DID, or null when it
 *   cannot (e.g. logged out), in which case nothing is fetched; `toast` and
 *   `onNotification` are told about each new notification, in that order
 * @returns {LiveNotifications} - the controls
 * @throws {TypeError} when getAuthToken, api or a callback is missing or wrong
 */
export function createNotifications({
  api,
  getAuthToken,
  storage = getStorage("localStorage"),
  EventSourceImpl = globalThis.EventSource ?? null,
  NotificationImpl = globalThis.Notification ?? null,
  toast = () => {},
  onNotification = () => {},
  baseDelayMs = DEFAULT_BASE_DELAY_MS,
} = {}) {
  if (typeof onNotification !== "function")
    throw new TypeError(
      "createNotifications needs onNotification to be a function",
    );
  const requests = createNotificationRequests({ api, getAuthToken });
  const presenter = createNotificationPresenter({
    toast,
    NotificationImplementation: NotificationImpl,
    storage,
  });
  const client = new NotificationStreamClient({
    requests,
    lastSeenStore: createLastSeenNotificationStore(storage),
    EventSourceImplementation: EventSourceImpl,
    deliver: (notification) => {
      presenter.show(notification);
      onNotification(notification);
    },
    baseDelayMs,
  });
  return liveNotificationControls(client, presenter);
}
