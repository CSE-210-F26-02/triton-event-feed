"""
Notifier interfaces: ingest calls publish(); the API streams results to
clients.

Notifier is all that ingest and expiry need. LiveNotifier adds connect(),
which the Server-Sent Events route needs to push notifications to a
connected browser as they happen. connect() hands back a LiveConnection:
an async iterator of notifications that is also an async context manager,
so the route only iterates and the connection is released however the
stream ends. How notifications are queued stays inside the notifier.
Depending on these interfaces, never on notify/service.py, keeps the API
and ingest code unaware of how notifications are stored or queued.
"""

from __future__ import annotations

from abc import abstractmethod
from types import TracebackType
from typing import Protocol, Self, runtime_checkable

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


class LiveConnection(Protocol):
    """
    One open live connection of one subscriber: iterate it for the
    notifications pushed to it, and close it when the client leaves (or use
    it in `async with`, which closes it on the way out).
    """

    def __aiter__(self) -> Self:
        """
        Iterate the connection itself.

        :returns: the connection.
        """
        ...

    async def __anext__(self) -> Notification:
        """
        Wait for the next notification pushed to this connection.

        Cancelling the wait (e.g. with asyncio.wait_for) loses nothing: a
        notification that arrives later is returned by the next call.

        :returns: the notification.
        :raises StopAsyncIteration: once the connection is closed.
        """
        ...

    def close(self) -> None:
        """
        Stop receiving notifications (safe to call more than once).
        """
        ...

    async def __aenter__(self) -> Self:
        """
        Enter `async with`.

        :returns: the connection.
        """
        ...

    async def __aexit__(
        self,
        exception_type: type[BaseException] | None,
        exception: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        """
        Close the connection when the `async with` block ends, however it
        ends.

        :param exception_type: the class of the exception that ended the
            block, or None.
        :param exception: that exception, or None.
        :param traceback: its traceback, or None.
        """
        ...


@runtime_checkable
class LiveNotifier(Notifier, Protocol):
    """
    A Notifier that can also push notifications to connected clients live.
    """

    @abstractmethod
    def connect(self, subscriber_did: str) -> LiveConnection:
        """
        Open a live connection for one subscriber.

        :param subscriber_did: the subscriber's DID.
        :returns: the connection; close it (or use it in `async with`)
            when the client leaves.
        """
        pass
