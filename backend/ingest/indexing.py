"""
Saves a new version of an event and tells its subscribers what changed.

Shared by every way an event can reach the index: Jetstream commits
(ingest/processor.py) and iCal feeds (ingest/ical.py). Keeping it here,
rather than in either pipeline, means neither pipeline depends on the other.
"""

from __future__ import annotations

from ingest.diff import DIFF_SEPARATOR, diff_events
from models import IndexedEvent
from notify.base import Notifier
from store.base import EventStore, UpsertResult


async def index_event(
    store: EventStore,
    notifier: Notifier,
    event: IndexedEvent,
    existing: IndexedEvent | None,
) -> UpsertResult:
    """
    Upsert event and notify subscribers of meaningful changes.

    :param store: the event store.
    :param notifier: tells subscribers what changed.
    :param event: the new version of the event.
    :param existing: the stored version, whose indexed_at is kept, or None.
    :returns: Whether the event was created, updated or unchanged.
    """
    if existing is not None:
        event = event.model_copy(update={"indexed_at": existing.indexed_at})
    result = store.upsert_event(event)
    if result == "updated" and existing is not None:
        diffs = diff_events(existing.record, event.record)
        if diffs:
            await notifier.publish(
                event.uri, "updated", DIFF_SEPARATOR.join(diffs)
            )
    return result
