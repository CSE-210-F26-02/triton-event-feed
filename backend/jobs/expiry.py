"""
Periodic removal of ended events, notifying subscribers first.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta

from config import Settings
from models import IndexedEvent
from notify.base import Notifier
from store.base import EventStore
from utils.clock import as_utc, utcnow

logger = logging.getLogger(__name__)


async def _notify_and_unsubscribe(
    store: EventStore, notifier: Notifier, event: IndexedEvent
) -> None:
    """
    Tell an expired event's subscribers it has ended, then drop them.

    Dropping the subscriptions is what makes "notified once" hold: the next
    sweep asks only for ended events that still have subscribers
    (ended_events_with_subscribers), so this event is never returned again.

    :param store: the event index.
    :param notifier: sends the "expired" notifications.
    :param event: the event that has ended.
    """
    await notifier.publish(
        event.uri, "expired", f"{event.record.name} has ended"
    )
    store.delete_subscriptions_to(event.uri)


async def sweep_once(
    store: EventStore,
    notifier: Notifier,
    now: datetime,
    grace_seconds: int,
    purge_days: float = 0.0,
) -> list[str]:
    """
    Notify subscribers of newly ended events and purge old ones.

    :param store: the event store.
    :param notifier: tells subscribers their event has ended.
    :param now: the current time.
    :param grace_seconds: how long after endsAt an event counts as ended.
    :param purge_days: how long after that an event is deleted.
    :returns: The URIs of the deleted events.
    """
    expiry_cutoff = as_utc(now) - timedelta(seconds=grace_seconds)
    for event in store.ended_events_with_subscribers(expiry_cutoff):
        await _notify_and_unsubscribe(store, notifier, event)

    purge_cutoff = expiry_cutoff - timedelta(days=purge_days)
    removed = store.delete_expired(purge_cutoff)
    if removed:
        logger.info("purged %d expired event(s)", len(removed))
    return removed


async def run_expiry_loop(
    store: EventStore, notifier: Notifier, settings: Settings
) -> None:
    """
    Run sweep_once forever; a failed sweep is logged, not fatal.

    :param store: the event store.
    :param notifier: tells subscribers their event has ended.
    :param settings: supplies the grace period, purge age and interval.
    """
    while True:
        try:
            await sweep_once(
                store,
                notifier,
                utcnow(),
                settings.expiry_grace_seconds,
                settings.expiry_purge_days,
            )
        except Exception:
            logger.exception("expiry sweep failed")
        await asyncio.sleep(settings.expiry_interval_seconds)
