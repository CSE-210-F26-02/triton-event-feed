"""
Listens to the live AT Protocol network and feeds record changes to the
CommitProcessor.

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): hosts write their
events into their own accounts, not into our database. Every create, edit or
delete of a record anywhere on the network (a "commit") is broadcast on one
huge live stream, the "firehose". Jetstream is a free public service that
re-sends that stream as simple JSON over a WebSocket and lets us filter it:

  * wantedCollections: only records of these types (NSIDs), e.g.
    "app.communitymap.event";
  * wantedDids: only changes made by these accounts (by permanent id).

We open two filtered connections:

  * "events": every account's event, group, listener and subscription
    records.
  * "posts": Bluesky posts (app.bsky.feed.post), but only from hosts that
    have a listener (store.listener_dids()). It only runs while there are
    listeners and restarts whenever that set of hosts changes, so we never
    download the whole network's posts.

Each message carries a timestamp in microseconds ("time_us"). We save the
latest one as a "cursor", so after a restart Jetstream replays what we
missed instead of starting from now.

When processing a message fails (e.g. the database is briefly unavailable),
the connection is dropped without moving the cursor past that message, so
the reconnect replays it rather than losing the event. A message that fails
MAX_PROCESSING_ATTEMPTS times in a row is logged and skipped, so one message
that can never be processed cannot stall the stream forever.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterable, Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from typing import Any
from urllib.parse import urlencode

import websockets

from atproto_ids import (
    EVENT_NSID,
    GROUP_NSID,
    LISTENER_NSID,
    POST_NSID,
    SUBSCRIPTION_NSID,
)
from ingest.commit import MessageHandler
from ingest.cursor import CursorSaver, resume_cursor
from ingest.listener_signal import ListenerChangeSignal
from ingest.reconnect import (
    MAX_PROCESSING_ATTEMPTS,
    Backoff,
    ProcessingFailures,
)
from store.base import JetstreamStore

logger = logging.getLogger(__name__)

# The helpers this module is built from live in their own modules
# (ingest/cursor.py, ingest/reconnect.py, ingest/listener_signal.py); they
# are listed here too so `from ingest.jetstream import ...` keeps working.
__all__ = [
    "Backoff",
    "CursorSaver",
    "JetstreamClient",
    "ListenerChangeSignal",
    "ProcessingFailures",
    "parse_message",
    "resume_cursor",
]

# Most accounts Jetstream accepts in one wantedDids filter.
MAX_WANTED_DIDS = 10_000
DEFAULT_CURSOR_NAME = "jetstream"
POSTS_CURSOR_SUFFIX = ":posts"

# A connection yields raw frames; websockets.connect() opens one.
type MessageStream = AbstractAsyncContextManager[AsyncIterable[str | bytes]]
type Connect = Callable[[str], MessageStream]
type Sleep = Callable[[float], Awaitable[None]]


def parse_message(raw_frame: str | bytes) -> dict[str, Any] | None:
    """
    Decode one WebSocket frame from Jetstream.

    :param raw_frame: the frame as received (JSON text).
    :returns: the message, or None if it is not a JSON object.
    """
    try:
        message = json.loads(raw_frame)
    except (ValueError, UnicodeDecodeError):
        return None
    return message if isinstance(message, dict) else None


class JetstreamClient:
    """
    Keeps our Jetstream connections open and feeds every message to a
    MessageHandler (in production, the CommitProcessor).

    The posts connection restarts whenever listener_changes fires, which
    the processor does whenever the set of hosts with a listener changes.
    """

    def __init__(
        self,
        url: str,
        processor: MessageHandler,
        store: JetstreamStore,
        listener_changes: ListenerChangeSignal | None = None,
        cursor_name: str = DEFAULT_CURSOR_NAME,
        connect: Connect = websockets.connect,
        sleep: Sleep = asyncio.sleep,
        max_processing_attempts: int = MAX_PROCESSING_ATTEMPTS,
    ) -> None:
        """
        Create a client (it connects only when run_forever is awaited).

        :param url: the Jetstream WebSocket address (its /subscribe URL).
        :param processor: handles every received message.
        :param store: holds the saved cursors and the account ids (DIDs) of
            hosts with a listener.
        :param listener_changes: fires when the hosts with a listener change;
            None creates a signal that only this client can see (the posts
            connection then never restarts).
        :param cursor_name: name of the saved cursor for the events stream.
        :param connect: opens a WebSocket (injected for tests).
        :param sleep: waits between reconnects (injected for tests).
        :param max_processing_attempts: how often one message may fail to
            process before it is skipped (see ProcessingFailures).
        """
        self.url = url
        self.processor = processor
        self.store = store
        self.cursor_name = cursor_name
        self.connect = connect
        self.sleep = sleep
        self.listener_changes = listener_changes or ListenerChangeSignal()
        self.max_processing_attempts = max_processing_attempts
        # One failure count per stream (keyed by cursor name): the events
        # and posts streams fail and retry independently.
        self.processing_failures: dict[str, ProcessingFailures] = {}

    def build_url(
        self, collections: list[str], dids: list[str], cursor: int | None
    ) -> str:
        """
        Build the Jetstream URL with its filters.

        :param collections: record types (NSIDs) to receive.
        :param dids: accounts to receive changes from (empty means all).
        :param cursor: where to resume (time_us), or None for "from now".
        :returns: the URL to connect to.
        """
        params: list[tuple[str, str]] = [
            ("wantedCollections", collection) for collection in collections
        ]
        params += [("wantedDids", did) for did in dids]
        if cursor is not None:
            params.append(("cursor", str(cursor)))
        if not params:
            return self.url
        separator = "&" if "?" in self.url else "?"
        return f"{self.url}{separator}{urlencode(params)}"

    async def run_forever(self) -> None:
        """
        Run the events stream and the posts stream until cancelled.
        """
        async with asyncio.TaskGroup() as streams:
            streams.create_task(
                self.run_stream(
                    self.cursor_name,
                    [
                        EVENT_NSID,
                        GROUP_NSID,
                        LISTENER_NSID,
                        SUBSCRIPTION_NSID,
                    ],
                    [],
                )
            )
            streams.create_task(self._run_posts())

    async def run_stream(
        self, name: str, collections: list[str], dids: list[str]
    ) -> None:
        """
        Keep one filtered connection open forever, reconnecting with backoff.

        :param name: the name its cursor is saved under.
        :param collections: record types (NSIDs) to receive.
        :param dids: accounts to receive changes from (empty means all).
        """
        backoff = Backoff()
        while True:
            try:
                if await self.consume_once(name, collections, dids):
                    backoff.reset()
            except asyncio.CancelledError:
                raise
            except Exception as error:  # network errors, bad handshakes...
                logger.warning(f"jetstream {name} disconnected: {error!r}")
            await self.sleep(backoff.next_delay())

    async def consume_once(
        self, name: str, collections: list[str], dids: list[str]
    ) -> int:
        """
        Open one connection, resume from the saved cursor, and process
        messages until it closes.

        :param name: the name its cursor is saved under.
        :param collections: record types (NSIDs) to receive.
        :param dids: accounts to receive changes from (empty means all).
        :returns: the number of messages received.
        :raises Exception: whatever processing a message raised, unless that
            message has now failed max_processing_attempts times (the cursor
            is saved only up to the message before it).
        """
        saver = CursorSaver(self.store, name)
        failures = self.processing_failures.setdefault(
            name, ProcessingFailures(self.max_processing_attempts)
        )
        cursor = resume_cursor(self.store.get_cursor(name))
        url = self.build_url(collections, dids, cursor)
        count = 0
        try:
            async with self.connect(url) as websocket:
                logger.info(f"jetstream {name} connected")
                async for raw_frame in websocket:
                    count += 1
                    await self._process(raw_frame, saver, failures)
        finally:
            saver.flush()
        return count

    async def _process(
        self,
        raw_frame: str | bytes,
        saver: CursorSaver,
        failures: ProcessingFailures,
    ) -> None:
        """
        Handle one frame. A processing failure is re-raised (dropping the
        connection before the cursor passes the message) until the same
        message has failed too often; then it is logged and skipped.

        :param raw_frame: the frame as received.
        :param saver: notes the message's time_us once it is processed.
        :param failures: this stream's count of repeated failures.
        :raises Exception: what the processor raised, while retrying.
        """
        message = parse_message(raw_frame)
        if message is None:
            return
        time_us = message.get("time_us")
        try:
            await self.processor.handle(message)
        except Exception:
            if failures.should_retry(time_us):
                logger.exception("failed to process jetstream message")
                raise
            logger.exception(
                f"skipping jetstream message {time_us} after "
                f"{failures.max_attempts} failed attempts"
            )
        else:
            failures.succeeded(time_us)
        saver.seen(time_us)

    async def _run_posts(self) -> None:
        """
        Follow the Bluesky posts of every host that has a listener.

        Restarts the connection whenever that set of hosts changes, because
        Jetstream's account filter is fixed for the life of a connection.
        """
        name = f"{self.cursor_name}{POSTS_CURSOR_SUFFIX}"
        while True:
            self.listener_changes.clear()
            dids = self.store.listener_dids()[:MAX_WANTED_DIDS]
            task = None
            if dids:
                task = asyncio.create_task(
                    self.run_stream(name, [POST_NSID], dids)
                )
            try:
                await self.listener_changes.wait()
            finally:
                if task is not None:
                    task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await task
