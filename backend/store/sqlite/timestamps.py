"""
How the SQLite index writes times: fixed-width UTC ISO strings, so sorting
the text sorts the times and SQLite can compare them as text.
"""

from __future__ import annotations

from datetime import UTC, datetime

# Every stored time has microseconds, so every string has the same width.
STORED_TIME_PRECISION = "microseconds"


def to_iso(moment: datetime) -> str:
    """
    Format a time as a fixed-width UTC ISO string.

    Fixed width means sorting the strings sorts the times, so SQLite can
    compare them as text. Naive datetimes are treated as UTC.

    :param moment: the time to format.
    :returns: e.g. "2026-12-01T18:00:00.000000+00:00".
    """
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC).isoformat(timespec=STORED_TIME_PRECISION)


def from_iso(text: str) -> datetime:
    """
    Parse a string written by to_iso.

    :param text: the stored time.
    :returns: the time, in UTC.
    :raises ValueError: when the text is not an ISO time.
    """
    return datetime.fromisoformat(text)
