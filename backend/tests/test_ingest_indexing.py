"""
Tests for saving and cancelling events (ingest/indexing.py): cancel_event
tells subscribers before the event and its subscriptions are deleted.
"""

from ingest.indexing import cancel_event
from tests.ingest_fakes import FakeNotifier, FakeStore


async def test_cancel_event_notifies_while_the_event_still_exists(
    make_event,
):
    store = FakeStore()
    notifier = FakeNotifier(store)
    event = make_event("ev1", name="Taco Night")
    store.upsert_event(event)

    assert await cancel_event(store, notifier, event.uri) is True

    assert notifier.published == [
        (event.uri, "deleted", "Taco Night was cancelled")
    ]
    # The notifier saw the event still indexed, so it could find who to tell.
    assert notifier.event_present == [True]
    assert store.get_event(event.uri) is None


async def test_cancel_event_of_an_unknown_event_does_nothing():
    store = FakeStore()
    notifier = FakeNotifier(store)
    assert await cancel_event(store, notifier, "at://nope/x/y") is False
    assert notifier.published == []
