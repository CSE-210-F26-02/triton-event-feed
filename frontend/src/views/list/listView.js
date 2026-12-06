/**
 * Primary (accessible) list view: event cards (views/list/eventCard.js) grouped by day,
 * with "Load more" + IntersectionObserver infinite scroll, and empty / loading /
 * offline states.
 * @module views/list/listView
 */
import { createElementTree } from "../../dom.js";
import { groupByDay } from "../../events/eventDayGroups.js";
import { SORT_ORDERS, normalizeSortOrder } from "../../events/eventQuery.js";
import {
  LOAD_MORE_FOCUS_KEY,
  readFocusedKey,
  restoreFocusByKey,
} from "../focusKeys.js";
import { renderCard } from "./eventCard.js";

/** Heading (and its element id) of the single section used by the "newest" order. */
export const NEWEST_SECTION_TITLE = "Newest";
const NEWEST_SECTION_ID = "sort-newest";

/** Shown when there are no events to list. */
export const EMPTY_LIST_MESSAGE =
  "No events match your filters. Try clearing a tag or search.";

/**
 * Added to the offline notice when only some pages of the saved list were available
 * (events/eventsController.js marks the list `savedListIncomplete`).
 */
export const SAVED_LIST_INCOMPLETE_NOTE =
  "More events may appear once you're back online.";

/** How far below the screen "Load more" starts loading the next page. */
const LOAD_MORE_ROOT_MARGIN = "400px";

/**
 * The offline notice's first sentence while the browser is online but requests failed
 * (a poor connection), or while it is offline. Offline, the page's offline banner
 * (views/offlineBanner.js) already says so, so the notice only says how old the list is.
 */
export const STALE_NOTICE_LEADS = Object.freeze({
  poorConnection:
    "You're offline or the connection is poor — showing saved events",
  offline: "Saved events",
});

/** How the offline notice shows the time the saved copy was made. */
const SAVED_TIME_FORMAT = Object.freeze({ hour: "numeric", minute: "2-digit" });

/**
 * @typedef {{events: object[], hasMore?: boolean, loading?: boolean, stale?: boolean,
 *   savedAt?: number, savedListIncomplete?: boolean, offline?: boolean,
 *   error?: string|null, now?: Date,
 *   sort?: string} & import('./eventCard.js').CardOptions} ListState
 * `sort` is a events/eventQuery.js SORT_ORDERS value (missing / unknown means the
 * default order). `savedListIncomplete` adds SAVED_LIST_INCOMPLETE_NOTE to the offline
 * notice; `offline` (the browser reports no connection) shortens its first sentence to
 * STALE_NOTICE_LEADS.offline, as the offline banner already says the rest.
 */

/**
 * One titled section of event cards.
 * @param {string} sectionId - id of the section heading
 * @param {string} title - heading text
 * @param {object[]} events - the EventViews
 * @param {import('./eventCard.js').CardOptions} options - passed on to every card
 * @returns {HTMLElement} - the section, with its heading and cards
 */
function renderEventSection(sectionId, title, events, options) {
  return createElementTree(
    "section",
    { class: "day", "aria-labelledby": sectionId },
    createElementTree("h2", { class: "day__title", id: sectionId }, title),
    createElementTree(
      "div",
      { class: "grid" },
      events.map((event) => renderCard(event, options)),
    ),
  );
}

/**
 * Sections for the list. "newest" keeps the AppView's order in a single section (day
 * headings would repeat out of order); every other order groups cards by day.
 * @param {object[]} events - the EventViews, in the order to show them
 * @param {ListState} state - the list state (its sort order and card options)
 * @returns {HTMLElement[]} - the sections, in display order
 */
export function renderEventSections(events, state) {
  if (normalizeSortOrder(state.sort) === SORT_ORDERS.NEWEST)
    return [
      renderEventSection(
        NEWEST_SECTION_ID,
        NEWEST_SECTION_TITLE,
        events,
        state,
      ),
    ];
  return groupByDay(events, { now: state.now, locale: state.locale }).map(
    (dayGroup) =>
      renderEventSection(
        `day-${dayGroup.key}`,
        dayGroup.label,
        dayGroup.events,
        state,
      ),
  );
}

/**
 * The notice shown while the list comes from the offline cache.
 * @param {number|null|undefined} savedAt - when the copy was saved (milliseconds)
 * @param {{incomplete?: boolean, offline?: boolean}} [options] - incomplete: only some
 *   pages of the saved list were available, so the notice adds
 *   SAVED_LIST_INCOMPLETE_NOTE; offline: the browser reports no connection, so the
 *   notice starts with STALE_NOTICE_LEADS.offline
 * @returns {HTMLElement} - the notice
 */
export function renderStaleBanner(
  savedAt,
  { incomplete = false, offline = false } = {},
) {
  const lead = offline
    ? STALE_NOTICE_LEADS.offline
    : STALE_NOTICE_LEADS.poorConnection;
  const savedTime = savedAt
    ? ` from ${new Date(savedAt).toLocaleTimeString([], SAVED_TIME_FORMAT)}`
    : "";
  const incompleteNote = incomplete ? ` ${SAVED_LIST_INCOMPLETE_NOTE}` : "";
  return createElementTree(
    "p",
    { class: "notice notice--stale", role: "status" },
    `${lead}${savedTime}.${incompleteNote}`,
  );
}

/**
 * The "Load more" button.
 * @param {boolean} loading - whether a page is loading (the button waits meanwhile)
 * @param {() => void} onLoadMore - asks for the next page
 * @returns {HTMLButtonElement} - the button
 */
const renderLoadMoreButton = (loading, onLoadMore) =>
  createElementTree(
    "button",
    {
      type: "button",
      class: "button load-more",
      disabled: loading,
      dataset: { focusKey: LOAD_MORE_FOCUS_KEY },
      onclick: onLoadMore,
    },
    loading ? "Loading…" : "Load more",
  );

/**
 * The notices above the cards: offline copy, error, or "no events".
 * @param {ListState} state - what to show
 * @returns {(HTMLElement|false)[]} - the notices (false entries are skipped)
 */
const renderListNotices = (state) => [
  Boolean(state.stale || state.savedListIncomplete) &&
    renderStaleBanner(state.savedAt, {
      incomplete: Boolean(state.savedListIncomplete),
      offline: Boolean(state.offline),
    }),
  Boolean(state.error) &&
    createElementTree(
      "p",
      { class: "notice notice--error", role: "alert" },
      state.error,
    ),
  !state.events?.length &&
    !state.loading &&
    !state.error &&
    createElementTree("p", { class: "empty" }, EMPTY_LIST_MESSAGE),
];

/**
 * The list's content for a state: notices, the event sections, loading and "Load more".
 * @param {ListState} state - what to show
 * @param {() => void} onLoadMore - asks for the next page
 * @returns {HTMLElement[]} - the elements, in display order
 */
export function renderListContent(state, onLoadMore) {
  const events = state.events || [];
  return [
    ...renderListNotices(state),
    ...(events.length ? renderEventSections(events, state) : []),
    Boolean(state.loading) &&
      createElementTree(
        "p",
        { class: "loading", role: "status" },
        "Loading events…",
      ),
    Boolean(state.hasMore) &&
      renderLoadMoreButton(Boolean(state.loading), onLoadMore),
  ].filter(Boolean);
}

/**
 * Watch the "Load more" button and load the next page as it comes near the screen.
 * @param {typeof IntersectionObserver|null} IntersectionObserverImpl - the observer
 *   class, or null to load more only on click
 * @param {() => void} loadMore - asks for the next page (when one may be asked for)
 * @returns {IntersectionObserver|null} - the observer, or null
 */
function createLoadMoreObserver(IntersectionObserverImpl, loadMore) {
  if (!IntersectionObserverImpl) return null;
  return new IntersectionObserverImpl(
    (entries) => entries.some((entry) => entry.isIntersecting) && loadMore(),
    { rootMargin: LOAD_MORE_ROOT_MARGIN },
  );
}

/**
 * Create the list view.
 * @param {HTMLElement} root - the element the list is drawn in (its children are replaced)
 * @param {{onLoadMore?: () => void, IntersectionObserverImpl?: typeof IntersectionObserver|null}} [options]
 *   - onLoadMore asks for the next page; the IntersectionObserver class (injected for
 *   tests; null loads more only on click)
 * @returns {{render(state: ListState): void, destroy(): void}} - the view; render draws
 *   a list state, destroy stops watching the "Load more" button
 */
export function createListView(
  root,
  {
    onLoadMore,
    IntersectionObserverImpl = globalThis.IntersectionObserver ?? null,
  } = {},
) {
  const pageState = { loading: false, hasMore: false };
  /**
   * Ask for the next page, unless one is loading or there is none.
   * @returns {void}
   */
  const loadMore = () => {
    if (!pageState.loading && pageState.hasMore) onLoadMore?.();
  };
  const observer = createLoadMoreObserver(IntersectionObserverImpl, loadMore);
  /**
   * Draw a list state, keeping keyboard focus and watching the "Load more" button.
   * @param {ListState} state - what to show
   * @returns {void} - nothing; the list is updated in place
   */
  const render = (state) => {
    pageState.loading = Boolean(state.loading);
    pageState.hasMore = Boolean(state.hasMore);
    const focusKey = readFocusedKey();
    observer?.disconnect();
    root.setAttribute("aria-busy", String(pageState.loading));
    root.replaceChildren(...renderListContent(state, loadMore));
    restoreFocusByKey(root, focusKey);
    const loadMoreButton = root.querySelector(".load-more");
    if (loadMoreButton && observer) observer.observe(loadMoreButton);
  };
  return { render, destroy: () => observer?.disconnect() };
}
