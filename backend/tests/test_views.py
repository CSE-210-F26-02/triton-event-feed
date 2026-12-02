"""
Tests for the JSON views the API returns (api/views.py).
"""

from datetime import timedelta

import pytest

from api import views
from api.views import (
    colliding_view_keys,
    ensure_view_keys_are_distinct,
    event_view,
    json_field_names,
)
from models import EventRecord, IndexedEvent


def test_event_view_shape(make_event, now):
    event = make_event(
        tags=["food"], group="ACM", author_handle="acm.bsky.social"
    )
    view = event_view(event, now)
    assert set(view) == {
        "uri", "cid", "authorDid", "authorHandle", "source", "name",
        "description", "startsAt", "endsAt", "location", "tags", "group",
        "sourceUrl", "indexedAt", "updatedAt", "status", "createdAt",
    }  # fmt: skip
    assert view["group"]["uri"].endswith("/app.communitymap.group/ACM")
    assert view["authorHandle"] == "acm.bsky.social"
    assert view["location"] == {  # optional fields it lacks are left out
        "name": "Price Center", "lat": "32.8797", "lng": "-117.2362",
    }  # fmt: skip
    assert view["tags"] == ["food"]
    assert isinstance(view["startsAt"], str)


def test_status(make_event, now):
    assert (
        event_view(make_event(start_in_hours=1, end_in_hours=2), now)["status"]
        == "upcoming"
    )
    assert (
        event_view(make_event(start_in_hours=-1, end_in_hours=2), now)[
            "status"
        ]
        == "live"
    )
    assert (
        event_view(make_event(start_in_hours=-1, end_in_hours=0.5), now)[
            "status"
        ]
        == "ending_soon"
    )
    assert (
        event_view(make_event(start_in_hours=0, end_in_hours=1), now)["status"]
        == "ending_soon"
    )


def test_status_naive_now(make_event, now):
    naive = (now + timedelta(minutes=1)).replace(tzinfo=None)
    assert (
        event_view(make_event(start_in_hours=0, end_in_hours=3), naive)[
            "status"
        ]
        == "live"
    )


def test_event_record_and_index_metadata_keys_do_not_clash():
    metadata_keys = json_field_names(IndexedEvent, exclude={"record"})
    record_keys = json_field_names(EventRecord, exclude=set())
    assert "uri" in metadata_keys and "name" in record_keys
    assert colliding_view_keys(metadata_keys, record_keys) == set()
    ensure_view_keys_are_distinct()  # does not raise


@pytest.mark.parametrize(
    ("metadata_keys", "record_keys", "clashes"),
    [
        ({"uri", "source"}, {"name", "source"}, {"source"}),
        ({"uri"}, {"status"}, {"status"}),
        ({"status"}, {"name"}, {"status"}),
        ({"uri"}, {"name"}, set()),
    ],
)
def test_colliding_view_keys_finds_every_overwrite(
    metadata_keys, record_keys, clashes
):
    assert colliding_view_keys(metadata_keys, record_keys) == clashes


def test_a_record_field_named_like_metadata_stops_startup(monkeypatch):
    monkeypatch.setattr(
        views,
        "json_field_names",
        lambda model, exclude: {"uri", "name"},
    )
    with pytest.raises(TypeError, match="uri"):
        views.ensure_view_keys_are_distinct()
