"""
Tests for the SQLite event index (store/sqlite/), through SqliteStore.
"""

import sqlite3
from datetime import UTC, datetime, timedelta

import pytest

from models import (
    BoundingBox,
    Count,
    EventQuery,
    EventUpdate,
    Listener,
    ListenerRecord,
    Location,
    Notification,
)
from seed import seed
from store.base import InvalidCursorError
from store.sqlite import SCHEMA_VERSION, SqliteStore, to_iso
from tests.conftest import SUBSCRIBER_DID, group_ref, subscription_record_uri


def uris(page):
    """
    The record keys (last URI segment) of a page of events.

    :param page: a page from query_events.
    :returns: the record keys, in order.
    """
    return [event.uri.rsplit("/", 1)[1] for event in page.events]


def test_upsert_created_updated_unchanged(store, make_event):
    event = make_event()
    assert store.upsert_event(event) == "created"
    assert store.upsert_event(event) == "unchanged"
    assert (
        store.upsert_event(event.model_copy(update={"cid": "bafy2"}))
        == "updated"
    )
    changed = make_event(name="Renamed", cid="bafy2")
    assert store.upsert_event(changed) == "updated"
    assert store.get_event(event.uri).record.name == "Renamed"


def test_update_keeps_original_indexed_at(store, make_event, now):
    store.upsert_event(make_event())
    later = make_event(
        name="New", cid="bafy2", indexed_at=now + timedelta(hours=1)
    )
    store.upsert_event(later)
    assert store.get_event(later.uri).indexed_at == now


def test_get_event_roundtrip(store, make_event):
    event = make_event(
        tags=["food"], group="ACM", author_handle="a.bsky.social"
    )
    store.upsert_event(event)
    assert store.get_event(event.uri) == event
    assert store.get_event("at://nope") is None


def test_location_without_a_name_round_trips(store, make_event, now):
    event = make_event(group="ACM")
    nameless_location = Location(lat="32.88", lng="-117.24")
    record = event.record.model_copy(update={"location": nameless_location})
    store.upsert_event(event.model_copy(update={"record": record}))
    saved = store.get_event(event.uri)
    assert saved is not None
    assert saved.record.location.name is None
    assert saved.record.group == group_ref("ACM")
    assert store.list_groups(now)[0].value == group_ref("ACM").uri


def test_delete_event(store, make_event):
    event = make_event(tags=["food"])
    store.upsert_event(event)
    store.save_subscription(
        subscription_record_uri(SUBSCRIBER_DID, "s1"),
        SUBSCRIBER_DID,
        event.uri,
    )
    assert store.delete_event(event.uri) is True
    assert store.subscribers_of(event.uri) == []
    assert store.delete_event(event.uri) is False
    assert store.get_event(event.uri) is None
    assert store.list_tags(datetime.now(UTC)) == []


def test_query_hides_expired_and_orders(store, make_event, now):
    store.upsert_event(make_event("b", start_in_hours=2, end_in_hours=3))
    store.upsert_event(make_event("a", start_in_hours=2, end_in_hours=3))
    store.upsert_event(make_event("c", start_in_hours=-1, end_in_hours=1))
    store.upsert_event(make_event("old", start_in_hours=-3, end_in_hours=-2))
    assert uris(store.query_events(EventQuery(), now)) == ["c", "a", "b"]
    query = EventQuery(ends_after=now - timedelta(hours=5))
    assert uris(store.query_events(query, now)) == ["old", "c", "a", "b"]


def test_query_filters(store, make_event, now):
    store.upsert_event(
        make_event("1", tags=["food", "free"], group="ACM", name="Pizza Night")
    )
    store.upsert_event(
        make_event("2", tags=["music"], description="Live JAZZ band")
    )
    store.upsert_event(
        make_event(
            "3",
            tags=["tech"],
            location="Geisel Library",
            start_in_hours=10,
            end_in_hours=11,
        )
    )
    assert uris(
        store.query_events(EventQuery(tags=["music", "free"]), now)
    ) == ["1", "2"]
    assert uris(store.query_events(EventQuery(tags=["#Food"]), now)) == ["1"]
    acm = group_ref("ACM").uri
    assert uris(store.query_events(EventQuery(group=acm), now)) == ["1"]
    assert uris(store.query_events(EventQuery(group=acm.lower()), now)) == []
    assert uris(store.query_events(EventQuery(text="pizza"), now)) == ["1"]
    assert uris(store.query_events(EventQuery(text="jazz"), now)) == ["2"]
    assert uris(store.query_events(EventQuery(text="geisel"), now)) == ["3"]
    before = EventQuery(starts_before=now + timedelta(hours=5))
    assert uris(store.query_events(before, now)) == ["1", "2"]


def test_query_pagination(store, make_event, now):
    for index in range(5):
        store.upsert_event(
            make_event(
                f"e{index}", start_in_hours=1 + index // 2, end_in_hours=10
            )
        )
    seen: list[str] = []
    query = EventQuery(limit=2)
    while True:
        page = store.query_events(query, now)
        seen += uris(page)
        if page.cursor is None:
            break
        query = query.model_copy(update={"cursor": page.cursor})
    assert seen == ["e0", "e1", "e2", "e3", "e4"]


def test_query_exact_page_has_no_cursor(store, make_event, now):
    store.upsert_event(make_event("a"))
    store.upsert_event(make_event("b"))
    assert store.query_events(EventQuery(limit=2), now).cursor is None


def test_query_bad_cursor(store, now):
    with pytest.raises(InvalidCursorError):
        store.query_events(EventQuery(cursor="!!!not-base64"), now)
    with pytest.raises(InvalidCursorError):
        store.query_events(EventQuery(cursor="bm9waXBl"), now)  # "nopipe"


def test_naive_datetimes_are_utc(store, make_event, now):
    store.upsert_event(make_event("a", start_in_hours=-1, end_in_hours=1))
    naive_now = now.astimezone(UTC).replace(tzinfo=None)
    assert uris(store.query_events(EventQuery(), naive_now)) == ["a"]
    assert to_iso(naive_now) == to_iso(now)


def test_delete_expired_cascades(store, make_event, now):
    old = make_event("old", start_in_hours=-3, end_in_hours=-1, tags=["food"])
    live = make_event("live", start_in_hours=-1, end_in_hours=1, tags=["food"])
    store.upsert_event(old)
    store.upsert_event(live)
    store.save_subscription(
        subscription_record_uri(SUBSCRIBER_DID, "s1"), SUBSCRIBER_DID, old.uri
    )
    store.save_subscription(
        subscription_record_uri(SUBSCRIBER_DID, "s2"), SUBSCRIBER_DID, live.uri
    )
    store.add_update(EventUpdate(event_uri=old.uri, text="hi", created_at=now))
    assert store.delete_expired(now) == [old.uri]
    assert store.get_event(old.uri) is None
    assert store.list_updates(old.uri) == []
    assert store.subscriptions_of(SUBSCRIBER_DID) == [live.uri]
    assert store.list_tags(now - timedelta(hours=5)) == [
        Count(value="food", count=1)
    ]


def test_list_tags_and_groups(store, make_event, now):
    store.upsert_event(make_event("1", tags=["food", "free"], group="ACM"))
    store.upsert_event(make_event("2", tags=["free", "music"], group="KSDT"))
    store.upsert_event(make_event("3", tags=["free"], group="ACM"))
    store.upsert_event(
        make_event(
            "x", tags=["zzz"], group="Gone", start_in_hours=-3, end_in_hours=-2
        )
    )
    assert store.list_tags(now) == [
        Count(value="free", count=3),
        Count(value="food", count=1),
        Count(value="music", count=1),
    ]
    assert store.list_groups(now) == [
        Count(value=group_ref("ACM").uri, count=2, label="ACM"),
        Count(value=group_ref("KSDT").uri, count=1, label="KSDT"),
    ]


def test_updates(store, now):
    store.add_update(
        EventUpdate(event_uri="u", text="2nd", created_at=now + timedelta(1))
    )
    store.add_update(
        EventUpdate(
            event_uri="u", text="1st", source_uri="at://p", created_at=now
        )
    )
    stored = store.list_updates("u")
    assert [update.text for update in stored] == ["1st", "2nd"]
    assert stored[0].source_uri == "at://p"
    assert stored[0].created_at == now


def test_listeners(store, now):
    record = ListenerRecord(
        subject="at://did:a/x/1", hashtag="#Party", created_at=now
    )
    store.upsert_listener(
        Listener(uri="at://did:a/l/1", author_did="did:a", record=record)
    )
    store.upsert_listener(
        Listener(uri="at://did:b/l/1", author_did="did:b", record=record)
    )
    assert store.listener_dids() == ["did:a", "did:b"]
    [stored] = store.listeners_for_did("did:a")
    assert stored.record.hashtag == "party"
    assert store.delete_listener("at://did:a/l/1") is True
    assert store.delete_listener("at://did:a/l/1") is False
    assert store.listener_dids() == ["did:b"]


def test_subscriptions_are_keyed_by_record_and_listed_by_did(store):
    alice, bob = "did:plc:alice", "did:plc:bob"
    alice_first = subscription_record_uri(alice, "s1")
    alice_duplicate = subscription_record_uri(alice, "s2")
    store.save_subscription(alice_first, alice, "at://e1")
    store.save_subscription(alice_first, alice, "at://e1")  # idempotent
    store.save_subscription(alice_duplicate, alice, "at://e1")
    store.save_subscription(subscription_record_uri(bob, "s1"), bob, "at://e1")
    store.save_subscription(
        subscription_record_uri(alice, "s3"), alice, "at://e2"
    )
    assert store.subscribers_of("at://e1") == [alice, bob]  # once each
    assert store.subscriptions_of(alice) == ["at://e1", "at://e2"]
    # Two records for one event: deleting one keeps the subscription.
    store.delete_subscription(alice_first)
    assert store.subscribers_of("at://e1") == [alice, bob]
    store.delete_subscription(alice_duplicate)
    store.delete_subscription(alice_duplicate)  # idempotent
    assert store.subscribers_of("at://e1") == [bob]


def test_updated_subscription_record_follows_its_new_event(store):
    record_uri = subscription_record_uri(SUBSCRIBER_DID, "s1")
    store.save_subscription(record_uri, SUBSCRIBER_DID, "at://e1")
    store.save_subscription(record_uri, SUBSCRIBER_DID, "at://e2")
    assert store.subscriptions_of(SUBSCRIBER_DID) == ["at://e2"]


def test_delete_subscriptions_to_one_event(store):
    store.save_subscription(
        subscription_record_uri("did:plc:a", "s1"), "did:plc:a", "at://e1"
    )
    store.save_subscription(
        subscription_record_uri("did:plc:b", "s1"), "did:plc:b", "at://e1"
    )
    store.save_subscription(
        subscription_record_uri("did:plc:a", "s2"), "did:plc:a", "at://e2"
    )
    store.delete_subscriptions_to("at://e1")
    assert store.subscribers_of("at://e1") == []
    assert store.subscribers_of("at://e2") == ["did:plc:a"]


def test_obsolete_anonymous_subscriptions_table_is_dropped(tmp_path):
    database_path = str(tmp_path / "old.db")
    old_database = sqlite3.connect(database_path)
    old_database.execute(
        "CREATE TABLE subscriptions (subscriber_id TEXT, event_uri TEXT)"
    )
    old_database.commit()
    old_database.close()
    upgraded = SqliteStore(database_path)
    tables = {
        row[0]
        for row in upgraded.database.connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
        )
    }
    upgraded.close()
    assert "subscriptions" not in tables
    assert "subscription_records" in tables


def test_notifications(store, now):
    def make_notification(subscriber_did: str) -> Notification:
        """
        Build an unsaved notification for one subscriber.

        :param subscriber_did: who it is for.
        :returns: the notification.
        """
        return Notification(
            subscriber_did=subscriber_did,
            event_uri="at://e",
            kind="updated",
            message="m",
            created_at=now,
        )

    first_notification = store.add_notification(make_notification("a"))
    store.add_notification(make_notification("b"))
    second_notification = store.add_notification(make_notification("a"))
    assert (
        first_notification.id is not None
        and second_notification.id > first_notification.id
    )
    assert store.list_notifications("a") == [
        first_notification,
        second_notification,
    ]
    assert store.list_notifications("a", since_id=first_notification.id) == [
        second_notification
    ]


def test_cursors(store):
    assert store.get_cursor("jetstream") is None
    store.set_cursor("jetstream", 5)
    store.set_cursor("jetstream", 7)
    assert store.get_cursor("jetstream") == 7


def propagation_rows(store):
    """
    Every saved propagation sample, in insertion order.

    :param store: the SQLite store under test.
    :returns: (event_uri, cid, duration_ms) tuples.
    """
    rows = store.database.fetch_all(
        "SELECT event_uri, cid, duration_ms FROM propagation_metrics"
        " ORDER BY rowid"
    )
    return [tuple(row) for row in rows]


def test_propagation_metrics_are_idempotent(store, now):
    event_uri = "at://did:plc:a/app.communitymap.event/1"
    store.record_propagation(event_uri, "bafy1", 1250, now)
    store.record_propagation(event_uri, "bafy1", 9999, now)  # a replay
    store.record_propagation(event_uri, "bafy2", 40, now)  # a new version
    assert propagation_rows(store) == [
        (event_uri, "bafy1", 1250),
        (event_uri, "bafy2", 40),
    ]


def test_propagation_metrics_handle_missing_cid_and_negative_time(store, now):
    event_uri = "at://did:plc:a/app.communitymap.event/1"
    store.record_propagation(event_uri, None, -500, now)
    store.record_propagation(event_uri, None, 700, now)
    assert propagation_rows(store) == [(event_uri, "", 0)]


def test_propagation_table_added_to_an_existing_database(tmp_path, now):
    database_path = str(tmp_path / "db.sqlite")
    first_store = SqliteStore(database_path)
    first_store.database.connection.execute("DROP TABLE propagation_metrics")
    first_store.close()
    reopened_store = SqliteStore(database_path)
    reopened_store.record_propagation("at://x", "bafy", 1, now)
    assert propagation_rows(reopened_store) == [("at://x", "bafy", 1)]
    reopened_store.close()


def test_file_store_persists(tmp_path, make_event):
    path = str(tmp_path / "sub" / "db.sqlite")
    first_store = SqliteStore(path)
    first_store.upsert_event(make_event())
    first_store.close()
    reopened_store = SqliteStore(path)
    assert reopened_store.get_event(make_event().uri) is not None
    reopened_store.close()


def test_seed_stores_the_group_of_every_grouped_sample_event(store, now):
    seed(store, now)
    page = store.query_events(EventQuery(limit=100), now)
    group_uris = {
        event.record.group.uri for event in page.events if event.record.group
    }
    assert group_uris
    names = store.group_names(sorted(group_uris))
    assert set(names) == group_uris
    assert "ACM at UCSD" in names.values()
    for group in store.list_group_records():
        # Only a group's own creator can put events in it.
        assert group.uri.startswith(f"at://{group.author_did}/")


def test_seed(store, now):
    assert seed(store, now) == 12
    page = store.query_events(EventQuery(limit=100), now)
    assert len(page.events) == 12
    live = [
        event
        for event in page.events
        if event.record.starts_at <= now <= event.record.ends_at
    ]
    assert len(live) >= 2
    assert any(
        event.record.ends_at - now <= timedelta(hours=1) for event in live
    )
    assert all(
        event.record.starts_at < now + timedelta(days=7)
        for event in page.events
    )


def test_query_sort_newest_and_pagination(store, make_event, now):
    for index in range(5):
        event = make_event(
            f"e{index}", start_in_hours=10 - index, end_in_hours=20
        )
        record = event.record.model_copy(
            update={"created_at": now + timedelta(minutes=index)}
        )
        store.upsert_event(event.model_copy(update={"record": record}))

    seen: list[str] = []
    query = EventQuery(sort="newest", limit=2)
    while True:
        page = store.query_events(query, now)
        seen += uris(page)
        if page.cursor is None:
            break
        query = query.model_copy(update={"cursor": page.cursor})
    assert seen == ["e4", "e3", "e2", "e1", "e0"]

    # Cursor from one sort mode is rejected for the other
    first_page = store.query_events(EventQuery(sort="soonest", limit=1), now)
    with pytest.raises(ValueError):
        store.query_events(
            EventQuery(sort="newest", cursor=first_page.cursor), now
        )


def test_query_bbox_and_antimeridian(store, make_event, now):
    def store_event_at(rkey: str, lat: str, lng: str):
        """
        Store an event at a position.

        :param rkey: the record key, also used as the place name.
        :param lat: the latitude.
        :param lng: the longitude.
        """
        event = make_event(rkey)
        record = event.record.model_copy(
            update={"location": Location(name=rkey, lat=lat, lng=lng)}
        )
        store.upsert_event(event.model_copy(update={"record": record}))

    store_event_at("ucsd", "32.88", "-117.24")
    store_event_at("downtown", "32.71", "-117.16")
    store_event_at("fiji_e", "-18.0", "178.0")
    store_event_at("fiji_w", "-18.0", "-178.0")

    campus = BoundingBox(west=-117.26, south=32.86, east=-117.22, north=32.90)
    assert uris(store.query_events(EventQuery(bbox=campus), now)) == ["ucsd"]

    dateline = BoundingBox(west=175.0, south=-20.0, east=-175.0, north=-15.0)
    dateline_events = store.query_events(EventQuery(bbox=dateline), now)
    assert set(uris(dateline_events)) == {"fiji_e", "fiji_w"}


def test_a_database_from_the_old_flat_lexicon_is_cleared_not_crashed(
    tmp_path,
):
    database_path = str(tmp_path / "flat.db")
    old_database = sqlite3.connect(database_path)
    old_database.executescript(
        "CREATE TABLE events (uri TEXT PRIMARY KEY, record TEXT);"
        "INSERT INTO events VALUES ('at://x', '{\"group\": \"ACM\"}');"
        "CREATE TABLE cursors (name TEXT PRIMARY KEY, value INTEGER);"
        "INSERT INTO cursors VALUES ('jetstream', 42);"
    )
    old_database.commit()
    old_database.close()

    upgraded = SqliteStore(database_path)
    try:
        assert upgraded.get_event("at://x") is None
        assert upgraded.get_cursor("jetstream") == 42  # other tables kept
        version = upgraded.database.connection.execute("PRAGMA user_version")
        assert version.fetchone()[0] == SCHEMA_VERSION
    finally:
        upgraded.close()
    # Opening it again changes nothing.
    reopened = SqliteStore(database_path)
    reopened.close()


def _event_at_address(make_event, rkey: str, address: str):
    """
    Build an event whose location has a street address.

    :param make_event: the conftest event factory.
    :param rkey: the event's record key.
    :param address: the location's address.
    :returns: the event.
    """
    event = make_event(rkey)
    location = event.record.location.model_copy(update={"address": address})
    record = event.record.model_copy(update={"location": location})
    return event.model_copy(update={"record": record})


def test_search_covers_the_location_address(store, make_event, now):
    store.upsert_event(
        _event_at_address(make_event, "1", "9500 Gilman Dr, La Jolla")
    )
    store.upsert_event(make_event("2"))
    assert uris(store.query_events(EventQuery(text="gilman"), now)) == ["1"]
    assert uris(store.query_events(EventQuery(text="LA JOLLA"), now)) == ["1"]


def test_a_version_2_database_gets_address_search_without_losing_events(
    tmp_path, make_event, now
):
    database_path = str(tmp_path / "v2.db")
    first_open = SqliteStore(database_path)
    first_open.upsert_event(
        _event_at_address(make_event, "1", "9500 Gilman Dr")
    )
    # Make it look like a version 2 database: search text without address.
    first_open.database.connection.execute(
        "UPDATE events SET search = 'test event\n\nprice center\n'"
    )
    first_open.database.connection.execute("PRAGMA user_version = 2")
    first_open.database.connection.commit()
    first_open.close()

    upgraded = SqliteStore(database_path)
    try:
        assert upgraded.get_event(make_event("1").uri) is not None
        found = upgraded.query_events(EventQuery(text="gilman"), now)
        assert uris(found) == ["1"]
        version = upgraded.database.connection.execute("PRAGMA user_version")
        assert version.fetchone()[0] == SCHEMA_VERSION
    finally:
        upgraded.close()


def test_ended_events_with_subscribers_lists_only_who_needs_telling(
    store, make_event, now
):
    def subscribe_to(event, key):
        """
        Subscribe the test subscriber to an event.

        :param event: the event to follow.
        :param key: the subscription record's key.
        """
        store.save_subscription(
            subscription_record_uri(SUBSCRIBER_DID, key),
            SUBSCRIBER_DID,
            event.uri,
        )

    ended_first = make_event("a", start_in_hours=-5, end_in_hours=-4)
    ended_later = make_event("b", start_in_hours=-3, end_in_hours=-1)
    ended_unwatched = make_event("c", start_in_hours=-3, end_in_hours=-2)
    still_running = make_event("d", start_in_hours=-1, end_in_hours=1)
    for event in (ended_first, ended_later, ended_unwatched, still_running):
        store.upsert_event(event)
    subscribe_to(ended_later, "s1")
    subscribe_to(ended_first, "s2")
    subscribe_to(ended_first, "s3")  # two records, still listed once
    subscribe_to(still_running, "s4")

    found = store.ended_events_with_subscribers(now)
    assert [event.uri for event in found] == [ended_first.uri, ended_later.uri]

    store.delete_subscriptions_to(ended_first.uri)
    found = store.ended_events_with_subscribers(now)
    assert [event.uri for event in found] == [ended_later.uri]
