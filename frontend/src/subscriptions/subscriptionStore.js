/**
 * Event subscriptions (#19): "notify me when this event changes".
 *
 * On the AT Protocol network each user's data lives in their own account, stored on a
 * server they choose (their "PDS"). So a subscription is not a row in our database: it
 * is an app.communitymap.subscription record (a small JSON document) saved in the
 * subscriber's own account. Subscribing saves one (createRecord), unsubscribing deletes
 * it (deleteRecord), and the list is read back with com.atproto.repo.listRecords.
 * Because the records live in the user's account, subscriptions survive reloads and
 * follow the user to other devices and apps. Like every AT Protocol record, they are
 * public. Building and reading the records: subscriptionRecords.js.
 *
 * The backend's indexer reads the same records from the network (Jetstream), so it
 * knows to notify this account (by its DID) when a subscribed event changes; see
 * liveNotifications.js. Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module subscriptions/subscriptionStore
 */
import { SUBSCRIPTION_ERROR, SubscriptionError } from "./subscriptionErrors.js";
import {
  createdRecordKey,
  indexSubscriptionRecords,
  loadSubscriptionValidator,
  subscriptionRecordFor,
} from "./subscriptionRecords.js";

/** Shown when someone subscribes while logged out. */
const LOGIN_REQUIRED_MESSAGE = "Log in to subscribe to events.";

/**
 * The part of the account writer (it saves records in the user's account, on their PDS)
 * this module needs. Every LoginMethod (src/login/) gets one from recordWriterFor.
 * @typedef {object} SubscriptionRepo
 * @property {string} did the logged-in user's permanent account id (DID)
 * @property {() => Promise<import('../records/accountWriter.js').ListedRecord[]>} listSubscriptions
 * @property {(record: object) => Promise<{uri: string, cid: string}>} createSubscription
 * @property {(recordKey: string) => Promise<unknown>} deleteSubscription
 */

/**
 * What the store needs.
 * @typedef {object} SubscriptionStoreOptions
 * @property {() => SubscriptionRepo|null} getRepo - the logged-in account writer, or
 *   null when logged out
 * @property {(subscribed: Set<string>) => void} [onChange] - told the subscribed event
 *   URIs after every change
 * @property {() => Date} [now] - the current time
 * @property {() => Promise<import('./subscriptionRecords.js').SubscriptionValidator>}
 *   [loadValidator] - gives the record check (default: loaded on first use)
 */

/**
 * Check the store's options before using them.
 * @param {SubscriptionStoreOptions} options - the options, defaults filled in
 * @returns {void}
 * @throws {TypeError} when one of them is not a function
 */
function assertStoreOptions({ getRepo, onChange, now, loadValidator }) {
  for (const [optionName, option] of Object.entries({
    getRepo,
    onChange,
    now,
    loadValidator,
  }))
    if (typeof option !== "function")
      throw new TypeError(
        `createSubscriptions needs ${optionName} to be a function`,
      );
}

/** The logged-in user's subscriptions, kept in step with their account. */
export class SubscriptionStore {
  /** @type {() => SubscriptionRepo|null} */
  #getRepo;
  /** @type {(subscribed: Set<string>) => void} */
  #onChange;
  /** @type {() => Date} */
  #now;
  /** @type {() => Promise<import('./subscriptionRecords.js').SubscriptionValidator>} */
  #loadValidator;
  /** @type {Map<string, string[]>} event URI → its subscription record keys */
  #recordKeysByEvent = new Map();
  /** @type {string|null} the DID whose records are loaded, or null */
  #ownerDid = null;
  /** @type {number} bumped by every load and clear, so a stale load is dropped */
  #loadSequence = 0;
  /** @type {Set<string>} event URIs with a request in flight */
  #pendingEventUris = new Set();

  /**
   * Create the store, empty.
   * @param {SubscriptionStoreOptions} options - see the typedef
   * @throws {TypeError} when an option is not a function
   */
  constructor({
    getRepo,
    onChange = () => {},
    now = () => new Date(),
    loadValidator = loadSubscriptionValidator,
  } = {}) {
    assertStoreOptions({ getRepo, onChange, now, loadValidator });
    this.#getRepo = getRepo;
    this.#onChange = onChange;
    this.#now = now;
    this.#loadValidator = loadValidator;
  }

  /**
   * The subscribed event URIs.
   * @returns {Set<string>} - a copy
   */
  get subscribed() {
    return new Set(this.#recordKeysByEvent.keys());
  }

  /**
   * The account whose subscriptions are loaded.
   * @returns {string|null} - its DID, or null
   */
  get ownerDid() {
    return this.#ownerDid;
  }

  /**
   * Whether an event is subscribed.
   * @param {string} uri - the event's AT URI
   * @returns {boolean} - true when subscribed
   */
  has(uri) {
    return this.#recordKeysByEvent.has(uri);
  }

  /**
   * Replace local state with the logged-in user's records (empty when logged out).
   * @returns {Promise<void>} - resolves once loaded (or superseded by a newer load)
   */
  async load() {
    const sequence = ++this.#loadSequence;
    const repo = this.#getRepo();
    const [listed, validateSubscription] = repo
      ? await Promise.all([repo.listSubscriptions(), this.#loadValidator()])
      : [[], null];
    if (sequence !== this.#loadSequence) return; // a newer load / clear won
    this.#recordKeysByEvent = repo
      ? indexSubscriptionRecords(listed, validateSubscription).recordKeysByEvent
      : new Map();
    this.#ownerDid = repo?.did ?? null;
    this.#announceChange();
  }

  /**
   * Subscribe to `event` (no-op when already subscribed or being subscribed).
   * @param {object} event - the EventView to subscribe to
   * @returns {Promise<boolean>} - true (subscribed)
   * @throws {SubscriptionError} loginRequired, eventEnded or invalidEvent
   */
  async subscribe(event) {
    const repo = this.#requireRepo();
    const uri = event?.uri;
    if (this.has(uri) || this.#pendingEventUris.has(uri)) return true;
    // Marked pending before the first await, so a second click while the record check
    // loads cannot save a second record.
    this.#pendingEventUris.add(uri);
    try {
      await this.#saveSubscriptionRecord(repo, event);
    } finally {
      this.#pendingEventUris.delete(uri);
    }
    this.#announceChange();
    return true;
  }

  /**
   * Delete every subscription record for `uri`.
   * @param {string} uri - the event's AT URI
   * @returns {Promise<boolean>} - false (not subscribed), or the current state while
   *   another request for the same event is in flight
   * @throws {SubscriptionError} loginRequired while logged out
   */
  async unsubscribe(uri) {
    const repo = this.#requireRepo();
    if (this.#pendingEventUris.has(uri)) return this.has(uri);
    this.#pendingEventUris.add(uri);
    try {
      await this.#deleteSubscriptionRecords(repo, uri);
    } finally {
      this.#pendingEventUris.delete(uri);
      this.#announceChange();
    }
    return false;
  }

  /**
   * Subscribe, or unsubscribe when already subscribed.
   * @param {object} event - the EventView
   * @returns {Promise<boolean>} - the new state (true: subscribed)
   */
  toggle(event) {
    return this.has(event?.uri)
      ? this.unsubscribe(event.uri)
      : this.subscribe(event);
  }

  /**
   * Forget everything (on logout); cancels an in-flight load.
   * @returns {void}
   */
  clear() {
    this.#loadSequence++;
    this.#recordKeysByEvent = new Map();
    this.#ownerDid = null;
    this.#announceChange();
  }

  /**
   * Tell onChange the subscribed event URIs.
   * @returns {void}
   */
  #announceChange() {
    this.#onChange(this.subscribed);
  }

  /**
   * The logged-in account writer, or an error asking the user to log in.
   * @returns {SubscriptionRepo} - the account writer
   * @throws {SubscriptionError} loginRequired while logged out
   */
  #requireRepo() {
    const repo = this.#getRepo();
    if (repo) return repo;
    throw new SubscriptionError(
      SUBSCRIPTION_ERROR.loginRequired,
      LOGIN_REQUIRED_MESSAGE,
    );
  }

  /**
   * Build, check and save the subscription record of an event, and remember its key.
   * @param {SubscriptionRepo} repo - the account writer
   * @param {object} event - the EventView
   * @returns {Promise<void>} - resolves once the record is saved and remembered
   */
  async #saveSubscriptionRecord(repo, event) {
    const record = subscriptionRecordFor(
      event,
      this.#now(),
      await this.#loadValidator(),
    );
    const recordKey = createdRecordKey(await repo.createSubscription(record));
    if (recordKey) this.#recordKeysByEvent.set(event.uri, [recordKey]);
    else await this.load(); // created, but the PDS gave no URI: re-list to learn its key
  }

  /**
   * Delete an event's subscription records one by one, forgetting each once deleted.
   * @param {SubscriptionRepo} repo - the account writer
   * @param {string} uri - the event's AT URI
   * @returns {Promise<void>} - resolves once every record is deleted
   */
  async #deleteSubscriptionRecords(repo, uri) {
    for (const recordKey of [...(this.#recordKeysByEvent.get(uri) ?? [])]) {
      await repo.deleteSubscription(recordKey);
      const remainingKeys =
        this.#recordKeysByEvent
          .get(uri)
          ?.filter((remainingKey) => remainingKey !== recordKey) ?? [];
      if (remainingKeys.length) this.#recordKeysByEvent.set(uri, remainingKeys);
      else this.#recordKeysByEvent.delete(uri);
    }
  }
}

/**
 * The plain-object face of a store, the shape app.js and the views use (its members
 * can be passed around without `this`).
 * @param {SubscriptionStore} store - the store
 * @returns {{load(): Promise<void>, subscribe(event: object): Promise<boolean>,
 *   unsubscribe(uri: string): Promise<boolean>, toggle(event: object): Promise<boolean>,
 *   clear(): void, has(uri: string): boolean, readonly subscribed: Set<string>,
 *   readonly ownerDid: string|null}} - the store's controls
 */
function subscriptionStoreControls(store) {
  return {
    load: () => store.load(),
    subscribe: (event) => store.subscribe(event),
    unsubscribe: (uri) => store.unsubscribe(uri),
    toggle: (event) => store.toggle(event),
    clear: () => store.clear(),
    has: (uri) => store.has(uri),
    get subscribed() {
      return store.subscribed;
    },
    get ownerDid() {
      return store.ownerDid;
    },
  };
}

/**
 * Create the subscription store.
 * @param {SubscriptionStoreOptions} options - see the typedef
 * @returns {ReturnType<typeof subscriptionStoreControls>} - the store's controls
 * @throws {TypeError} when an option is not a function
 */
export function createSubscriptions(options) {
  return subscriptionStoreControls(new SubscriptionStore(options));
}
