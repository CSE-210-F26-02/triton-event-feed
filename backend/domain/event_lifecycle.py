"""
When an event is upcoming, live, ending soon or ended, and until when an
ended event is still listed.

These rules are shared: api/views.py shows the status on every event,
api/events.py hides ended events from listings, and jobs/expiry.py tells
subscribers that an event has ended. Keeping them here means the list, the
detail page and the expiry sweep can never disagree.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Literal

from models import EventRecord
from utils.clock import as_utc

# A live event is "ending soon" when it ends within this long.
ENDING_SOON_WINDOW = timedelta(hours=1)

EventStatus = Literal["upcoming", "live", "ending_soon", "ended"]


def event_status(record: EventRecord, now: datetime) -> EventStatus:
    """
    Classify an event as upcoming, live, ending soon or ended.

    An event that ends exactly at `now` has ended; one that starts exactly
    at `now` is live (or ending soon).

    :param record: the event's content (its startsAt and endsAt are used).
    :param now: the current time (a naive time is read as UTC).
    :returns: the event's status at `now`.
    """
    current_time = as_utc(now)
    ends_at = as_utc(record.ends_at)
    if current_time >= ends_at:
        return "ended"
    if current_time < as_utc(record.starts_at):
        return "upcoming"
    if ends_at - current_time <= ENDING_SOON_WINDOW:
        return "ending_soon"
    return "live"


def visible_cutoff(now: datetime, grace_seconds: float) -> datetime:
    """
    The moment before which ended events are hidden from listings and count
    as expired: an event stays listed for `grace_seconds` after it ends.

    :param now: the current time (a naive time is read as UTC).
    :param grace_seconds: how long an event stays visible after it ends
        (settings.expiry_grace_seconds); must not be negative.
    :returns: now minus the grace period, in UTC.
    :raises ValueError: when grace_seconds is negative.
    """
    if grace_seconds < 0:
        raise ValueError("grace_seconds must not be negative")
    return as_utc(now) - timedelta(seconds=grace_seconds)
