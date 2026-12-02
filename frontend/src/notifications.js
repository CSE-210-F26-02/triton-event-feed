/**
 * Live notifications for subscribed events: SSE stream with reconnect + backoff, catch-up
 * of anything missed while disconnected, toasts, and (when the tab is hidden) system
 * notifications. Split out of subscriptions.js when subscriptions moved into records in each
 * user's own account, on their PDS (#19).
 *
 * Keyed by the subscriber's DID (their permanent account id): the backend learns who to
 * notify from the app.communitymap.subscription records in each user's own account
 * (delivered by Jetstream; see backend/ingest/processor.py) and serves each account's
 * notifications at /api/notifications and /api/notifications/stream.
 *
 * Only the account itself may read them: every request carries a fresh service auth
 * token from the user's own PDS (serviceAuth.js, through `getAuthToken`). The live
 * stream cannot send headers (EventSource), so it is opened with a one-time ticket that
 * a token buys first (POST /api/notifications/stream-ticket).
 * @module notifications
 */
import { getStorage, runInBackground, storageGet, storageSet } from "./util.js";
import { PRODUCT_NAME } from "./productName.js";

/** Prefix of the per-subscriber "last notification id seen" storage key. */
const LAST_KEY_PREFIX = "cm:last-notification-id";
const ASKED_KEY = "cm:notify-asked";

/** Default first reconnect delay (doubles each attempt). */
const DEFAULT_BASE_DELAY_MS = 1000;
/** Longest wait between reconnect attempts. */
const MAX_BACKOFF_MS = 30000;
/** Title of system notifications. */
const NOTIFICATION_TITLE = PRODUCT_NAME;

/**
 * Pure catch-up merge: keep notifications newer than `lastId`, sorted by id, deduped.
 * @param {number|null} lastId
 * @param {{id: number}[]} received
 * @returns {{fresh: object[], lastId: number|null}}
 */
export function mergeNotifications(lastId, received) {
  const seen = new Set();
  const fresh = (Array.isArray(received) ? received : [])
    .filter(
      (notification) =>
        typeof notification?.id === "number" &&
        (lastId == null || notification.id > lastId),
    )
    .filter(
      (notification) => !seen.has(notification.id) && seen.add(notification.id),
    )
    .sort(
      (firstNotification, secondNotification) =>
        firstNotification.id - secondNotification.id,
    );
  const newestId = fresh.length ? fresh[fresh.length - 1].id : lastId;
  return { fresh, lastId: newestId };
}

/**
 * Backoff delay for reconnect attempt `n` (0-based): 1s, 2s, 4s… capped.
 * @param {number} attempt @param {number} [baseMs] @param {number} [maxMs]
 * @returns {number}
 */
export function backoffMs(
  attempt,
  baseMs = DEFAULT_BASE_DELAY_MS,
  maxMs = MAX_BACKOFF_MS,
) {
  return Math.min(maxMs, baseMs * 2 ** attempt);
}

/**
 * Parse a stored notification id, or null.
 * @param {string|null} value
 * @returns {number|null}
 */
function parseLastId(value) {
  const parsedNumber = value == null ? Number.NaN : Number(value);
  return Number.isFinite(parsedNumber) ? parsedNumber : null;
}

/**
 * Show one notification: a toast, plus a system notification when the tab is hidden and
 * permission was granted.
 * @param {{id: number, message: string}} notification
 * @param {{toast: (message: string) => void, NotificationImpl: typeof Notification|null}} dependencies
 */
function showNotification(notification, { toast, NotificationImpl }) {
  toast(notification.message);
  const hidden = globalThis.document?.hidden;
  if (!hidden || NotificationImpl?.permission !== "granted") return;
  try {
    new NotificationImpl(NOTIFICATION_TITLE, {
      body: notification.message,
      tag: `cm-${notification.id}`,
    });
  } catch {
    /* some platforms only allow notifications from a service worker */
  }
}

/**
 * Everything one notification client remembers and depends on.
 * @typedef {object} NotificationClient
 * @property {object} api - the AppView client (notifications, stream ticket, stream URL)
 * @property {(subscriberId: string) => Promise<string|null>} getAuthToken - a fresh
 *   service auth token for that DID, or null when there is none (logged out)
 * @property {Storage|null} storage - where the last seen id is kept per DID
 * @property {typeof EventSource|null} EventSourceImpl - opens the live stream
 * @property {typeof Notification|null} NotificationImpl - shows system notifications
 * @property {(message: string) => void} toast - shows a message in the page
 * @property {(notification: object) => void} onNotification - told about each one
 * @property {number} baseDelayMs - the first reconnect delay
 * @property {string|null} subscriberId - the watched DID, or null
 * @property {number|null} lastId - the newest notification id delivered
 * @property {EventSource|null} eventSource - the open stream, or null
 * @property {boolean} connecting - true while a ticket is being fetched
 * @property {number} attempts - failed connects since the last success
 * @property {ReturnType<typeof setTimeout>|null} timer - the pending reconnect
 */

/**
 * The storage key of a DID's last seen notification id.
 * @param {string|null} subscriberId - the DID
 * @returns {string} - the key
 */
const lastIdKey = (subscriberId) => `${LAST_KEY_PREFIX}:${subscriberId}`;

/**
 * Remember the newest delivered notification id (in memory and in storage).
 * @param {NotificationClient} client - the client
 * @param {number|null} id - the id
 * @returns {void}
 */
function setLastId(client, id) {
  client.lastId = id;
  storageSet(
    client.storage,
    lastIdKey(client.subscriberId),
    id == null ? null : String(id),
  );
}

/**
 * Show and pass on every notification not delivered yet.
 * @param {NotificationClient} client - the client
 * @param {object[]} received - notifications from the stream or a catch-up
 * @returns {void}
 */
function deliverNotifications(client, received) {
  const { fresh, lastId: newestId } = mergeNotifications(
    client.lastId,
    received,
  );
  setLastId(client, newestId);
  for (const notification of fresh) {
    showNotification(notification, client);
    client.onNotification(notification);
  }
}

/**
 * Fetch notifications missed while disconnected. The first run for a DID only records
 * a baseline (old notifications are not replayed as toasts).
 * @param {NotificationClient} client - the client
 * @returns {Promise<void>} - resolves once they are delivered (or nothing was fetched)
 */
async function catchUp(client) {
  const forSubscriber = client.subscriberId;
  if (!forSubscriber) return;
  try {
    const authToken = await client.getAuthToken(forSubscriber);
    if (!authToken || forSubscriber !== client.subscriberId) return;
    const { data: missedNotifications } = await client.api.notifications(
      forSubscriber,
      client.lastId,
      authToken,
    );
    if (forSubscriber !== client.subscriberId) return;
    if (client.lastId == null)
      setLastId(
        client,
        mergeNotifications(null, missedNotifications).lastId ?? 0,
      );
    else deliverNotifications(client, missedNotifications);
  } catch {
    /* offline, or the token was refused; the next reconnect retries */
  }
}

/**
 * Close the live stream and cancel a pending reconnect.
 * @param {NotificationClient} client - the client
 * @returns {void}
 */
function disconnect(client) {
  clearTimeout(client.timer);
  client.eventSource?.close();
  client.eventSource = null;
}

/**
 * Try to connect again later, waiting longer after each failure.
 * @param {NotificationClient} client - the client
 * @returns {void}
 */
function scheduleReconnect(client) {
  clearTimeout(client.timer);
  client.timer = setTimeout(
    () => runInBackground(connect(client), "Reconnecting to notifications"),
    backoffMs(client.attempts++, client.baseDelayMs),
  );
}

/**
 * A one-time ticket for the watched account's stream, bought with a service auth
 * token (EventSource cannot send the token itself).
 * @param {NotificationClient} client - the client
 * @param {string} forSubscriber - the DID being watched when the attempt started
 * @returns {Promise<string|null>} - the ticket, or null when there is no token
 */
async function streamTicket(client, forSubscriber) {
  const authToken = await client.getAuthToken(forSubscriber);
  if (!authToken) return null;
  const issuedTicket = await client.api.notificationStreamTicket(
    forSubscriber,
    authToken,
  );
  return typeof issuedTicket?.ticket === "string" ? issuedTicket.ticket : null;
}

/**
 * Listen on a stream URL: catch up once it opens, deliver its messages, and reconnect
 * with backoff when it fails.
 * @param {NotificationClient} client - the client
 * @param {string} streamUrl - the stream URL, with its ticket
 * @returns {void}
 */
function openEventSource(client, streamUrl) {
  const eventSource = new client.EventSourceImpl(streamUrl);
  client.eventSource = eventSource;
  eventSource.onopen = () => {
    client.attempts = 0;
    runInBackground(catchUp(client), "Catching up on notifications");
  };
  eventSource.onmessage = (message) => {
    try {
      deliverNotifications(client, [JSON.parse(message.data)]);
    } catch {
      /* ignore a malformed message */
    }
  };
  eventSource.onerror = () => {
    disconnect(client);
    scheduleReconnect(client);
  };
}

/**
 * Open the live stream for the watched account (a no-op when one is open or opening).
 * @param {NotificationClient} client - the client
 * @returns {Promise<void>} - resolves once the stream is opening, or the attempt failed
 *   (a reconnect is then scheduled)
 */
async function connect(client) {
  if (!client.EventSourceImpl || !client.subscriberId) return;
  if (client.eventSource || client.connecting) return;
  clearTimeout(client.timer);
  client.connecting = true;
  const forSubscriber = client.subscriberId;
  try {
    const ticket = await streamTicket(client, forSubscriber);
    // Stop when logged out (no ticket), or the watched account changed meanwhile.
    if (!ticket || forSubscriber !== client.subscriberId || client.eventSource)
      return;
    openEventSource(
      client,
      client.api.notificationStreamUrl(forSubscriber, ticket),
    );
  } catch {
    scheduleReconnect(client);
  } finally {
    client.connecting = false;
  }
}

/**
 * Start (or keep) the stream for a DID, or stop it for null. Switching DIDs reconnects.
 * @param {NotificationClient} client - the client
 * @param {unknown} id - the subscriber's DID, or null
 * @returns {void}
 */
function watch(client, id) {
  const nextSubscriberId = typeof id === "string" && id ? id : null;
  if (nextSubscriberId !== client.subscriberId) {
    disconnect(client);
    client.subscriberId = nextSubscriberId;
    client.attempts = 0;
    client.lastId = nextSubscriberId
      ? parseLastId(storageGet(client.storage, lastIdKey(nextSubscriberId)))
      : null;
  }
  if (client.subscriberId)
    runInBackground(connect(client), "Connecting to live notifications");
}

/**
 * Ask for system-notification permission once per browser (first subscribe).
 * @param {NotificationClient} client - the client
 * @returns {Promise<void>} - resolves once the user answered (or it was not asked)
 */
async function askPermissionOnce({ NotificationImpl, storage }) {
  if (!NotificationImpl || NotificationImpl.permission !== "default") return;
  if (storageGet(storage, ASKED_KEY)) return;
  storageSet(storage, ASKED_KEY, "1");
  try {
    await NotificationImpl.requestPermission();
  } catch {
    /* ignore */
  }
}

/**
 * Create the notification client. Call `watch(did)` while the user has subscriptions and
 * `watch(null)` otherwise.
 * @param {{api: {notifications(id: string, since: number|null, authToken: string):
 *   Promise<{data: any}>, notificationStreamTicket(id: string, authToken: string):
 *   Promise<{ticket: string}>, notificationStreamUrl(id: string, ticket: string):
 *   string}, getAuthToken: (subscriberId: string) => Promise<string|null>,
 *   storage?: Storage|null, EventSourceImpl?: typeof EventSource|null,
 *   NotificationImpl?: typeof Notification|null, toast?: (message: string) => void,
 *   onNotification?: (notification: object) => void, baseDelayMs?: number}} options -
 *   `getAuthToken` returns a fresh service auth token for that DID, or null when it
 *   cannot (e.g. logged out), in which case nothing is fetched
 * @returns {{watch(subscriberId: string|null): void, reconnectNow(): void,
 *   catchUp(): Promise<void>, askPermissionOnce(): Promise<void>, disconnect(): void,
 *   readonly subscriberId: string|null}} - the client
 * @throws {TypeError} when getAuthToken is missing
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
}) {
  if (typeof getAuthToken !== "function")
    throw new TypeError("createNotifications needs getAuthToken");
  /** @type {NotificationClient} */
  const client = {
    api,
    getAuthToken,
    storage,
    EventSourceImpl,
    NotificationImpl,
    toast,
    onNotification,
    baseDelayMs,
    subscriberId: null,
    lastId: null,
    eventSource: null,
    connecting: false,
    attempts: 0,
    timer: null,
  };
  return {
    watch: (id) => watch(client, id),
    /** Reconnect immediately (e.g. on the window "online" event). */
    reconnectNow() {
      client.attempts = 0;
      disconnect(client);
      runInBackground(connect(client), "Reconnecting to notifications");
    },
    catchUp: () => catchUp(client),
    askPermissionOnce: () => askPermissionOnce(client),
    disconnect: () => disconnect(client),
    get subscriberId() {
      return client.subscriberId;
    },
  };
}
