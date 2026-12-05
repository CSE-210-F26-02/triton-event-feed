"""
Tests for the event status and visibility rules (domain/event_lifecycle.py).
"""

from datetime import timedelta

import pytest

from domain.event_lifecycle import (
    ENDING_SOON_WINDOW,
    event_status,
    visible_cutoff,
)


@pytest.mark.parametrize(
    ("start_in_hours", "end_in_hours", "expected_status"),
    [
        (1, 2, "upcoming"),
        (-1, 2, "live"),
        (0, 2, "live"),  # starting exactly now is live
        (-1, 0.5, "ending_soon"),
        (0, 1, "ending_soon"),  # exactly the window away
        (-2, 0, "ended"),  # ending exactly now has ended
        (-3, -1, "ended"),
    ],
)
def test_event_status(
    make_event, now, start_in_hours, end_in_hours, expected_status
):
    event = make_event(
        start_in_hours=start_in_hours, end_in_hours=end_in_hours
    )
    assert event_status(event.record, now) == expected_status


def test_event_status_reads_a_naive_now_as_utc(make_event, now):
    event = make_event(start_in_hours=0, end_in_hours=3)
    naive_now = (now + timedelta(minutes=1)).replace(tzinfo=None)
    assert event_status(event.record, naive_now) == "live"


def test_ending_soon_window_is_one_hour():
    assert ENDING_SOON_WINDOW == timedelta(hours=1)


def test_visible_cutoff_subtracts_the_grace_period(now):
    assert visible_cutoff(now, 0) == now
    assert visible_cutoff(now, 3600) == now - timedelta(hours=1)


def test_visible_cutoff_reads_a_naive_now_as_utc(now):
    cutoff = visible_cutoff(now.replace(tzinfo=None), 60)
    assert cutoff == now - timedelta(minutes=1)
    assert cutoff.tzinfo is not None


def test_visible_cutoff_refuses_a_negative_grace(now):
    with pytest.raises(ValueError, match="negative"):
        visible_cutoff(now, -1)
