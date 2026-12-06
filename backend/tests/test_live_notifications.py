"""
Tests for live notifications: QueueLiveConnection (notify/live_connection.py),
SubscriptionNotifier's connections and batched saving (notify/service.py),
and the SSE framing (notify/sse.py).
"""

import asyncio
import logging
from datetime import UTC, datetime

import pytest

from models import Notification
from notify.base import LiveNotifier
from notify.live_connection import QueueLiveConnection
from notify.service import SubscriptionNotifier
from notify.sse import (
    SSE_CONNECTED_FRAME,
    next_notification_within,
    notification_frame,
    sse_messages,
)
from tests.conftest import SUBSCRIBER_DID, subscription_record_uri
from tests.ingest_fakes import FakeStore

EVENT_URI = "at://did:plc:host/app.communitymap.event/e1"
FIXED_TIME = datetime(2026, 12, 1, 18, 0, tzinfo=UTC)
# Long enough that a test waiting this long has really hung.
TEST_TIMEOUT_SECONDS = 1.0


def make_notification(message: str, notification_id: int = 1) -> Notification:
    """
    A saved notification for the test subscriber.

    :param message: its text.
    :param notification_id: its id.
    :returns: the notification.
    """
    return Notification(
        id=notification_id,
        subscriber_did=SUBSCRIBER_DID,
        event_uri=EVENT_URI,
        kind="updated",
        message=message,
        created_at=FIXED_TIME,
    )


def make_connection(closed_connections: list) -> QueueLiveConnection:
    """
    An open connection with room for one notification.

    :param closed_connections: receives the connection when it is closed.
    :returns: the connection.
    """
    return QueueLiveConnection(
        SUBSCRIBER_DID, closed_connections.append, queue_capacity=1
    )


async def test_a_connection_yields_what_it_was_offered():
    connection = make_connection([])
    assert connection.offer(make_notification("first"))
    async with asyncio.timeout(TEST_TIMEOUT_SECONDS):
        received = await anext(connection)
    assert received.message == "first"


def test_a_full_connection_drops_the_live_copy():
    connection = make_connection([])
    assert connection.offer(make_notification("first"))
    assert not connection.offer(make_notification("second", 2))


async def test_close_runs_once_and_ends_the_iteration():
    closed_connections: list = []
    connection = make_connection(closed_connections)
    connection.close()
    connection.close()
    assert connection.closed
    assert closed_connections == [connection]
    assert not connection.offer(make_notification("late"))
    assert [notification async for notification in connection] == []


async def test_async_with_closes_even_when_the_block_fails():
    closed_connections: list = []
    connection = make_connection(closed_connections)
    with pytest.raises(RuntimeError, match="stream broke"):
        async with connection as entered_connection:
            assert entered_connection is connection
            raise RuntimeError("stream broke")
    assert closed_connections == [connection]


async def test_a_timed_out_wait_loses_nothing():
    connection = make_connection([])
    assert await next_notification_within(connection, 0.01) is None
    connection.offer(make_notification("after the timeout"))
    received = await next_notification_within(connection, TEST_TIMEOUT_SECONDS)
    assert received is not None and received.message == "after the timeout"


def test_queue_capacity_must_be_positive():
    with pytest.raises(ValueError, match="at least 1"):
        QueueLiveConnection(SUBSCRIBER_DID, lambda connection: None, 0)


def subscribed_fake_store(subscriber_dids: list[str]) -> FakeStore:
    """
    A fake store where each DID is subscribed to EVENT_URI.

    :param subscriber_dids: the subscribers.
    :returns: the store.
    """
    store = FakeStore()
    for subscriber_did in subscriber_dids:
        store.save_subscription(
            subscription_record_uri(subscriber_did, "s1"),
            subscriber_did,
            EVENT_URI,
        )
    return store


async def test_publish_saves_every_subscriber_in_one_batch(monkeypatch):
    subscriber_dids = [SUBSCRIBER_DID, "did:plc:second", "did:plc:third"]
    store = subscribed_fake_store(subscriber_dids)
    batches: list[list[Notification]] = []
    save_one = store.add_notification

    def recording_add_notifications(notifications):
        """
        Record each batch, then save it.

        :param notifications: the batch.
        :returns: the saved notifications.
        """
        batches.append(list(notifications))
        return [save_one(notification) for notification in notifications]

    def refuse_one_by_one(notification):
        """
        Fail the test if a notification is saved on its own.

        :param notification: the notification.
        :raises AssertionError: always.
        """
        raise AssertionError("publish must save all notifications at once")

    monkeypatch.setattr(
        store, "add_notifications", recording_add_notifications
    )
    monkeypatch.setattr(store, "add_notification", refuse_one_by_one)
    notifier = SubscriptionNotifier(store, clock=lambda: FIXED_TIME)
    assert await notifier.publish(EVENT_URI, "updated", "Moved") == 3
    [batch] = batches
    assert sorted(item.subscriber_did for item in batch) == sorted(
        subscriber_dids
    )
    assert {item.message for item in store.notifications} == {"Moved"}


async def test_publish_without_subscribers_saves_nothing():
    store = subscribed_fake_store([])
    notifier = SubscriptionNotifier(store)
    assert await notifier.publish(EVENT_URI, "deleted", "Cancelled") == 0
    assert store.notifications == []


async def test_a_slow_client_is_skipped_and_logged(caplog):
    store = subscribed_fake_store([SUBSCRIBER_DID])
    notifier = SubscriptionNotifier(store, queue_capacity=1)
    connection = notifier.connect(SUBSCRIBER_DID)
    with caplog.at_level(logging.WARNING):
        await notifier.publish(EVENT_URI, "updated", "first")
        await notifier.publish(EVENT_URI, "updated", "second")
    assert "slow client" in caplog.text
    async with asyncio.timeout(TEST_TIMEOUT_SECONDS):
        received = await anext(connection)
    assert received.message == "first"
    # Both are stored, so the client still gets "second" when it catches up.
    assert len(store.list_notifications(SUBSCRIBER_DID)) == 2


def test_the_notifier_is_a_live_notifier_and_forgets_closed_connections():
    notifier = SubscriptionNotifier(FakeStore())
    assert isinstance(notifier, LiveNotifier)
    connection = notifier.connect(SUBSCRIBER_DID)
    assert notifier.live_connection_count(SUBSCRIBER_DID) == 1
    connection.close()
    notifier._forget(connection)  # a second release does nothing
    assert notifier.live_connection_count(SUBSCRIBER_DID) == 0


def test_notification_frame_keeps_the_wire_format():
    frame = notification_frame(make_notification("Moved", 7))
    assert frame == (
        'id: 7\ndata: {"id":7,"subscriberId":"' + SUBSCRIBER_DID + '",'
        '"eventUri":"' + EVENT_URI + '","kind":"updated","message":"Moved",'
        '"createdAt":"2026-12-01T18:00:00Z"}\n\n'
    )


async def test_the_stream_releases_its_connection_when_it_errors():
    notifier = SubscriptionNotifier(FakeStore())

    async def broken_disconnect_check() -> bool:
        """
        A disconnect check that fails, as a broken transport would.

        :returns: never.
        :raises ConnectionError: always.
        """
        raise ConnectionError("transport gone")

    sse_stream = sse_messages(
        notifier, SUBSCRIBER_DID, broken_disconnect_check
    )
    assert await anext(sse_stream) == SSE_CONNECTED_FRAME
    with pytest.raises(ConnectionError):
        await anext(sse_stream)
    assert notifier.live_connection_count(SUBSCRIBER_DID) == 0


async def test_the_stream_ends_when_its_connection_is_closed():
    connections: list[QueueLiveConnection] = []

    class RecordingNotifier(SubscriptionNotifier):
        """
        A notifier that remembers the connections it opens.
        """

        def connect(self, subscriber_did: str) -> QueueLiveConnection:
            """
            Open a connection and remember it.

            :param subscriber_did: the subscriber's DID.
            :returns: the connection.
            """
            connection = super().connect(subscriber_did)
            connections.append(connection)
            return connection

    async def still_connected() -> bool:
        """
        A client that never leaves on its own.

        :returns: False.
        """
        return False

    notifier = RecordingNotifier(FakeStore())
    sse_stream = sse_messages(notifier, SUBSCRIBER_DID, still_connected)
    assert await anext(sse_stream) == SSE_CONNECTED_FRAME
    connections[0].close()  # e.g. the server shutting the stream down
    assert [frame async for frame in sse_stream] == []
