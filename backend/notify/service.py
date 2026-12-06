"""
Notifier that persists one Notification per subscriber (all of one
publish in a single transaction) and pushes each to that subscriber's live
connections.
"""

from __future__ import annotations

import logging

from models import Notification, NotificationKind
from notify.live_connection import DEFAULT_QUEUE_CAPACITY, QueueLiveConnection
from store.base import SubscriberNotificationStore
from utils.clock import Clock, utcnow

logger = logging.getLogger(__name__)


class SubscriptionNotifier:
    """
    Stores notifications and pushes them to connected SSE clients.
    """

    def __init__(
        self,
        store: SubscriberNotificationStore,
        clock: Clock = utcnow,
        queue_capacity: int = DEFAULT_QUEUE_CAPACITY,
    ) -> None:
        """
        Create a notifier that persists into store.

        :param store: where notifications and subscriptions live.
        :param clock: returns the current time, stamped on each notification
            (tests pass a fixed one).
        :param queue_capacity: how many unread notifications one live
            connection holds before it drops live copies.
        """
        self._store = store
        self._clock = clock
        self._queue_capacity = queue_capacity
        self._connections: dict[str, set[QueueLiveConnection]] = {}

    async def publish(
        self, event_uri: str, kind: NotificationKind, message: str
    ) -> int:
        """
        Save one notification per subscriber of an event, all at once, and
        push each to its subscriber's live connections.

        :param event_uri: the event's id (its AT URI).
        :param kind: what happened, e.g. "updated" or "deleted".
        :param message: the readable text shown to the subscriber.
        :returns: how many subscribers were notified.
        """
        now = self._clock()
        subscribers = self._store.subscribers_of(event_uri)
        saved_notifications = self._store.add_notifications(
            [
                Notification(
                    subscriber_did=subscriber_did,
                    event_uri=event_uri,
                    kind=kind,
                    message=message,
                    created_at=now,
                )
                for subscriber_did in subscribers
            ]
        )
        for notification in saved_notifications:
            self._push(notification)
        return len(subscribers)

    def _push(self, notification: Notification) -> None:
        """
        Offer a saved notification to every live connection of its
        subscriber.

        A full connection (a slow client) drops the live copy; the stored
        notification is still delivered when the client catches up.

        :param notification: the saved notification.
        """
        subscriber_did = notification.subscriber_did
        for connection in self._connections.get(subscriber_did, ()):
            if not connection.offer(notification):
                logger.warning(
                    f"dropping live notification for slow client "
                    f"{subscriber_did}"
                )

    def connect(self, subscriber_did: str) -> QueueLiveConnection:
        """
        Open a live connection; closing it makes the notifier forget it.

        :param subscriber_did: the subscriber's DID.
        :returns: the connection the subscriber's notifications arrive on.
        """
        connection = QueueLiveConnection(
            subscriber_did, self._forget, self._queue_capacity
        )
        self._connections.setdefault(subscriber_did, set()).add(connection)
        return connection

    def live_connection_count(self, subscriber_did: str) -> int:
        """
        How many live connections a subscriber has open (e.g. browser tabs).

        :param subscriber_did: the subscriber's DID.
        :returns: the number of open connections; 0 when there are none.
        """
        return len(self._connections.get(subscriber_did, ()))

    def _forget(self, connection: QueueLiveConnection) -> None:
        """
        Drop a closed connection (safe to call more than once).

        :param connection: the connection that was closed.
        """
        connections = self._connections.get(connection.subscriber_did)
        if connections is None:
            return
        connections.discard(connection)
        if not connections:
            del self._connections[connection.subscriber_did]
