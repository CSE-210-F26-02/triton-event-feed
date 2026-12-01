/**
 * Pure helpers for the list of events the app shows (the `events` array in the store).
 *
 * None of these functions touch the network, the DOM or the store: each takes the
 * current list and returns a new one, so they are easy to test and reuse.
 *
 * "Pending" events: after a host saves an event, the record is already in their own
 * account (their PDS), but our backend (the AppView) only lists it once Jetstream has
 * delivered it, a few seconds later. Until then the app shows a local "pending" copy.
 * Terms: docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
 * @module events/eventList
 */
import { EVENT_STATUS } from "./eventStatus.js";

/**
 * How long a just-posted event stays listed while the AppView has not returned it yet.
 * Normally Jetstream delivers it within seconds; after this the local copy is dropped.
 */
export const PENDING_EVENT_LIFETIME_MS = 2 * 60 * 1000;

/** `source` of events published on the AT Protocol network (vs "ical" imports). */
export const ATPROTO_EVENT_SOURCE = "atproto";

/**
 * EventView for an event this browser just saved in the host's account, which the
 * AppView may not have indexed yet (Jetstream delivers it a few seconds later). It is
 * flagged `pending`, so the list keeps it (keepPending) and the detail pane explains the
 * delay instead of saying "Event not found".
 * @param {{uri: string, cid?: string, record: object}} savedEvent - what the compose
 *   form wrote: the record's address (AT URI), version fingerprint (CID) and content
 * @param {{did?: string|null, handle?: string|null}|null} author - the logged-in writer
 * @param {number} [nowMs] - the current time in milliseconds (injected for tests)
 * @param {object|null} [previousEvent] - the listed copy of an edited event; its
 *   announcements and first-indexed time are kept until the AppView's copy arrives
 * @returns {object} - an EventView, plus `pending: true` and `pendingSince`
 */
export function pendingEventView(
  savedEvent,
  author,
  nowMs = Date.now(),
  previousEvent = null,
) {
  const { record } = savedEvent;
  const isLive =
    Date.parse(record.startsAt) <= nowMs && nowMs < Date.parse(record.endsAt);
  const nowIso = new Date(nowMs).toISOString();
  return {
    ...record,
    uri: savedEvent.uri,
    cid: savedEvent.cid ?? null,
    authorDid: author?.did ?? null,
    authorHandle: author?.handle ?? null,
    source: ATPROTO_EVENT_SOURCE,
    tags: record.tags ?? [],
    status: isLive ? EVENT_STATUS.LIVE : EVENT_STATUS.UPCOMING,
    indexedAt: previousEvent?.indexedAt ?? nowIso,
    updatedAt: nowIso,
    updates: previousEvent?.updates ?? [],
    pending: true,
    pendingSince: nowMs,
  };
}

/**
 * Insert an event at the top of the list, or replace it in place if its URI is listed.
 * @param {object[]} events - the listed EventViews
 * @param {object} updatedEvent - the event to insert or replace
 * @returns {object[]} - a new list; `events` is not changed
 */
export function upsertEvent(events, updatedEvent) {
  const existingIndex = events.findIndex(
    (event) => event.uri === updatedEvent.uri,
  );
  if (existingIndex === -1) return [updatedEvent, ...events];
  return events.map((event, index) =>
    index === existingIndex ? updatedEvent : event,
  );
}

/**
 * Replace a listed event with a newer copy; unlisted events are not added.
 * @param {object[]} events - the listed EventViews
 * @param {object} updatedEvent - the newer copy, matched by its `uri`
 * @returns {object[]} - a new list; `events` is not changed
 */
export function replaceEvent(events, updatedEvent) {
  return events.map((event) =>
    event.uri === updatedEvent.uri ? updatedEvent : event,
  );
}

/**
 * Remove an event from the list.
 * @param {object[]} events - the listed EventViews
 * @param {string} uri - the AT URI of the event to remove
 * @returns {object[]} - a new list without that event
 */
export function removeEvent(events, uri) {
  return events.filter((event) => event.uri !== uri);
}

/**
 * After a reload, keep the just-posted events the AppView has not returned yet. The
 * AppView's copy always wins, and pending copies expire after PENDING_EVENT_LIFETIME_MS.
 * @param {object[]} fetchedEvents - the events the AppView just returned
 * @param {object[]} currentEvents - the events listed before the reload
 * @param {number} [nowMs] - the current time in milliseconds (injected for tests)
 * @returns {object[]} - the pending events still waiting, then the fetched events
 */
export function keepPending(fetchedEvents, currentEvents, nowMs = Date.now()) {
  const fetchedUris = new Set(fetchedEvents.map((event) => event.uri));
  const stillPending = currentEvents.filter(
    (event) =>
      event.pending &&
      !fetchedUris.has(event.uri) &&
      nowMs - event.pendingSince < PENDING_EVENT_LIFETIME_MS,
  );
  return [...stillPending, ...fetchedEvents];
}

/**
 * Drop repeated events (the same URI on two pages), keeping the first copy.
 * @param {object[]} events - events possibly listed more than once
 * @returns {object[]} - each URI once, in the original order
 */
export function dedupeEvents(events) {
  const seenUris = new Set();
  return events.filter(
    (event) => !seenUris.has(event.uri) && seenUris.add(event.uri),
  );
}
