"""
Tests for the shared time helpers (utils/clock.py).
"""

from datetime import UTC, datetime, timedelta, timezone

from utils.clock import as_utc, utcnow

PACIFIC_STANDARD_TIME = timezone(timedelta(hours=-8))


def test_utcnow_is_aware_and_in_utc():
    assert utcnow().tzinfo is UTC


def test_as_utc_marks_naive_times_as_utc():
    naive = datetime(2026, 11, 12, 18, 0)
    assert as_utc(naive) == datetime(2026, 11, 12, 18, 0, tzinfo=UTC)


def test_as_utc_leaves_aware_times_unchanged():
    pacific = datetime(2026, 11, 12, 10, 0, tzinfo=PACIFIC_STANDARD_TIME)
    assert as_utc(pacific) is pacific
