"""
Tests for the SQLite index's numbered upgrade steps (store/sqlite/
migrations.py): databases written by older layouts open in place, keep every
row, and end with exactly the layout a new database gets.
"""

import sqlite3
from datetime import timedelta

import pytest

from models import EventQuery, Notification
from store.sqlite import SCHEMA_VERSION, SqliteStore
from store.sqlite import migrations as migrations_module
from store.sqlite.event_rows import event_row, record_json
from store.sqlite.migrations import (
    UnsupportedSchemaVersionError,
    run_migrations,
    stored_schema_version,
)
from store.sqlite.store import open_upgraded_database
from store.sqlite.timestamps import to_iso
from tests.conftest import SUBSCRIBER_DID, group_ref, subscription_record_uri

# The layout of version 3 exactly as the store created it before version 4
# (without the old "DROP TABLE IF EXISTS subscriptions" line).
VERSION_3_LAYOUT_SQL = """
CREATE TABLE events (
    uri TEXT PRIMARY KEY,
    cid TEXT,
    author_did TEXT NOT NULL,
    author_handle TEXT,
    source TEXT NOT NULL,
    record TEXT NOT NULL,
    search TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    lat REAL,
    lng REAL,
    grp TEXT,
    source_url TEXT,
    indexed_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX events_order ON events (starts_at, uri);
CREATE INDEX events_newest ON events (created_at DESC, uri DESC);
CREATE INDEX events_coords ON events (lat, lng);
CREATE INDEX events_ends ON events (ends_at);
CREATE INDEX events_grp ON events (grp);
CREATE INDEX events_author ON events (author_did);
CREATE TABLE event_tags (
    uri TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (uri, tag)
);
CREATE INDEX event_tags_tag ON event_tags (tag);
CREATE TABLE updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_uri TEXT NOT NULL,
    text TEXT NOT NULL,
    source_uri TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX updates_event ON updates (event_uri);
CREATE TABLE listeners (
    uri TEXT PRIMARY KEY,
    author_did TEXT NOT NULL,
    record TEXT NOT NULL
);
CREATE INDEX listeners_did ON listeners (author_did);
CREATE TABLE subscription_records (
    uri TEXT PRIMARY KEY,
    subscriber_did TEXT NOT NULL,
    event_uri TEXT NOT NULL
);
CREATE INDEX subscription_records_event
    ON subscription_records (event_uri);
CREATE INDEX subscription_records_subscriber
    ON subscription_records (subscriber_did);
CREATE TABLE notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subscriber_id TEXT NOT NULL,
    event_uri TEXT NOT NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX notifications_sub ON notifications (subscriber_id, id);
CREATE TABLE cursors (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);
CREATE TABLE propagation_metrics (
    event_uri TEXT NOT NULL,
    cid TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    indexed_at TEXT NOT NULL,
    PRIMARY KEY (event_uri, cid)
);
PRAGMA user_version = 3;
"""
LISTENER_RECORD_JSON = (
    '{"subject":"at://did:plc:test/app.communitymap.event/e1",'
    '"hashtag":"party","createdAt":"2026-12-01T18:00:00Z"}'
)
EVENT_KEYS = ("first", "second")


def table_row_counts(connection: sqlite3.Connection) -> dict[str, int]:
    """
    Count the rows of every table (except SQLite's own bookkeeping).

    :param connection: the database.
    :returns: {table name: row count}.
    """
    table_names = [
        row[0]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table'"
            " AND name NOT LIKE 'sqlite_%' ORDER BY name"
        )
    ]
    return {
        table_name: connection.execute(
            f"SELECT COUNT(*) FROM {table_name}"
        ).fetchone()[0]
        for table_name in table_names
    }


def database_layout(connection: sqlite3.Connection) -> dict:
    """
    Describe a database's tables, columns and indexes, independently of the
    exact SQL text that created them.

    :param connection: the database.
    :returns: {"tables": {name: columns}, "indexes": {name: (table,
        columns)}}, where columns come from PRAGMA table_info / index_xinfo.
    """
    tables, indexes = {}, {}
    for object_type, object_name, table_name in connection.execute(
        "SELECT type, name, tbl_name FROM sqlite_master"
        " WHERE name NOT LIKE 'sqlite_%'"
    ):
        if object_type == "table":
            tables[object_name] = [
                tuple(row)
                for row in connection.execute(
                    f"PRAGMA table_info({object_name})"
                )
            ]
        elif object_type == "index":
            indexed_columns = [
                tuple(row)
                for row in connection.execute(
                    f"PRAGMA index_xinfo({object_name})"
                )
            ]
            indexes[object_name] = (table_name, indexed_columns)
    return {"tables": tables, "indexes": indexes}


def fresh_layout(tmp_path) -> dict:
    """
    The layout a brand-new database gets.

    :param tmp_path: pytest's temporary folder.
    :returns: the layout, as database_layout describes it.
    """
    fresh_store = SqliteStore(str(tmp_path / "fresh.db"))
    try:
        return database_layout(fresh_store.database.connection)
    finally:
        fresh_store.close()


def fill_version_3_database(connection, make_event, now) -> None:
    """
    Put rows in every table of a version 3 database, the way the version 3
    store wrote them.

    :param connection: a database with VERSION_3_LAYOUT_SQL applied.
    :param make_event: the conftest event factory.
    :param now: the test's current time.
    """
    for event_key in EVENT_KEYS:
        event = make_event(event_key, group="ACM", tags=["food"])
        row = event_row(event, record_json(event.record), to_iso(now))
        connection.execute(f"INSERT INTO events VALUES ({_marks(row)})", row)
        connection.execute(
            "INSERT INTO event_tags VALUES (?, 'food')", (event.uri,)
        )
        connection.execute(
            "INSERT INTO subscription_records VALUES (?, ?, ?)",
            (
                subscription_record_uri(SUBSCRIBER_DID, event_key),
                SUBSCRIBER_DID,
                event.uri,
            ),
        )
        connection.execute(
            "INSERT INTO notifications (subscriber_id, event_uri, kind,"
            " message, created_at) VALUES (?, ?, 'updated', 'changed', ?)",
            (SUBSCRIBER_DID, event.uri, to_iso(now)),
        )
        connection.execute(
            "INSERT INTO updates (event_uri, text, created_at)"
            " VALUES (?, 'see you there', ?)",
            (event.uri, to_iso(now)),
        )
        connection.execute(
            "INSERT INTO propagation_metrics VALUES (?, 'bafy1', 40, ?)",
            (event.uri, to_iso(now)),
        )
    connection.execute(
        "INSERT INTO listeners VALUES ('at://did:plc:test/l/1',"
        " 'did:plc:test', ?)",
        (LISTENER_RECORD_JSON,),
    )
    connection.execute("INSERT INTO cursors VALUES ('jetstream', 42)")


def _marks(values) -> str:
    """
    The ? placeholders for a row of values.

    :param values: the values to bind.
    :returns: "?, ?, ..." with one mark per value.
    """
    return ", ".join("?" * len(values))


@pytest.fixture
def version_3_database_path(tmp_path, make_event, now) -> str:
    """
    A database file in the version 3 layout, with rows in every table.

    :param tmp_path: pytest's temporary folder.
    :param make_event: the conftest event factory.
    :param now: the test's current time.
    :returns: the file's path.
    """
    database_path = str(tmp_path / "version3.db")
    connection = sqlite3.connect(database_path)
    connection.executescript(VERSION_3_LAYOUT_SQL)
    fill_version_3_database(connection, make_event, now)
    connection.commit()
    connection.close()
    return database_path


def test_a_version_3_database_keeps_every_row_through_the_upgrade(
    version_3_database_path,
):
    connection = sqlite3.connect(version_3_database_path)
    counts_before = table_row_counts(connection)
    connection.close()
    assert all(count > 0 for count in counts_before.values())

    upgraded = SqliteStore(version_3_database_path)
    try:
        upgraded_connection = upgraded.database.connection
        counts_after = table_row_counts(upgraded_connection)
        assert {
            table_name: counts_after[table_name]
            for table_name in counts_before
        } == counts_before
        # Tables newer than version 3 are added by the current layout, empty.
        assert counts_after["groups"] == 0
        assert stored_schema_version(upgraded_connection) == SCHEMA_VERSION
    finally:
        upgraded.close()


def test_renamed_columns_keep_their_values(version_3_database_path, now):
    upgraded = SqliteStore(version_3_database_path)
    try:
        acm = group_ref("ACM").uri
        found = upgraded.query_events(EventQuery(group=acm), now)
        assert len(found.events) == len(EVENT_KEYS)
        assert upgraded.list_groups(now)[0].value == acm
        notifications = upgraded.list_notifications(SUBSCRIBER_DID)
        assert [item.message for item in notifications] == ["changed"] * 2
        assert all(
            item.subscriber_did == SUBSCRIBER_DID for item in notifications
        )
    finally:
        upgraded.close()


def test_every_role_reads_the_upgraded_rows(
    version_3_database_path, make_event
):
    upgraded = SqliteStore(version_3_database_path)
    try:
        first_uri = make_event("first").uri
        assert upgraded.get_event(first_uri) is not None
        assert upgraded.subscribers_of(first_uri) == [SUBSCRIBER_DID]
        assert [item.text for item in upgraded.list_updates(first_uri)] == [
            "see you there"
        ]
        assert upgraded.listener_dids() == ["did:plc:test"]
        assert upgraded.get_cursor("jetstream") == 42
    finally:
        upgraded.close()


def test_upgraded_and_new_databases_have_the_same_layout(
    tmp_path, version_3_database_path
):
    upgraded = SqliteStore(version_3_database_path)
    try:
        upgraded_layout = database_layout(upgraded.database.connection)
    finally:
        upgraded.close()
    assert upgraded_layout == fresh_layout(tmp_path)
    assert "events_grp" not in upgraded_layout["indexes"]
    assert "notifications_sub" not in upgraded_layout["indexes"]


def test_a_flat_lexicon_database_ends_with_the_new_layout(tmp_path):
    database_path = str(tmp_path / "flat.db")
    old_database = sqlite3.connect(database_path)
    old_database.executescript(
        "CREATE TABLE events (uri TEXT PRIMARY KEY, record TEXT);"
        "CREATE TABLE notifications (id INTEGER PRIMARY KEY AUTOINCREMENT,"
        " subscriber_id TEXT NOT NULL, event_uri TEXT NOT NULL,"
        " kind TEXT NOT NULL, message TEXT NOT NULL,"
        " created_at TEXT NOT NULL);"
        "CREATE INDEX notifications_sub ON notifications (subscriber_id, id);"
        "INSERT INTO notifications (subscriber_id, event_uri, kind, message,"
        " created_at) VALUES ('did:plc:a', 'at://e', 'updated', 'm',"
        " '2026-12-01T18:00:00.000000+00:00');"
    )
    old_database.close()
    upgraded = SqliteStore(database_path)
    try:
        upgraded_layout = database_layout(upgraded.database.connection)
        kept = upgraded.list_notifications("did:plc:a")
    finally:
        upgraded.close()
    assert upgraded_layout == fresh_layout(tmp_path)
    assert [notification.message for notification in kept] == ["m"]


def test_each_step_runs_once_in_order(tmp_path):
    connection = sqlite3.connect(str(tmp_path / "new.db"))
    connection.row_factory = sqlite3.Row
    try:
        assert run_migrations(connection) == sorted(
            migrations_module.MIGRATIONS
        )
        assert run_migrations(connection) == []
        assert stored_schema_version(connection) == SCHEMA_VERSION
    finally:
        connection.close()


def test_a_failing_step_is_rolled_back_with_its_version(tmp_path, monkeypatch):
    def failing_step(connection):
        """
        Make a change, then fail, as a broken upgrade step would.

        :param connection: the database, inside the step's transaction.
        :raises RuntimeError: always.
        """
        connection.execute("CREATE TABLE half_done (value TEXT)")
        raise RuntimeError("step failed")

    failing_version = SCHEMA_VERSION + 1
    monkeypatch.setitem(
        migrations_module.MIGRATIONS, failing_version, failing_step
    )
    monkeypatch.setattr(migrations_module, "SCHEMA_VERSION", failing_version)
    connection = sqlite3.connect(str(tmp_path / "db.sqlite"))
    connection.row_factory = sqlite3.Row
    try:
        with pytest.raises(RuntimeError, match="step failed"):
            run_migrations(connection)
        assert stored_schema_version(connection) == SCHEMA_VERSION
        assert not migrations_module.table_exists(connection, "half_done")
    finally:
        connection.close()


def test_a_database_from_a_newer_layout_is_refused(tmp_path):
    database_path = str(tmp_path / "future.db")
    future_database = sqlite3.connect(database_path)
    future_database.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
    future_database.close()
    with pytest.raises(UnsupportedSchemaVersionError):
        open_upgraded_database(database_path)
    with pytest.raises(UnsupportedSchemaVersionError):
        SqliteStore(database_path)


def test_the_address_step_skips_a_database_without_events(tmp_path):
    connection = sqlite3.connect(str(tmp_path / "empty.db"))
    connection.row_factory = sqlite3.Row
    try:
        migrations_module.add_address_to_search_text(connection)
        assert not migrations_module.table_exists(connection, "events")
    finally:
        connection.close()


def test_upgraded_events_stay_visible_until_they_end(
    version_3_database_path, now
):
    upgraded = SqliteStore(version_3_database_path)
    try:
        later = now + timedelta(days=1)
        assert upgraded.query_events(EventQuery(), later).events == []
        assert len(upgraded.query_events(EventQuery(), now).events) == 2
    finally:
        upgraded.close()


def test_notifications_from_before_the_upgrade_keep_their_ids(
    version_3_database_path, now
):
    upgraded = SqliteStore(version_3_database_path)
    try:
        before = upgraded.list_notifications(SUBSCRIBER_DID)
        added = upgraded.add_notification(
            Notification(
                subscriber_did=SUBSCRIBER_DID,
                event_uri="at://e",
                kind="updated",
                message="new",
                created_at=now,
            )
        )
    finally:
        upgraded.close()
    assert [notification.id for notification in before] == [1, 2]
    assert added.id == 3


def test_events_lose_groups_their_author_does_not_own(
    version_3_database_path, make_event, now
):
    # Before groups were indexed, an event could name anyone's group.
    owned = make_event("owned", group="ACM")
    foreign_source = make_event("foreign", group="ACM")
    foreign_group = group_ref("ACM", "did:plc:someoneelse")
    foreign = foreign_source.model_copy(
        update={
            "record": foreign_source.record.model_copy(
                update={"group": foreign_group}
            )
        }
    )
    connection = sqlite3.connect(version_3_database_path)
    for event in (owned, foreign):
        row = event_row(event, record_json(event.record), to_iso(now))
        connection.execute(f"INSERT INTO events VALUES ({_marks(row)})", row)
    connection.commit()
    connection.close()

    upgraded = SqliteStore(version_3_database_path)
    try:
        kept = upgraded.get_event(owned.uri)
        dropped = upgraded.get_event(foreign.uri)
        foreign_members = upgraded.query_events(
            EventQuery(group=foreign_group.uri), now
        )
    finally:
        upgraded.close()
    assert kept is not None
    assert kept.record.group == owned.record.group
    assert dropped is not None  # still indexed, just without the group
    assert dropped.record.group is None
    assert foreign_members.events == []
