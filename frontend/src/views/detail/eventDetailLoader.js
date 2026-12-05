/**
 * Loads the event shown in the detail pane and decides what the pane should show,
 * without touching the page: the detail view (views/detail/detailView.js) only renders
 * the plain outcome this module returns.
 *
 * Loading strategy (good on poor Wi-Fi): the copy already in the feed is shown at once,
 * then GET /api/event refreshes it with the full record and announcements. Only the
 * latest request counts: an answer for an event the user already left is "superseded".
 * @module views/detail/eventDetailLoader
 */
import { isEventUri, isPlainObject } from "../../lexicon/eventView.js";

/**
 * GET /api/event statuses that mean "there is no such event": 404 for unknown records,
 * 400 for URIs the AppView rejects as malformed.
 */
const NOT_FOUND_STATUSES = new Set([400, 404]);

/** What the pane should show once a load has finished. */
export const DETAIL_OUTCOMES = Object.freeze({
  event: "event",
  missing: "missing",
  loadError: "load-error",
  superseded: "superseded",
});

/**
 * @typedef {{kind: "event", event: object, stale: boolean, feedCopyShown: boolean}
 *   | {kind: "missing"} | {kind: "load-error"} | {kind: "superseded"}} DetailOutcome
 *   `stale` marks a saved copy; `feedCopyShown` says the feed copy was already on
 *   screen while the request ran (so focus only moves if it is still in the pane).
 */

/**
 * Make sure a fetched EventView carries a URI: when the AppView leaves `uri` off, fall
 * back to the URI that was requested, so "Copy link" and subscriptions keep working.
 * @param {object} eventView - the EventView the AppView returned
 * @param {string} requestedUri - the AT URI that was asked for
 * @returns {object} - the EventView, carrying the requested URI
 */
export const withRequestedUri = (eventView, requestedUri) =>
  typeof eventView.uri === "string"
    ? eventView
    : { ...eventView, uri: requestedUri };

/**
 * Ask the AppView for one event, turning a failure into a value instead of a throw.
 * @param {{getEvent(uri: string): Promise<{data: object, stale: boolean}>}} api - the
 *   AppView client
 * @param {string} uri - the event's AT URI
 * @returns {Promise<{data?: object, stale?: boolean, error?: {status?: number}}>} - the
 *   response, or the error it failed with
 */
async function fetchEventResponse(api, uri) {
  try {
    return (await api.getEvent(uri)) ?? {};
  } catch (error) {
    return { error };
  }
}

/**
 * Decide what to show for a finished GET /api/event (pure).
 * @param {{data?: object, stale?: boolean, error?: {status?: number}}} response - the
 *   response, or the error it failed with
 * @param {string} requestedUri - the AT URI that was opened
 * @param {object|null} feedCopy - the feed's copy of the event, if any
 * @returns {DetailOutcome} - what the pane should show
 */
export function resolveEventResponse(response, requestedUri, feedCopy) {
  const { data: fetchedEvent, stale, error } = response ?? {};
  const feedCopyShown = Boolean(feedCopy);
  const notFound = NOT_FOUND_STATUSES.has(error?.status);
  // An event this browser just posted is not indexed yet, so the AppView answers 404:
  // keep showing the local copy (with its "still publishing" note) instead.
  if (notFound && feedCopy?.pending === true)
    return {
      kind: DETAIL_OUTCOMES.event,
      event: feedCopy,
      stale: false,
      feedCopyShown,
    };
  if (notFound || (!error && !isPlainObject(fetchedEvent)))
    return { kind: DETAIL_OUTCOMES.missing };
  if (!error)
    return {
      kind: DETAIL_OUTCOMES.event,
      event: withRequestedUri(fetchedEvent, requestedUri),
      stale: Boolean(stale),
      feedCopyShown,
    };
  if (feedCopy)
    return {
      kind: DETAIL_OUTCOMES.event,
      event: feedCopy,
      stale: true,
      feedCopyShown,
    };
  return { kind: DETAIL_OUTCOMES.loadError };
}

/**
 * @typedef {object} EventDetailLoad
 * @property {boolean} isEventUri - false for a malformed link or a URI that is not an
 *   app.communitymap.event record (nothing is fetched; the outcome is "missing")
 * @property {object|null} feedCopy - the feed's copy, to show while the request runs
 * @property {Promise<DetailOutcome>} outcome - what to show once the request is done
 */

/**
 * Create the loader of the detail pane's event.
 * @param {{api: {getEvent(uri: string): Promise<{data: object, stale: boolean}>},
 *   findEvent?: (uri: string) => object|null}} sources - the AppView client, and a
 *   lookup in the events already listed
 * @returns {{start(uri: string|null): EventDetailLoad, cancel(): void}} - start loads
 *   an event (superseding any earlier load); cancel drops the load in flight
 */
export function createEventDetailLoader({ api, findEvent }) {
  const findFeedCopy = typeof findEvent === "function" ? findEvent : () => null;
  let latestRequestNumber = 0;

  /**
   * Begin loading an event; the outcome of an earlier load becomes "superseded".
   * @param {string|null} uri - the event's AT URI, or null for a malformed link
   * @returns {EventDetailLoad} - the feed copy now, and the outcome later
   */
  function start(uri) {
    const requestNumber = ++latestRequestNumber;
    if (!isEventUri(uri))
      return {
        isEventUri: false,
        feedCopy: null,
        outcome: Promise.resolve({ kind: DETAIL_OUTCOMES.missing }),
      };
    const feedCopy = findFeedCopy(uri) ?? null;
    const outcome = fetchEventResponse(api, uri).then((response) =>
      requestNumber === latestRequestNumber
        ? resolveEventResponse(response, uri, feedCopy)
        : { kind: DETAIL_OUTCOMES.superseded },
    );
    return { isEventUri: true, feedCopy, outcome };
  }

  return {
    start,
    cancel: () => {
      latestRequestNumber++;
    },
  };
}
