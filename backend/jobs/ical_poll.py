"""
Background job: poll the operator's iCal feeds (ICAL_FEED_URLS) forever.

Importing one feed is ingest/ical.py's job (import_feed); this module only
repeats it on a timer and keeps going when a feed fails. main.py starts it.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Sequence

import httpx

from ingest.ical import import_feed
from notify.base import Notifier
from store.base import EventStore
from utils.clock import Clock, utcnow
from utils.netguard import trust_configured_url

logger = logging.getLogger(__name__)


async def run_ical_loop(
    store: EventStore,
    notifier: Notifier,
    feed_urls: Sequence[str],
    interval_seconds: float,
    client: httpx.AsyncClient | None = None,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    clock: Clock = utcnow,
) -> None:
    """
    Poll every configured feed forever; a failing feed is logged and
    skipped.

    The feeds come from the operator's ICAL_FEED_URLS, so they are trusted
    (trust_configured_url): they may point at a private host on purpose.

    :param store: the event store.
    :param notifier: tells subscribers about changed events.
    :param feed_urls: the feeds to poll (settings.ical_feed_urls).
    :param interval_seconds: the wait between rounds
        (settings.ical_interval_seconds).
    :param client: HTTP client to use; None creates (and closes) one.
    :param sleep: waits between rounds (injected for tests).
    :param clock: returns the current time (injected for tests).
    """
    if not feed_urls:
        return
    http_client = client or httpx.AsyncClient()
    try:
        while True:
            for url in feed_urls:
                await _import_logged(url, store, notifier, http_client, clock)
            await sleep(interval_seconds)
    finally:
        if client is None:
            await http_client.aclose()


async def _import_logged(
    url: str,
    store: EventStore,
    notifier: Notifier,
    client: httpx.AsyncClient,
    clock: Clock,
) -> None:
    """
    Import one feed, logging (not raising) any failure.

    :param url: the feed's URL.
    :param store: the event index.
    :param notifier: tells subscribers about changed events.
    :param client: the HTTP client that downloads the feed.
    :param clock: returns the current time.
    """
    try:
        imported_count = await import_feed(
            url,
            store,
            notifier,
            client,
            clock,
            url_guard=trust_configured_url,
        )
        logger.info("imported %d events from %s", imported_count, url)
    except Exception as error:  # keep polling other feeds / next round
        logger.warning("ical import failed for %s: %r", url, error)
