/**
 * Everything the frontend knows about an event's status, in one place: the status
 * values the backend sends, the badge text and badges for each, and the questions
 * "has this event been edited?" and "has this event ended?". Used by the list, the
 * detail pane, the subscriptions list and views/statusBadges.js (which draws the badges).
 *
 * The backend already sends each event's `status` (backend/api/views.py event_status:
 * upcoming, live, ending_soon or ended) computed at request time. isEnded trusts it and
 * also checks the end time, for the gap until the next refresh and for stale copies
 * served from the offline cache.
 * @module events/eventStatus
 */

/** EventView.status values sent by the AppView (docs/projects/triton-event-feed/CONTRACTS.md). */
export const EVENT_STATUS = Object.freeze({
  UPCOMING: "upcoming",
  LIVE: "live",
  ENDING_SOON: "ending_soon",
  ENDED: "ended",
});

/** Badge text per status; "upcoming" has no badge. */
const STATUS_LABELS = Object.freeze({
  [EVENT_STATUS.LIVE]: "Happening now",
  [EVENT_STATUS.ENDING_SOON]: "Ending soon",
  [EVENT_STATUS.ENDED]: "Ended",
});

/**
 * Badges per status, in display order. An event that is ending soon is also still
 * happening, so it gets both badges. Each `modifier` is the `badge--<modifier>` CSS class.
 */
const STATUS_BADGES = Object.freeze({
  [EVENT_STATUS.LIVE]: [EVENT_STATUS.LIVE],
  [EVENT_STATUS.ENDING_SOON]: [EVENT_STATUS.LIVE, EVENT_STATUS.ENDING_SOON],
  [EVENT_STATUS.ENDED]: [EVENT_STATUS.ENDED],
});

/**
 * Primary status badge text for an EventView.status.
 * @param {unknown} status - the status, e.g. "live" (untrusted)
 * @returns {string|null} - the badge text, or null for "upcoming" or an unknown status
 */
export function statusLabel(status) {
  return Object.hasOwn(STATUS_LABELS, status) ? STATUS_LABELS[status] : null;
}

/**
 * Status badge descriptors for an EventView.status, in display order.
 * @param {unknown} status - the status, e.g. "ending_soon" (untrusted)
 * @returns {{label: string, modifier: string}[]} - one entry per badge; empty for
 *   "upcoming" or an unknown status
 */
export function statusBadges(status) {
  const modifiers = Object.hasOwn(STATUS_BADGES, status)
    ? STATUS_BADGES[status]
    : [];
  return modifiers.map((modifier) => ({
    label: STATUS_LABELS[modifier],
    modifier,
  }));
}

/**
 * Status to badge an event with: "ended" whenever the event is over (even if the
 * AppView has not marked it yet), otherwise its EventView.status.
 * @param {{status?: string}|null|undefined} event - an EventView
 * @param {boolean} ended - the result of isEnded for this event
 * @returns {string|undefined} - the status to show
 */
export function displayStatus(event, ended) {
  return ended ? EVENT_STATUS.ENDED : event?.status;
}

/**
 * True when the event was edited after it was first indexed.
 * @param {{updatedAt?: string, indexedAt?: string}} event - an EventView
 * @returns {boolean} - true when updatedAt is later than indexedAt
 */
export function isUpdated(event) {
  if (!event?.updatedAt || !event?.indexedAt) return false;
  return new Date(event.updatedAt) > new Date(event.indexedAt);
}

/**
 * True when the event is over: the backend marked it "ended" (#10), or its end time passed.
 * The end-time check covers the gap between an event ending and the next feed refresh,
 * or a stale copy served from the offline cache.
 * @param {{status?: string, endsAt?: string}} event - an EventView
 * @param {Date} [now] - the current time
 * @returns {boolean} - true when the event is over
 */
export function isEnded(event, now = new Date()) {
  if (event?.status === EVENT_STATUS.ENDED) return true;
  const endTime = Date.parse(event?.endsAt);
  return Number.isFinite(endTime) && endTime <= now.getTime();
}
