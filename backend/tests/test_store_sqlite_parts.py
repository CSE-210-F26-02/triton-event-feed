"""
Tests for the building blocks of the SQLite index (store/sqlite/): the
paging cursor codec, the shared database, batched notifications, and a role
class used on its own.
"""

import base64

import pytest

from models import Location, Notification
from store.base import InvalidCursorError
from store.sqlite import decode_cursor, encode_cursor
from store.sqlite.cursors import SqliteCursorStore
from store.sqlite.database import SqliteDatabase
from store.sqlite.event_rows import event_coordinates
from store.sqlite.store import open_upgraded_database

STORED_TIME = "2026-12-01T18:00:00.000000+00:00"
EVENT_URI = "at://did:plc:a/app.communitymap.event/1"


def base64_cursor(decoded_text: bytes) -> str:
    """
    Encode raw cursor text the way encode_cursor does.

    :param decoded_text: the bytes inside the cursor.
    :returns: the URL-safe base64 cursor.
    """
    return base64.urlsafe_b64encode(decoded_text).decode()


def make_notification(subscriber_did: str, now) -> Notification:
    """
    Build an unsaved notification for one subscriber.

    :param subscriber_did: who it is for.
    :param now: when it was made.
    :returns: the notification.
    """
    return Notification(
        subscriber_did=subscriber_did,
        event_uri=EVENT_URI,
        kind="updated",
        message="changed",
        created_at=now,
    )


def test_cursor_round_trip_keeps_a_uri_with_the_separator():
    uri_with_separator = "at://did:plc:a/x/1|2"
    cursor = encode_cursor("newest", STORED_TIME, uri_with_separator)
    assert decode_cursor(cursor, "newest") == (STORED_TIME, uri_with_separator)


@pytest.mark.parametrize(
    "cursor",
    [
        "!!!not-base64",
        base64_cursor(b"\xff\xfe"),  # not UTF-8
        base64_cursor(b"nopipe"),
        base64_cursor(b"soonest|not-a-time|at://x"),
        base64_cursor(b"soonest|" + STORED_TIME.encode() + b"|"),
        encode_cursor("newest", STORED_TIME, EVENT_URI),  # other sort
    ],
)
def test_malformed_cursors_raise_invalid_cursor_error(cursor):
    with pytest.raises(InvalidCursorError):
        decode_cursor(cursor, "soonest")


def test_invalid_cursor_error_is_still_a_value_error():
    assert issubclass(InvalidCursorError, ValueError)


def test_add_notifications_saves_a_batch_in_order(store, now):
    batch = [
        make_notification("did:plc:a", now),
        make_notification("did:plc:b", now),
        make_notification("did:plc:a", now),
    ]
    saved = store.add_notifications(batch)
    saved_ids = [notification.id for notification in saved]
    assert saved_ids == sorted(saved_ids) and len(set(saved_ids)) == 3
    assert [item.subscriber_did for item in saved] == [
        "did:plc:a",
        "did:plc:b",
        "did:plc:a",
    ]
    assert store.list_notifications("did:plc:a") == [saved[0], saved[2]]


def test_add_notifications_of_nothing_saves_nothing(store):
    assert store.add_notifications([]) == []
    assert store.list_notifications("did:plc:a") == []


def test_a_bad_item_rolls_back_the_whole_batch(store, now):
    batch = [make_notification("did:plc:a", now), "not a notification"]
    with pytest.raises(TypeError):
        store.add_notifications(batch)  # type: ignore[list-item]
    assert store.list_notifications("did:plc:a") == []


def test_batched_and_single_notifications_share_one_sequence(store, now):
    first = store.add_notification(make_notification("did:plc:a", now))
    [second] = store.add_notifications([make_notification("did:plc:a", now)])
    assert first.id is not None and second.id == first.id + 1


def test_a_database_needs_a_path():
    with pytest.raises(ValueError):
        SqliteDatabase("")


def test_a_role_class_works_on_its_own():
    database = open_upgraded_database(":memory:")
    try:
        cursors = SqliteCursorStore(database)
        cursors.set_cursor("jetstream", 9)
        assert cursors.get_cursor("jetstream") == 9
    finally:
        database.close()


def test_non_finite_coordinates_are_stored_as_missing(make_event):
    event = make_event()
    unplaced = Location.model_construct(name="Nowhere", lat="nan", lng="1")
    record = event.record.model_copy(update={"location": unplaced})
    assert event_coordinates(record) == (None, None)
    assert event_coordinates(event.record) == (32.8797, -117.2362)
