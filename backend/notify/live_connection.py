"""
QueueLiveConnection: the LiveConnection (notify/base.py) that
SubscriptionNotifier hands out, backed by a bounded asyncio.Queue.

The queue never leaves this module: the notifier offers notifications to
the connection, and the SSE route iterates it. A full queue (a slow client)
refuses the live copy instead of growing without limit; the notification
is still stored, so the client gets it when it next catches up.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from types import TracebackType
from typing import Self

from models import Notification

# How many undelivered notifications one connection holds before it starts
# dropping live copies.
DEFAULT_QUEUE_CAPACITY = 100


class QueueLiveConnection:
    """
    One subscriber's live connection: an async iterator of notifications
    with a close handle, also usable in `async with`.
    """

    def __init__(
        self,
        subscriber_did: str,
        on_close: Callable[[QueueLiveConnection], None],
        queue_capacity: int = DEFAULT_QUEUE_CAPACITY,
    ) -> None:
        """
        Create an open connection.

        :param subscriber_did: the DID of the subscriber it belongs to.
        :param on_close: called once, with this connection, when it is
            closed (the notifier forgets it there).
        :param queue_capacity: how many notifications may wait unread
            before live copies are dropped; at least 1.
        :raises ValueError: when queue_capacity is below 1.
        """
        if queue_capacity < 1:
            raise ValueError("queue_capacity must be at least 1")
        self.subscriber_did = subscriber_did
        self._on_close = on_close
        self._queue: asyncio.Queue[Notification] = asyncio.Queue(
            maxsize=queue_capacity
        )
        self._closed = False

    @property
    def closed(self) -> bool:
        """
        Whether close() has been called.

        :returns: True once the connection is closed.
        """
        return self._closed

    def offer(self, notification: Notification) -> bool:
        """
        Hand a notification to the client, unless its queue is full or the
        connection is closed.

        :param notification: the saved notification to push.
        :returns: True when it was queued, False when it was dropped.
        """
        if self._closed:
            return False
        try:
            self._queue.put_nowait(notification)
        except asyncio.QueueFull:
            return False
        return True

    def __aiter__(self) -> Self:
        """
        Iterate the connection itself.

        :returns: the connection.
        """
        return self

    async def __anext__(self) -> Notification:
        """
        Wait for the next notification pushed to this connection.

        A plain coroutine (not an async generator), so cancelling a wait
        with asyncio.wait_for loses nothing and the connection stays usable.

        :returns: the notification.
        :raises StopAsyncIteration: once the connection is closed.
        """
        if self._closed:
            raise StopAsyncIteration
        return await self._queue.get()

    def close(self) -> None:
        """
        Stop receiving notifications and tell the notifier, once; later
        calls do nothing.
        """
        if self._closed:
            return
        self._closed = True
        self._on_close(self)

    async def __aenter__(self) -> Self:
        """
        Enter `async with`.

        :returns: the connection.
        """
        return self

    async def __aexit__(
        self,
        exception_type: type[BaseException] | None,
        exception: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        """
        Close the connection when the `async with` block ends, however it
        ends (the exception, if any, is not swallowed).

        :param exception_type: the class of the exception that ended the
            block, or None.
        :param exception: that exception, or None.
        :param traceback: its traceback, or None.
        """
        self.close()
