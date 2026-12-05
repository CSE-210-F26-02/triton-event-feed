"""
Tests for the JSON views the API returns (api/views.py).
"""

from datetime import timedelta

import pytest

from api import views
from api.views import (
    EventDetailView,
    EventView,
    GroupView,
    colliding_view_keys,
    ensure_view_keys_are_distinct,
    event_view,
    group_view,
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
        "groupName",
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


def test_the_event_view_model_declares_exactly_the_flattened_keys():
    # EventView documents event_view's JSON: index metadata (without the
    # nested record) beside the record's fields, plus the status. A field
    # added to IndexedEvent or EventRecord must show up in the model too.
    flattened_keys = (
        json_field_names(IndexedEvent, exclude={"record"})
        | json_field_names(EventRecord, exclude=set())
        | {"status", "groupName"}
    )
    assert json_field_names(EventView, exclude=set()) == flattened_keys
    assert json_field_names(EventDetailView, exclude=set()) == (
        flattened_keys | {"updates"}
    )


def test_event_views_validate_against_the_event_view_model(make_event, now):
    for event in (
        make_event(group="ACM", author_handle="acm.test"),
        make_event("bare", cid=None, source="ical"),
    ):
        view = event_view(event, now)
        model = EventView.model_validate(view)
        assert model.status == "upcoming"
        assert (
            model.model_dump(mode="json", by_alias=True, exclude_unset=True)
            == view
        )


def test_event_view_carries_the_group_name_it_is_given(make_event, now):
    event = make_event(group="ACM")
    assert event_view(event, now)["groupName"] is None
    assert event_view(event, now, "ACM at UCSD")["groupName"] == "ACM at UCSD"


@pytest.mark.parametrize("added_key", ["status", "groupName"])
def test_a_record_field_named_like_an_added_key_is_a_clash(added_key):
    assert colliding_view_keys({"uri"}, {added_key}) == {added_key}


def test_group_view_flattens_the_group_and_adds_its_event_count(
    make_group,
):
    group = make_group(description="Computing club.", author_handle="acm.t")
    view = group_view(group, 3)
    assert set(view) == {
        "uri", "cid", "authorDid", "authorHandle", "name", "description",
        "createdAt", "indexedAt", "updatedAt", "eventCount",
    }  # fmt: skip
    assert view["name"] == "ACM at UCSD"
    assert view["eventCount"] == 3
    model = GroupView.model_validate(view)
    assert model.model_dump(mode="json", by_alias=True) == view
