/**
 * Questions about one event's state: has it been edited, has it ended. Used by the list,
 * the detail pane and the subscriptions list.
 *
 * The backend already sends each event's `status` (backend/utils/views.py event_status:
 * upcoming, live, ending_soon or ended) computed at request time. isEnded trusts it and
 * also checks the end time, for the gap until the next refresh and for stale copies
 * served from the offline cache.
 * @module eventStatus
 */

/** The backend's status for an event that is over. */
export const ENDED_STATUS = "ended";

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
  if (event?.status === ENDED_STATUS) return true;
  const endTime = Date.parse(event?.endsAt);
  return Number.isFinite(endTime) && endTime <= now.getTime();
}
