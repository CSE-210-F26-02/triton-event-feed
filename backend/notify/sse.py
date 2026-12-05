"""
Server-Sent Events (SSE) framing for the live notification stream.

GET /api/notifications/stream (api/subscriptions.py) answers with
sse_messages: a ": connected" comment first, then one "id:/data:" frame
per notification, and a ": ping" comment whenever nothing has been sent
for a while, so proxies keep the connection open. The route only wires the
HTTP request to this generator; the framing lives here, next to the
notifier it reads from.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable

from models import Notification
from notify.base import LiveConnection, LiveNotifier

# Idle time after which a keep-alive ping is sent.
PING_INTERVAL_SECONDS = 15.0

SSE_MEDIA_TYPE = "text/event-stream"
SSE_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
SSE_CONNECTED_FRAME = ": connected\n\n"
SSE_PING_FRAME = ": ping\n\n"


def notification_frame(notification: Notification) -> str:
    """
    Frame one notification as an SSE message: its id, then its camelCase
    JSON as the data line.

    :param notification: the saved notification (its id is set).
    :returns: e.g. 'id: 7\\ndata: {"id":7,...}\\n\\n'.
    """
    notification_json = notification.model_dump_json(by_alias=True)
    return f"id: {notification.id}\ndata: {notification_json}\n\n"


async def next_notification_within(
    connection: LiveConnection, timeout_seconds: float
) -> Notification | None:
    """
    Wait a limited time for the connection's next notification.

    :param connection: the live connection to read.
    :param timeout_seconds: how long to wait.
    :returns: the notification, or None when none arrived in time.
    :raises StopAsyncIteration: when the connection has been closed.
    """
    try:
        async with asyncio.timeout(timeout_seconds):
            return await anext(connection)
    except TimeoutError:
        return None


async def sse_messages(
    notifier: LiveNotifier,
    subscriber_did: str,
    is_disconnected: Callable[[], Awaitable[bool]],
    ping_interval_seconds: float = PING_INTERVAL_SECONDS,
) -> AsyncGenerator[str]:
    """
    Yield SSE frames for one client until it disconnects.

    The live connection is always closed (released), even if the stream
    errors or the server stops it.

    :param notifier: the live notifier the client listens to.
    :param subscriber_did: the subscriber's DID.
    :param is_disconnected: returns True once the client has gone away.
    :param ping_interval_seconds: idle time before a keep-alive ping.
    :yields: SSE frames: a connected comment, pings and notification events.
    """
    async with notifier.connect(subscriber_did) as connection:
        yield SSE_CONNECTED_FRAME
        while not await is_disconnected():
            try:
                notification = await next_notification_within(
                    connection, ping_interval_seconds
                )
            except StopAsyncIteration:
                return
            if notification is None:
                yield SSE_PING_FRAME
            else:
                yield notification_frame(notification)
