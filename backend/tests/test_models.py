"""
Tests for the shared domain models and rules (models.py).
"""

import pytest

from atproto_ids import EVENT_NSID, GROUP_NSID
from models import (
    EventRecord,
    ListenerRecord,
    SubscriptionRecord,
    group_label,
    normalize_tag,
)

EVENT_URI = f"at://did:plc:host/{EVENT_NSID}/3kevent"


@pytest.mark.parametrize(
    ("typed", "stored"),
    [
        ("food", "food"),
        ("#Food", "food"),
        ("  #FreeFood ", "freefood"),
        ("##double", "double"),
        ("FOOD", "food"),
        ("#", ""),
        ("   ", ""),
        ("", ""),
    ],
)
def test_normalize_tag(typed, stored):
    assert normalize_tag(typed) == stored


def test_event_tags_are_normalized_and_deduplicated():
    record = EventRecord.model_validate(
        {
            "name": "Tacos",
            "startsAt": "2026-12-01T18:00:00Z",
            "endsAt": "2026-12-01T20:00:00Z",
            "location": {"lat": "32.88", "lng": "-117.23"},
            "tags": ["#Food", "food", " MUSIC", "#", ""],
            "createdAt": "2026-11-01T00:00:00Z",
        }
    )
    assert record.tags == ["food", "music"]


def test_listener_hashtag_is_normalized():
    listener = ListenerRecord.model_validate(
        {
            "subject": EVENT_URI,
            "hashtag": " #TacoNight",
            "createdAt": "2026-11-01T00:00:00Z",
        }
    )
    assert listener.hashtag == "taconight"


def test_subscription_record_reads_its_strong_ref():
    subscription = SubscriptionRecord.model_validate(
        {
            "subject": {"uri": EVENT_URI, "cid": "bafy"},
            "createdAt": "2026-11-01T00:00:00Z",
        }
    )
    assert subscription.subject.uri == EVENT_URI
    assert subscription.subject.cid == "bafy"


def test_group_label_is_the_record_key():
    assert group_label(f"at://did:plc:acm/{GROUP_NSID}/acm") == "acm"
