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

  * "events": every account's event, listener and subscription records.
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
import time
from collections.abc import AsyncIterable, Awaitable, Callable
from contextlib import AbstractAsyncContextManager
from typing import Any
from urllib.parse import urlencode

import websockets

from atproto_ids import EVENT_NSID, LISTENER_NSID, POST_NSID, SUBSCRIPTION_NSID
from ingest.commit import MessageHandler
from store.base import CursorStore, JetstreamStore

logger = logging.getLogger(__name__)

# Replay the last 5s on resume; processing is idempotent.
REWIND_MICROSECONDS = 5_000_000
# Most accounts Jetstream accepts in one wantedDids filter.
MAX_WANTED_DIDS = 10_000
DEFAULT_CURSOR_NAME = "jetstream"
POSTS_CURSOR_SUFFIX = ":posts"
BACKOFF_INITIAL_SECONDS = 1.0
BACKOFF_CAP_SECONDS = 60.0
CURSOR_SAVE_EVERY_MESSAGES = 100
CURSOR_SAVE_INTERVAL_SECONDS = 5.0
# How many times one message may fail before it is skipped. With the backoff
# above (1s, 2s, 4s, 8s) that rides out roughly 15s of a failing dependency.
MAX_PROCESSING_ATTEMPTS = 5

# A connection yields raw frames; websockets.connect() opens one.
MessageStream = AbstractAsyncContextManager[AsyncIterable[str | bytes]]
Connect = Callable[[str], MessageStream]
Sleep = Callable[[float], Awaitable[None]]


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


def resume_cursor(stored: int | None) -> int | None:
    """
    Where in the stream to resume after a restart.

    :param stored: the saved cursor (a Jetstream time_us, in microseconds
        since 1970), or None when nothing has been saved yet.
    :returns: a time a few seconds before the saved cursor, so nothing is
        missed (replaying a change twice is harmless), or None to start
        from the live end of the stream.
    """
    return None if stored is None else max(stored - REWIND_MICROSECONDS, 0)


class Backoff:
    """
    Exponential backoff: 1s, 2s, 4s ... capped at 60s.
    """

    def __init__(
        self,
        initial_delay_seconds: float = BACKOFF_INITIAL_SECONDS,
        max_delay_seconds: float = BACKOFF_CAP_SECONDS,
    ) -> None:
        """
        Start at the initial delay, doubling up to the maximum.

        :param initial_delay_seconds: the first delay.
        :param max_delay_seconds: the longest delay.
        """
        self.initial_delay_seconds, self.max_delay_seconds = (
            initial_delay_seconds,
            max_delay_seconds,
        )
        self.current = initial_delay_seconds

    def next_delay(self) -> float:
        """
        Return the next delay and double the one after it.

        :returns: seconds to wait before the next reconnect.
        """
        delay = self.current
        self.current = min(self.current * 2, self.max_delay_seconds)
        return delay

    def reset(self) -> None:
        """
        Go back to the initial delay (after a healthy connection).
        """
        self.current = self.initial_delay_seconds


class CursorSaver:
    """
    Remembers how far through the stream we are, so a restart resumes there.

    Tracks the latest message timestamp (time_us) and saves it to the store
    every `every` messages or every `interval_seconds`, whichever is first.
    """

    def __init__(
        self,
        store: CursorStore,
        name: str,
        every: int = CURSOR_SAVE_EVERY_MESSAGES,
        interval_seconds: float = CURSOR_SAVE_INTERVAL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """
        Create a saver for one named cursor.

        :param store: where the cursor is saved.
        :param name: the cursor's name, e.g. "jetstream".
        :param every: save after this many messages.
        :param interval_seconds: or after this many seconds, whichever is
            first.
        :param clock: returns monotonic seconds (injected for tests).
        """
        self.store, self.name = store, name
        self.every, self.interval_seconds = every, interval_seconds
        self.clock = clock
        self.latest: int | None = None
        self._pending = 0
        self._last_save = clock()

    def seen(self, time_us: Any) -> None:
        """
        Note one processed message; save the cursor if it is time to.

        :param time_us: the message's Jetstream timestamp, in microseconds
            (untrusted; anything but an int is ignored).
        """
        if not isinstance(time_us, int):
            return
        self.latest = max(time_us, self.latest or 0)
        self._pending += 1
        seconds_since_save = self.clock() - self._last_save
        if (
            self._pending >= self.every
            or seconds_since_save >= self.interval_seconds
        ):
            self.flush()

    def flush(self) -> None:
        """
        Save the latest cursor now, if anything new was seen.
        """
        if self.latest is not None and self._pending:
            self.store.set_cursor(self.name, self.latest)
        self._pending = 0
        self._last_save = self.clock()


class ProcessingFailures:
    """
    Counts how often the same message has failed to process in a row.

    A failed message is retried by reconnecting (the cursor stays before
    it). This decides when to stop retrying: once one message has failed
    max_attempts times, it is skipped. Messages are identified by their
    time_us; messages without one share the key None.
    """

    def __init__(self, max_attempts: int = MAX_PROCESSING_ATTEMPTS) -> None:
        """
        Start with no failures recorded.

        :param max_attempts: failures of one message before it is skipped
            (at least 1).
        :raises ValueError: when max_attempts is less than 1.
        """
        if max_attempts < 1:
            raise ValueError("max_attempts must be at least 1")
        self.max_attempts = max_attempts
        self.failing_time_us: Any = None
        self.failure_count = 0

    def should_retry(self, time_us: Any) -> bool:
        """
        Record one failure of a message and decide whether to retry it.

        :param time_us: the failed message's Jetstream timestamp (untrusted).
        :returns: True to retry it (reconnect without passing it), False to
            give up and skip it (the count is then reset).
        """
        if self.failure_count and time_us == self.failing_time_us:
            self.failure_count += 1
        else:
            self.failing_time_us, self.failure_count = time_us, 1
        if self.failure_count < self.max_attempts:
            return True
        self.succeeded(time_us)
        return False

    def succeeded(self, time_us: Any) -> None:
        """
        Forget the failures of a message once it has been processed.

        :param time_us: the processed message's Jetstream timestamp.
        """
        if time_us == self.failing_time_us:
            self.failing_time_us, self.failure_count = None, 0


class ListenerChangeSignal:
    """
    Tells the posts connection that the set of hosts with a listener changed.

    The CommitProcessor notices the change (it stores listener records) and
    the JetstreamClient acts on it (it restarts the posts connection), but
    neither should know about the other. main.py creates one signal and
    hands its notify method to the processor and the signal itself to the
    client.
    """

    def __init__(self) -> None:
        """
        Create a signal that has not fired yet.
        """
        self._changed = asyncio.Event()

    def notify(self, dids: list[str]) -> None:
        """
        Fire the signal (the processor's on_listeners_changed callback).

        :param dids: the account ids of every host that now has a listener;
            the client re-reads them from the store, so only the fact that
            they changed matters here.
        """
        self._changed.set()

    def clear(self) -> None:
        """
        Forget earlier changes, before reading the current set of hosts.
        """
        self._changed.clear()

    async def wait(self) -> None:
        """
        Wait until the set of hosts with a listener changes again.
        """
        await self._changed.wait()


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
        await asyncio.gather(
            self.run_stream(
                self.cursor_name,
                [EVENT_NSID, LISTENER_NSID, SUBSCRIPTION_NSID],
                [],
            ),
            self._run_posts(),
        )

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
                logger.warning("jetstream %s disconnected: %r", name, error)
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
                logger.info("jetstream %s connected", name)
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
                "skipping jetstream message %s after %d failed attempts",
                time_us,
                failures.max_attempts,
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
