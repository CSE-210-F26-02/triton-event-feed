"""
Time helpers shared by the whole backend.

Every module that needs "now" takes a clock argument that defaults to
utcnow, so tests can pass a fixed time instead. as_utc exists because
SQLite and some iCal feeds hand back "naive" datetimes (no time zone);
everything in this backend is stored and compared in UTC.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime

# A function that returns "now": utcnow in production, a fixed time in tests.
type Clock = Callable[[], datetime]


def utcnow() -> datetime:
    """
    Return the current time in UTC (the default injectable clock).

    :returns: an aware datetime in UTC.
    """
    return datetime.now(UTC)


def as_utc(moment: datetime) -> datetime:
    """
    Treat a naive datetime as UTC; leave aware ones unchanged.

    :param moment: the time to normalise.
    :returns: an aware datetime.
    """
    if moment.tzinfo is None:
        return moment.replace(tzinfo=UTC)
    return moment
