/**
 * "My subscriptions" page (#19): the signed-in user's subscribed upcoming events, shown in
 * the same pane as the event detail (it replaces the map while open).
 *
 * The subscribed URIs come from the subscription records in the user's own account
 * (subscriptions/subscriptionStore.js). Each event is taken
 * from the feed when it is already loaded, otherwise fetched with GET /api/event.
 *
 * Ended events are left out (the page lists upcoming events). Events that no longer
 * exist or failed to load are listed separately so the user can still unsubscribe.
 * @module views/subscriptionsView
 */
import { createElementTree } from "../dom.js";
import { isEnded } from "../events/eventStatus.js";
import { isPlainObject } from "../lexicon/eventView.js";
import { renderCard } from "./list/eventCard.js";
import { renderPrivacyNote } from "./subscribeButton.js";
import { REQUIRES_CONNECTION_DATASET } from "./connectionRequired.js";

/** Prefix for card ids on this page (the feed uses the default prefix). */
const CARD_ID_PREFIX = "subscription";
/** Id of the visible privacy note on this page. */
const PRIVACY_NOTE_ID = "subscriptions-privacy-note";
/** GET /api/event statuses that mean the event no longer exists. */
const GONE_STATUSES = new Set([400, 404]);
/** Ids of the page title and of the "Unavailable events" heading. */
const SUBSCRIPTIONS_TITLE_ID = "subscriptions-title";
const UNAVAILABLE_HEADING_ID = "subscriptions-unavailable";

export const SUBSCRIPTIONS_TITLE = "My subscriptions";
export const LOGGED_OUT_TEXT =
  "Log in with Bluesky to see the events you've subscribed to.";
export const EMPTY_TEXT =
  "You haven't subscribed to any upcoming events yet. Open an event and press Subscribe.";
export const LOADING_TEXT = "Loading your subscriptions…";
export const UNAVAILABLE_TITLE = "Unavailable events";

/**
 * @typedef {{event: object} | {gone: true} | {failed: true}} LoadedEntry
 * What is known about one subscribed event URI.
 */

/**
 * Pure: split subscribed URIs into upcoming events (soonest first), unavailable URIs
 * (gone or failed), and how many are still loading. Ended events are dropped.
 * @param {Iterable<string>} uris subscribed event URIs
 * @param {Map<string, LoadedEntry>} loaded - the fetched events (or failures), by URI
 * @param {Date} now - the current time, to drop ended events
 * @returns {{upcoming: object[], unavailable: string[], loading: number}} - the parts
 */
export function partitionSubscriptions(uris, loaded, now) {
  const upcoming = [];
  const unavailable = [];
  let loading = 0;
  for (const uri of uris) {
    const entry = loaded.get(uri);
    if (!entry) loading++;
    else if (entry.event) {
      if (!isEnded(entry.event, now)) upcoming.push(entry.event);
    } else unavailable.push(uri);
  }
  const startOf = (event) =>
    Date.parse(event.startsAt) || Number.POSITIVE_INFINITY;
  upcoming.sort(
    (firstEvent, secondEvent) => startOf(firstEvent) - startOf(secondEvent),
  );
  return { upcoming, unavailable, loading };
}

/**
 * Load one subscribed event: the feed copy if present, else GET /api/event.
 * @param {string} uri - the subscribed event's AT URI
 * @param {{api: {getEvent(uri: string): Promise<{data: any}>},
 *   findEvent: (uri: string) => object|null}} sources - the AppView client, and a lookup
 *   in the events already listed
 * @returns {Promise<LoadedEntry>} - the event, or why it is unavailable
 */
export async function loadSubscribedEvent(uri, { api, findEvent }) {
  const cached = findEvent(uri);
  if (isPlainObject(cached)) return { event: cached };
  try {
    const result = await api.getEvent(uri);
    const fetchedEvent = result?.data;
    if (!isPlainObject(fetchedEvent)) return { gone: true };
    return {
      event:
        typeof fetchedEvent.uri === "string"
          ? fetchedEvent
          : { ...fetchedEvent, uri },
    };
  } catch (error) {
    return GONE_STATUSES.has(error?.status) ? { gone: true } : { failed: true };
  }
}

/**
 * One unavailable subscription: a link to the event page plus an Unsubscribe button.
 * @param {string} uri - the subscribed event's AT URI
 * @param {{onOpen: (uri: string) => void, onUnsubscribe: (uri: string) => void}} dependencies
 *   - opens the event page; removes the subscription
 * @returns {HTMLElement} - the list item
 */
const renderUnavailable = (uri, dependencies) =>
  createElementTree(
    "li",
    { class: "subscriptions__unavailable", dataset: { uri } },
    createElementTree(
      "button",
      {
        type: "button",
        class: "linklike",
        onclick: () => dependencies.onOpen(uri),
      },
      "An event that couldn't be loaded",
    ),
    createElementTree(
      "button",
      {
        type: "button",
        class: "button",
        dataset: { action: "unsubscribe", ...REQUIRES_CONNECTION_DATASET },
        onclick: () => dependencies.onUnsubscribe(uri),
      },
      "Unsubscribe",
    ),
  );

/**
 * The "Unavailable events" section: subscriptions whose event is gone or failed to load.
 * @param {string[]} unavailable - their event URIs
 * @param {SubscriptionsViewDependencies} dependencies - opens an event; unsubscribes
 * @returns {HTMLElement} - the section
 */
const renderUnavailableSection = (unavailable, dependencies) =>
  createElementTree(
    "section",
    { class: "detail__section", "aria-labelledby": UNAVAILABLE_HEADING_ID },
    createElementTree("h3", { id: UNAVAILABLE_HEADING_ID }, UNAVAILABLE_TITLE),
    createElementTree(
      "ul",
      { class: "subscriptions__unavailable-list" },
      unavailable.map((uri) => renderUnavailable(uri, dependencies)),
    ),
  );

/**
 * The list (or empty / loading state) for a logged-in user.
 * @param {{upcoming: object[], unavailable: string[], loading: number}} partition - the
 *   subscriptions, split by partitionSubscriptions
 * @param {Set<string>} subscribed - the subscribed event URIs
 * @param {SubscriptionsViewDependencies} dependencies - the view's callbacks
 * @param {Date} now - the current time, for the cards' status badges
 * @returns {(HTMLElement|false)[]} - the page content (false entries are skipped)
 */
function renderSubscribedContent(partition, subscribed, dependencies, now) {
  const { upcoming, unavailable, loading } = partition;
  const cardOptions = {
    subscribed,
    now,
    idPrefix: CARD_ID_PREFIX,
    onOpen: dependencies.onOpen,
    onToggleSubscribe: dependencies.onToggleSubscribe,
  };
  const nothing = !upcoming.length && !unavailable.length && !loading;
  return [
    upcoming.length > 0 &&
      createElementTree(
        "div",
        { class: "grid subscriptions__list" },
        upcoming.map((event) => renderCard(event, cardOptions)),
      ),
    loading > 0 &&
      createElementTree(
        "p",
        { class: "loading", role: "status" },
        LOADING_TEXT,
      ),
    nothing && createElementTree("p", { class: "empty" }, EMPTY_TEXT),
    unavailable.length > 0 &&
      renderUnavailableSection(unavailable, dependencies),
  ];
}

/**
 * What a logged-out visitor sees: why to log in, and the Log in button.
 * @param {SubscriptionsViewDependencies} dependencies - opens the login dialog
 * @returns {HTMLElement[]} - the text and the button
 */
const renderLoggedOutContent = (dependencies) => [
  createElementTree("p", null, LOGGED_OUT_TEXT),
  createElementTree(
    "button",
    {
      type: "button",
      class: "button button--gold",
      dataset: { action: "login" },
      onclick: () => dependencies.onLogin(),
    },
    "Log in",
  ),
];

/**
 * Render the whole page.
 * @param {{loggedIn: boolean, parts?: object, subscribed?: Set<string>, now: Date}} state
 *   - whether someone is logged in, their subscriptions split up, and the current time
 * @param {SubscriptionsViewDependencies} dependencies - the view's callbacks
 * @returns {HTMLElement} - the page
 */
export function renderSubscriptionsPage(state, dependencies) {
  const body = state.loggedIn
    ? renderSubscribedContent(
        state.parts,
        state.subscribed,
        dependencies,
        state.now,
      )
    : renderLoggedOutContent(dependencies);
  return createElementTree(
    "article",
    {
      class: "detail subscriptions",
      "aria-labelledby": SUBSCRIPTIONS_TITLE_ID,
    },
    createElementTree(
      "div",
      { class: "detail__toolbar" },
      createElementTree(
        "button",
        {
          type: "button",
          class: "button",
          onclick: () => dependencies.onClose(),
        },
        "← Back to map",
      ),
    ),
    createElementTree(
      "h2",
      { id: SUBSCRIPTIONS_TITLE_ID, class: "detail__title", tabindex: "-1" },
      SUBSCRIPTIONS_TITLE,
    ),
    renderPrivacyNote(PRIVACY_NOTE_ID),
    body,
  );
}

/**
 * Fetch the subscribed events that are neither loaded nor already in flight, marking
 * them in flight meanwhile so overlapping refreshes don't fetch them twice.
 * @param {Iterable<string>} subscribed - the subscribed event URIs
 * @param {Map<string, LoadedEntry>} loaded - the events fetched so far
 * @param {Set<string>} inFlight - the URIs being fetched (mutated while fetching)
 * @param {Parameters<typeof loadSubscribedEvent>[1]} loadDependencies - passed to
 *   loadSubscribedEvent
 * @returns {Promise<Map<string, LoadedEntry>>} - what was fetched (empty if nothing was)
 */
async function fetchMissing(subscribed, loaded, inFlight, loadDependencies) {
  const missing = [...subscribed].filter(
    (uri) => !loaded.has(uri) && !inFlight.has(uri),
  );
  for (const uri of missing) inFlight.add(uri);
  const loadedEntries = await Promise.all(
    missing.map((uri) => loadSubscribedEvent(uri, loadDependencies)),
  );
  for (const uri of missing) inFlight.delete(uri);
  return new Map(missing.map((uri, index) => [uri, loadedEntries[index]]));
}

/**
 * @typedef {object} SubscriptionsViewDependencies
 * @property {{getEvent(uri: string): Promise<{data: any}>}} api - the AppView client
 * @property {() => Set<string>} getSubscribed - the subscribed event URIs
 * @property {() => boolean} isLoggedIn - whether someone is logged in
 * @property {(uri: string) => object|null} [findEvent] - the feed copy of an event
 * @property {() => void} onLogin - opens the login dialog
 * @property {() => void} onClose - closes the page
 * @property {(uri: string) => void} onOpen - opens an event's detail page
 * @property {(event: object) => void} onToggleSubscribe - subscribes or unsubscribes
 * @property {(uri: string) => void} onUnsubscribe - for events that couldn't be loaded
 * @property {() => Date} [now] - the current time
 */

/**
 * @typedef {object} SubscriptionsPage
 * @property {HTMLElement} root - the element the page is drawn in
 * @property {SubscriptionsViewDependencies} dependencies - with findEvent and now set
 * @property {Map<string, LoadedEntry>} loaded - the events fetched, kept while open
 * @property {boolean} isOpen - whether the page is shown
 * @property {number} generation - bumped on open/close so stale loads are discarded
 * @property {Set<string>} inFlight - URIs being fetched in the current generation
 */

/**
 * Render the page from current state, keeping focus on the title if it had it.
 * @param {SubscriptionsPage} page - the page controller's state
 * @returns {void} - nothing; the page is redrawn in place
 */
function paintPage({ root, dependencies, loaded }) {
  const hadFocus = document.activeElement?.id === SUBSCRIPTIONS_TITLE_ID;
  const subscribed = dependencies.getSubscribed();
  const now = dependencies.now();
  const pageElement = renderSubscriptionsPage(
    {
      loggedIn: dependencies.isLoggedIn(),
      parts: partitionSubscriptions(subscribed, loaded, now),
      subscribed,
      now,
    },
    dependencies,
  );
  root.replaceChildren(pageElement);
  if (hadFocus)
    pageElement.querySelector(`#${SUBSCRIPTIONS_TITLE_ID}`)?.focus();
}

/**
 * Re-render now, then fetch subscribed events that are neither loaded nor already
 * being fetched, and render again once they arrive (unless the page was closed or
 * reopened meanwhile).
 * @param {SubscriptionsPage} page - the page controller's state
 * @returns {Promise<void>} - resolves once the fetched events are shown
 */
async function refreshPage(page) {
  if (!page.isOpen) return;
  paintPage(page);
  const { dependencies } = page;
  if (!dependencies.isLoggedIn()) return;
  const startedGeneration = page.generation;
  const fetched = await fetchMissing(
    dependencies.getSubscribed(),
    page.loaded,
    page.inFlight,
    { api: dependencies.api, findEvent: dependencies.findEvent },
  );
  if (!fetched.size || startedGeneration !== page.generation || !page.isOpen)
    return;
  for (const [uri, entry] of fetched) page.loaded.set(uri, entry);
  paintPage(page);
}

/**
 * Start a new generation: forget loaded events and in-flight fetches.
 * @param {SubscriptionsPage} page - the page controller's state
 * @returns {void}
 */
function resetPage(page) {
  page.generation++;
  page.inFlight = new Set();
  page.loaded.clear();
}

/**
 * Show the page with fresh data and focus its title.
 * @param {SubscriptionsPage} page - the page controller's state
 * @returns {Promise<void>} - resolves once the subscribed events are shown
 */
async function openPage(page) {
  page.isOpen = true;
  resetPage(page);
  const pending = refreshPage(page);
  page.root.querySelector(`#${SUBSCRIPTIONS_TITLE_ID}`)?.focus();
  await pending;
}

/**
 * Clear the pane and drop loaded events.
 * @param {SubscriptionsPage} page - the page controller's state
 * @returns {void}
 */
function closePage(page) {
  page.isOpen = false;
  resetPage(page);
  page.root.replaceChildren();
}

/**
 * Create the My subscriptions controller.
 * @param {HTMLElement} root - the element the page is drawn in
 * @param {SubscriptionsViewDependencies} dependencies - the view's services and callbacks
 * @returns {{open(): Promise<void>, refresh(): Promise<void>, close(): void,
 *   readonly isOpen: boolean}} - the controller
 */
export function createSubscriptionsView(root, dependencies) {
  /** @type {SubscriptionsPage} */
  const page = {
    root,
    dependencies: {
      ...dependencies,
      findEvent: dependencies.findEvent ?? (() => null),
      now: dependencies.now ?? (() => new Date()),
    },
    loaded: new Map(),
    isOpen: false,
    generation: 0,
    inFlight: new Set(),
  };
  return {
    open: () => openPage(page),
    refresh: () => refreshPage(page),
    close: () => closePage(page),
    get isOpen() {
      return page.isOpen;
    },
  };
}
