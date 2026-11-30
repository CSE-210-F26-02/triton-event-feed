"""
Tests for the expiry sweep (jobs/expiry.py): ended events are announced, then
deleted, and a failing sweep does not stop the loop.
"""

import asyncio
from datetime import datetime, timedelta

from jobs.expiry import run_expiry_loop, sweep_once
from models import IndexedEvent
from tests.conftest import SUBSCRIBER_DID, subscription_record_uri
from tests.ingest_fakes import FakeStore
from tests.settings_factory import make_test_settings


async def test_sweep_notifies_then_deletes(store, notifier, make_event, now):
    ended_event = make_event(
        "old", name="Taco Tuesday", start_in_hours=-3, end_in_hours=-1
    )
    live_event = make_event("live", start_in_hours=-1, end_in_hours=1)
    store.upsert_event(ended_event)
    store.upsert_event(live_event)
    store.save_subscription(
        subscription_record_uri(SUBSCRIBER_DID, "s1"),
        SUBSCRIBER_DID,
        ended_event.uri,
    )
    store.save_subscription(
        subscription_record_uri(SUBSCRIBER_DID, "s2"),
        SUBSCRIBER_DID,
        live_event.uri,
    )
    queue = notifier.connect(SUBSCRIBER_DID)

    assert await sweep_once(store, notifier, now, grace_seconds=0) == [
        ended_event.uri
    ]

    [notification] = store.list_notifications(SUBSCRIBER_DID)
    assert (
        notification.kind,
        notification.event_uri,
        notification.message,
    ) == ("expired", ended_event.uri, "Taco Tuesday has ended")
    assert queue.get_nowait() == notification
    assert store.get_event(ended_event.uri) is None
    assert store.get_event(live_event.uri) is not None


async def test_sweep_respects_grace(store, notifier, make_event, now):
    event = make_event(start_in_hours=-2, end_in_hours=-0.5)
    store.upsert_event(event)
    assert await sweep_once(store, notifier, now, grace_seconds=3600) == []
    assert await sweep_once(
        store, notifier, now + timedelta(hours=1), grace_seconds=3600
    ) == [event.uri]


async def test_sweep_many_pages(store, notifier, make_event, now):
    for index in range(130):
        store.upsert_event(
            make_event(f"e{index:03d}", start_in_hours=-3, end_in_hours=-1)
        )
    assert len(await sweep_once(store, notifier, now, grace_seconds=0)) == 130


class BoomStore(FakeStore):
    """
    A store whose every query fails, to prove the loop keeps going.
    """

    def __init__(self) -> None:
        """
        Start counting query attempts.
        """
        super().__init__()
        self.calls = 0

    def ended_events_with_subscribers(
        self, cutoff: datetime
    ) -> list[IndexedEvent]:
        """
        Count the attempt, then fail.

        :param cutoff: ignored.
        :raises RuntimeError: always.
        """
        self.calls += 1
        raise RuntimeError("boom")


async def test_loop_survives_exceptions(notifier):
    store = BoomStore()
    settings = make_test_settings(expiry_interval_seconds=0)
    task = asyncio.create_task(run_expiry_loop(store, notifier, settings))
    for _attempt in range(20):
        await asyncio.sleep(0)
    task.cancel()
    assert store.calls >= 2


async def test_subscribers_are_told_once_even_when_the_event_is_kept(
    store, notifier, make_event, now
):
    # With a purge delay the ended event stays in the index for a while;
    # the second sweep must not tell its subscribers again.
    ended_event = make_event("old", start_in_hours=-3, end_in_hours=-1)
    store.upsert_event(ended_event)
    store.save_subscription(
        subscription_record_uri(SUBSCRIBER_DID, "s1"),
        SUBSCRIBER_DID,
        ended_event.uri,
    )
    for _sweep in range(2):
        removed = await sweep_once(
            store, notifier, now, grace_seconds=0, purge_days=7
        )
        assert removed == []
    assert len(store.list_notifications(SUBSCRIBER_DID)) == 1
    assert store.get_event(ended_event.uri) is not None
    assert store.subscribers_of(ended_event.uri) == []
