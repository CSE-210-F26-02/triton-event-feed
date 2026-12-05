/**
 * The live notification stream of one subscriber (their DID), as an explicit state
 * machine:
 *
 *   idle ──connect──▶ connecting ──ticket──▶ open ──stream failed──▶ waiting-to-reconnect
 *    ▲                    │ no ticket / account changed: idle            │
 *    │                    └─ request failed ──▶ waiting-to-reconnect ◀──┘
 *    └──────────── stop (watch another account, disconnect) ─────────── timer: connect
 *
 * - connecting: a stream ticket is being bought (notificationRequests.js). An attempt
 *   that finishes for an account no longer watched returns to idle and connects for the
 *   account watched now.
 * - open: an EventSource exists (opening or open). Once it opens, the client catches up
 *   on anything missed while disconnected, then delivers each streamed notification.
 * - waiting-to-reconnect: a reconnect is scheduled, waiting longer after each failure.
 *
 * The client only decides which notifications are new (lastSeenNotifications.js); it
 * hands each one to `deliver` (liveNotifications.js shows it through the presenter and
 * tells the app). Its collaborators are injected, so tests drive it with fakes.
 * @module subscriptions/notificationClient
 */
import { runInBackground } from "../util.js";
import { mergeNotifications } from "./lastSeenNotifications.js";

/** The states of a NotificationStreamClient (see the module comment). */
export const NOTIFICATION_CONNECTION_STATE = Object.freeze({
  idle: "idle",
  connecting: "connecting",
  open: "open",
  waitingToReconnect: "waiting-to-reconnect",
});

/** Default first reconnect delay, in milliseconds (doubles each attempt). */
export const DEFAULT_BASE_DELAY_MS = 1000;
/** Longest wait between reconnect attempts, in milliseconds. */
export const MAX_BACKOFF_MS = 30000;
/** Growth factor of the reconnect delay after each failed attempt. */
const BACKOFF_GROWTH_FACTOR = 2;
/** The id a first catch-up records when the account has no notifications yet. */
const EMPTY_HISTORY_BASELINE_ID = 0;

/**
 * Backoff delay for reconnect attempt `attempt` (0-based): 1s, 2s, 4s… capped.
 * @param {number} attempt - how many attempts failed before this one
 * @param {number} [baseMs] - the first delay, in milliseconds
 * @param {number} [maxMs] - the longest delay, in milliseconds
 * @returns {number} - the delay before this attempt, in milliseconds
 */
export function backoffMs(
  attempt,
  baseMs = DEFAULT_BASE_DELAY_MS,
  maxMs = MAX_BACKOFF_MS,
) {
  return Math.min(maxMs, baseMs * BACKOFF_GROWTH_FACTOR ** attempt);
}

/**
 * Turn whatever `watch` was given into a subscriber id.
 * @param {unknown} candidateSubscriberId - a DID, or anything else for "nobody"
 * @returns {string|null} - the DID, or null
 */
const toSubscriberId = (candidateSubscriberId) =>
  typeof candidateSubscriberId === "string" && candidateSubscriberId
    ? candidateSubscriberId
    : null;

/**
 * Check the client's collaborators before using them.
 * @param {{requests: object, lastSeenStore: object, deliver: unknown,
 *   baseDelayMs: unknown}} options - the constructor's options, defaults filled in
 * @returns {void}
 * @throws {TypeError} when one is missing or of the wrong kind
 */
function assertClientOptions(options) {
  const { requests, lastSeenStore, deliver, baseDelayMs } = options;
  if (typeof requests?.buyStreamTicket !== "function")
    throw new TypeError("NotificationStreamClient needs notification requests");
  if (typeof lastSeenStore?.read !== "function")
    throw new TypeError("NotificationStreamClient needs a last-seen store");
  if (typeof deliver !== "function")
    throw new TypeError("NotificationStreamClient needs a deliver function");
  if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0)
    throw new TypeError(
      "NotificationStreamClient needs a delay of 0 ms or more",
    );
}

/** One subscriber's live notification stream (see the module comment). */
export class NotificationStreamClient {
  /** @type {ReturnType<typeof import('./notificationRequests.js').createNotificationRequests>} */
  #requests;
  /** @type {ReturnType<typeof import('./lastSeenNotifications.js').createLastSeenNotificationStore>} */
  #lastSeenStore;
  /** @type {typeof EventSource|null} opens the live stream; null: not supported */
  #EventSourceImplementation;
  /** @type {(notification: object) => void} shows and passes on one notification */
  #deliver;
  /** @type {number} the first reconnect delay, in milliseconds */
  #baseDelayMs;
  /** @type {string} one of NOTIFICATION_CONNECTION_STATE */
  #state = NOTIFICATION_CONNECTION_STATE.idle;
  /** @type {string|null} the watched DID, or null */
  #subscriberId = null;
  /** @type {number|null} the newest notification id delivered, or null */
  #lastSeenId = null;
  /** @type {EventSource|null} the stream while open, or null */
  #eventSource = null;
  /** @type {number} failed connects since the last success */
  #failedAttempts = 0;
  /** @type {ReturnType<typeof setTimeout>|null} the pending reconnect */
  #reconnectTimer = null;

  /**
   * Create the client, idle and watching nobody.
   * @param {{requests: object, lastSeenStore: object,
   *   EventSourceImplementation?: typeof EventSource|null,
   *   deliver: (notification: object) => void, baseDelayMs?: number}} options -
   *   `requests` from createNotificationRequests, `lastSeenStore` from
   *   createLastSeenNotificationStore, `deliver` is told about each new notification
   * @throws {TypeError} when a collaborator is missing (see assertClientOptions)
   */
  constructor({
    requests,
    lastSeenStore,
    EventSourceImplementation = null,
    deliver,
    baseDelayMs = DEFAULT_BASE_DELAY_MS,
  }) {
    assertClientOptions({ requests, lastSeenStore, deliver, baseDelayMs });
    this.#requests = requests;
    this.#lastSeenStore = lastSeenStore;
    this.#EventSourceImplementation = EventSourceImplementation;
    this.#deliver = deliver;
    this.#baseDelayMs = baseDelayMs;
  }

  /**
   * The current state.
   * @returns {string} - one of NOTIFICATION_CONNECTION_STATE
   */
  get state() {
    return this.#state;
  }

  /**
   * The watched account.
   * @returns {string|null} - its DID, or null when watching nobody
   */
  get subscriberId() {
    return this.#subscriberId;
  }

  /**
   * Start (or keep) the stream for a DID, or stop it for null. Switching DIDs reconnects.
   * @param {unknown} candidateSubscriberId - the subscriber's DID, or null
   * @returns {void}
   */
  watch(candidateSubscriberId) {
    const nextSubscriberId = toSubscriberId(candidateSubscriberId);
    if (nextSubscriberId !== this.#subscriberId)
      this.#switchSubscriber(nextSubscriberId);
    if (this.#subscriberId)
      runInBackground(this.#connect(), "Connecting to live notifications");
  }

  /**
   * Reconnect at once, forgetting earlier failures (e.g. on the window "online" event).
   * @returns {void}
   */
  reconnectNow() {
    this.#failedAttempts = 0;
    this.#stop();
    runInBackground(this.#connect(), "Reconnecting to notifications");
  }

  /**
   * Close the stream and cancel a pending reconnect (the account stays watched).
   * @returns {void}
   */
  disconnect() {
    this.#stop();
  }

  /**
   * Fetch the notifications missed while disconnected and deliver them. The first run
   * for a DID only records a baseline (old notifications are not replayed as toasts).
   * @returns {Promise<void>} - resolves once they are delivered (or nothing was fetched)
   */
  async catchUp() {
    const forSubscriber = this.#subscriberId;
    if (!forSubscriber) return;
    try {
      const fetched = await this.#requests.fetchMissedNotifications(
        forSubscriber,
        this.#lastSeenId,
        () => forSubscriber === this.#subscriberId,
      );
      if (!fetched) return;
      if (this.#lastSeenId == null)
        this.#recordBaseline(fetched.missedNotifications);
      else this.#deliverNotifications(fetched.missedNotifications);
    } catch {
      /* offline, or the token was refused; the next reconnect retries */
    }
  }

  // ---- transitions ------------------------------------------------------------------

  /**
   * Watch another account: stop the stream and load that account's last seen id.
   * @param {string|null} nextSubscriberId - the DID, or null for nobody
   * @returns {void}
   */
  #switchSubscriber(nextSubscriberId) {
    this.#stop();
    this.#subscriberId = nextSubscriberId;
    this.#failedAttempts = 0;
    this.#lastSeenId = nextSubscriberId
      ? this.#lastSeenStore.read(nextSubscriberId)
      : null;
  }

  /**
   * Any state → idle: close the stream and cancel a pending reconnect. A ticket being
   * bought is not cancelled: that attempt ends by itself (so the state stays
   * "connecting" until then), and when the watched account changed meanwhile it drops
   * its ticket and connects for the account watched now (#connectForCurrentSubscriber).
   * @returns {void}
   */
  #stop() {
    clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
    this.#eventSource?.close();
    this.#eventSource = null;
    if (this.#state !== NOTIFICATION_CONNECTION_STATE.connecting)
      this.#state = NOTIFICATION_CONNECTION_STATE.idle;
  }

  /**
   * Whether a connect may start: someone is watched, the browser has EventSource, and
   * no stream is open or being opened.
   * @returns {boolean} - true when idle or waiting to reconnect
   */
  #canStartConnecting() {
    if (!this.#EventSourceImplementation || !this.#subscriberId) return false;
    return (
      this.#state === NOTIFICATION_CONNECTION_STATE.idle ||
      this.#state === NOTIFICATION_CONNECTION_STATE.waitingToReconnect
    );
  }

  /**
   * idle / waiting-to-reconnect → connecting → open (or idle, or waiting-to-reconnect).
   * @returns {Promise<void>} - resolves once the stream is opening, or the attempt ended
   */
  async #connect() {
    if (!this.#canStartConnecting()) return;
    clearTimeout(this.#reconnectTimer);
    this.#state = NOTIFICATION_CONNECTION_STATE.connecting;
    const forSubscriber = this.#subscriberId;
    try {
      const ticket = await this.#requests.buyStreamTicket(forSubscriber);
      this.#state = NOTIFICATION_CONNECTION_STATE.idle;
      if (forSubscriber !== this.#subscriberId)
        return this.#connectForCurrentSubscriber();
      // Stop when logged out (no ticket).
      if (ticket)
        this.#openStream(this.#requests.streamUrl(forSubscriber, ticket));
    } catch {
      this.#state = NOTIFICATION_CONNECTION_STATE.idle;
      if (forSubscriber !== this.#subscriberId)
        this.#connectForCurrentSubscriber();
      else if (this.#subscriberId) this.#waitToReconnect();
    }
  }

  /**
   * connecting → idle → connecting: an attempt finished for an account that is no longer
   * watched. Its ticket (or failure) is dropped, and a connect starts for the account
   * watched now, whose own connect was skipped while the attempt was running.
   * @returns {void}
   */
  #connectForCurrentSubscriber() {
    if (this.#subscriberId)
      runInBackground(this.#connect(), "Connecting to live notifications");
  }

  /**
   * → open: listen on a stream URL.
   * @param {string} streamUrl - the stream URL, with its ticket
   * @returns {void}
   */
  #openStream(streamUrl) {
    const eventSource = new this.#EventSourceImplementation(streamUrl);
    this.#eventSource = eventSource;
    this.#state = NOTIFICATION_CONNECTION_STATE.open;
    eventSource.onopen = () => this.#handleStreamOpened(eventSource);
    eventSource.onmessage = (message) =>
      this.#handleStreamMessage(eventSource, message);
    eventSource.onerror = () => this.#handleStreamFailed(eventSource);
  }

  /**
   * → waiting-to-reconnect: try again later, waiting longer after each failure.
   * @returns {void}
   */
  #waitToReconnect() {
    clearTimeout(this.#reconnectTimer);
    this.#state = NOTIFICATION_CONNECTION_STATE.waitingToReconnect;
    const delayMs = backoffMs(this.#failedAttempts++, this.#baseDelayMs);
    this.#reconnectTimer = setTimeout(
      () => runInBackground(this.#connect(), "Reconnecting to notifications"),
      delayMs,
    );
  }

  // ---- stream events ----------------------------------------------------------------

  /**
   * Whether an event came from the stream that is open now (not a closed one).
   * @param {EventSource} eventSource - the stream that fired the event
   * @returns {boolean} - true for the current stream
   */
  #isCurrentStream(eventSource) {
    return eventSource === this.#eventSource;
  }

  /**
   * The stream opened: forget earlier failures and catch up on what was missed.
   * @param {EventSource} eventSource - the stream that opened
   * @returns {void}
   */
  #handleStreamOpened(eventSource) {
    if (!this.#isCurrentStream(eventSource)) return;
    this.#failedAttempts = 0;
    runInBackground(this.catchUp(), "Catching up on notifications");
  }

  /**
   * The stream sent a notification: deliver it unless it was delivered already.
   * @param {EventSource} eventSource - the stream that sent it
   * @param {{data: string}} message - the message, JSON in `data`
   * @returns {void}
   */
  #handleStreamMessage(eventSource, message) {
    if (!this.#isCurrentStream(eventSource)) return;
    try {
      this.#deliverNotifications([JSON.parse(message?.data)]);
    } catch {
      /* ignore a malformed message */
    }
  }

  /**
   * open → waiting-to-reconnect: the stream failed.
   * @param {EventSource} eventSource - the stream that failed
   * @returns {void}
   */
  #handleStreamFailed(eventSource) {
    if (!this.#isCurrentStream(eventSource)) return;
    this.#stop();
    this.#waitToReconnect();
  }

  // ---- delivery ---------------------------------------------------------------------

  /**
   * Deliver every notification not delivered yet, oldest first.
   * @param {unknown} receivedNotifications - from the stream or a catch-up
   * @returns {void}
   */
  #deliverNotifications(receivedNotifications) {
    const { fresh, lastId: newestId } = mergeNotifications(
      this.#lastSeenId,
      receivedNotifications,
    );
    this.#rememberLastSeenId(newestId);
    for (const notification of fresh) this.#deliver(notification);
  }

  /**
   * First catch-up for an account: remember its newest notification without showing
   * any (they are old history).
   * @param {unknown} missedNotifications - what the backend sent
   * @returns {void}
   */
  #recordBaseline(missedNotifications) {
    const { lastId: newestId } = mergeNotifications(null, missedNotifications);
    this.#rememberLastSeenId(newestId ?? EMPTY_HISTORY_BASELINE_ID);
  }

  /**
   * Remember the newest delivered notification id, in memory and in storage.
   * @param {number|null} notificationId - the id
   * @returns {void}
   */
  #rememberLastSeenId(notificationId) {
    this.#lastSeenId = notificationId;
    this.#lastSeenStore.write(this.#subscriberId, notificationId);
  }
}
