"""
Notifier interfaces: ingest calls publish(); the API streams results to
clients.

Notifier is all that ingest and expiry need. LiveNotifier adds the
connect/disconnect pair that the Server-Sent Events route needs to push
notifications to a connected browser as they happen. Depending on these
interfaces, never on notify/service.py, keeps the API and ingest code
unaware of how notifications are stored or queued.
"""

from __future__ import annotations

import asyncio
from abc import abstractmethod
from typing import Protocol, runtime_checkable

from models import Notification, NotificationKind


class Notifier(Protocol):
    """
    Anything that can tell an event's subscribers about a change.
    """

    @abstractmethod
    async def publish(
        self, event_uri: str, kind: NotificationKind, message: str
    ) -> int:
        """
        Fan out to every subscriber of event_uri (persist + live push).

        :param event_uri: the event the message is about.
        :param kind: what happened (updated, deleted, announcement, expired).
        :param message: human-readable text shown to subscribers.
        :returns: How many subscribers were notified.
        """
        pass


@runtime_checkable
class LiveNotifier(Notifier, Protocol):
    """
    A Notifier that can also push notifications to connected clients live.
    """

    @abstractmethod
    def connect(self, subscriber_id: str) -> asyncio.Queue[Notification]:
        """
        Register a live connection for one subscriber.

        :param subscriber_id: the subscriber's id.
        :returns: the queue that the connection's notifications arrive on.
        """
        pass

    @abstractmethod
    def disconnect(
        self, subscriber_id: str, queue: asyncio.Queue[Notification]
    ) -> None:
        """
        Forget a live connection (must be safe to call more than once).

        :param subscriber_id: the subscriber's id.
        :param queue: the queue that connect returned.
        """
        pass
