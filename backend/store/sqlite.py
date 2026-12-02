"""
SQLite implementation of EventStore (stdlib sqlite3, single shared
connection).
"""

from __future__ import annotations

import base64
import binascii
import json
import math
import os
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any

from models import (
    Count,
    EventQuery,
    EventRecord,
    EventUpdate,
    IndexedEvent,
    Listener,
    ListenerRecord,
    Notification,
    Page,
    SortOrder,
    group_label,
    normalize_tag,
)
from store.base import UpsertResult

IN_MEMORY_PATH = ":memory:"
CURSOR_SEPARATOR = "|"
CURSOR_PARTS = 3

# Version of the tables' layout (SQLite's PRAGMA user_version). Version 2:
# events follow the nested lexicon (ADR 0001): location.lat/lng required,
# group is a strongRef whose AT URI is stored in grp, and source_url is a
# column (index metadata for iCal events), not part of the record. Version 3:
# the search column also holds the location's address (_search_text).
SCHEMA_VERSION = 3
# The layout whose events cannot be read any more and must be dropped; newer
# layouts are upgraded in place (_refresh_search_text).
FIRST_READABLE_SCHEMA_VERSION = 2
# The first layout whose search column includes the address.
SEARCH_INCLUDES_ADDRESS_VERSION = 3
# Tables holding events stored in an older layout; they are emptied by the
# upgrade, and refilled from the network and seed.py (the index can always be
# rebuilt, because the events themselves live in their hosts' accounts).
TABLES_DROPPED_BY_UPGRADE = ("events", "event_tags", "updates")

SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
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
CREATE INDEX IF NOT EXISTS events_order ON events (starts_at, uri);
CREATE INDEX IF NOT EXISTS events_newest ON events (created_at DESC, uri DESC);
CREATE INDEX IF NOT EXISTS events_coords ON events (lat, lng);
CREATE INDEX IF NOT EXISTS events_ends ON events (ends_at);
CREATE INDEX IF NOT EXISTS events_grp ON events (grp);
CREATE INDEX IF NOT EXISTS events_author ON events (author_did);
CREATE TABLE IF NOT EXISTS event_tags (
    uri TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (uri, tag)
);
CREATE INDEX IF NOT EXISTS event_tags_tag ON event_tags (tag);
CREATE TABLE IF NOT EXISTS updates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_uri TEXT NOT NULL,
    text TEXT NOT NULL,
    source_uri TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS updates_event ON updates (event_uri);
CREATE TABLE IF NOT EXISTS listeners (
    uri TEXT PRIMARY KEY,
    author_did TEXT NOT NULL,
    record TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS listeners_did ON listeners (author_did);
-- Replaced by subscription_records: its rows were anonymous client ids from
-- before subscriptions became records in each user's account (#19), which no
-- client can use any more.
DROP TABLE IF EXISTS subscriptions;
-- One row per app.communitymap.subscription record (uri is the record's own
-- AT URI); subscriber_did is the account that saved it.
CREATE TABLE IF NOT EXISTS subscription_records (
    uri TEXT PRIMARY KEY,
    subscriber_did TEXT NOT NULL,
    event_uri TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS subscription_records_event
    ON subscription_records (event_uri);
CREATE INDEX IF NOT EXISTS subscription_records_subscriber
    ON subscription_records (subscriber_did);
CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    subscriber_id TEXT NOT NULL,
    event_uri TEXT NOT NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_sub
    ON notifications (subscriber_id, id);
CREATE TABLE IF NOT EXISTS cursors (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS propagation_metrics (
    event_uri TEXT NOT NULL,
    cid TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    indexed_at TEXT NOT NULL,
    PRIMARY KEY (event_uri, cid)
);
"""

# Tables that reference an event, and the column holding its URI; purged
# together so no orphan rows remain.
EVENT_TABLES = (
    ("events", "uri"),
    ("event_tags", "uri"),
    ("updates", "event_uri"),
    ("subscription_records", "event_uri"),
)

# ORDER BY clause and cursor column for each sort mode.
SORT_ORDER_BY = {
    "newest": ("created_at DESC, uri DESC", "created_at"),
    "soonest": ("starts_at ASC, uri ASC", "starts_at"),
}
# Keyset-pagination condition for each sort mode ("after" the cursor).
SORT_AFTER_CURSOR = {
    "newest": "(created_at < ? OR (created_at = ? AND uri < ?))",
    "soonest": "(starts_at > ? OR (starts_at = ? AND uri > ?))",
}

# A propagation sample is kept once per (event_uri, cid): replaying the same
# commit after a reconnect must not add a second sample for one version.
INSERT_PROPAGATION_SQL = (
    "INSERT OR IGNORE INTO propagation_metrics"
    " (event_uri, cid, duration_ms, indexed_at) VALUES (?, ?, ?, ?)"
)
# Stored in place of a missing CID (the primary key column cannot be NULL).
MISSING_CID = ""

INSERT_EVENT_SQL = (
    "INSERT OR REPLACE INTO events (uri, cid, author_did, author_handle,"
    " source, record, search, starts_at, ends_at, created_at, lat, lng,"
    " grp, source_url, indexed_at, updated_at)"
    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
)


def _coordinates(record: EventRecord) -> tuple[float | None, float | None]:
    """
    Return the event's position as numbers.

    :param record: the event's content.
    :returns: (latitude, longitude) as floats, or (None, None) when they
        are not finite numbers.
    """
    lat, lng = float(record.location.lat), float(record.location.lng)
    if not (math.isfinite(lat) and math.isfinite(lng)):
        return None, None
    return lat, lng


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
    return moment.astimezone(UTC).isoformat(timespec="microseconds")


def from_iso(text: str) -> datetime:
    """
    Parse a string written by to_iso.

    :param text: the stored time.
    :returns: the time, in UTC.
    """
    return datetime.fromisoformat(text)


def encode_cursor(sort: SortOrder, timestamp: str, uri: str) -> str:
    """
    Build the opaque paging cursor for the last row of a page.

    :param sort: the sort order the page was built with.
    :param timestamp: the last row's sort value (to_iso format).
    :param uri: the last row's AT URI, which breaks ties.
    :returns: a URL-safe base64 string.
    """
    decoded_cursor = CURSOR_SEPARATOR.join((sort, timestamp, uri))
    return base64.urlsafe_b64encode(decoded_cursor.encode()).decode()


def decode_cursor(
    cursor: str, expected_sort: SortOrder = "soonest"
) -> tuple[str, str]:
    """
    Read back a cursor made by encode_cursor.

    :param cursor: the cursor from the client (untrusted).
    :param expected_sort: the sort order of the current query; a cursor
        from another sort order is refused.
    :returns: (timestamp, uri) of the row to resume after.
    :raises ValueError: on a malformed cursor or a sort-mode mismatch.
    """
    try:
        decoded_cursor = base64.urlsafe_b64decode(cursor.encode()).decode()
    except (binascii.Error, UnicodeDecodeError) as error:
        raise ValueError("invalid cursor") from error
    parts = decoded_cursor.split(CURSOR_SEPARATOR, CURSOR_PARTS - 1)
    if len(parts) != CURSOR_PARTS or parts[0] != expected_sort or not parts[2]:
        raise ValueError("invalid cursor")
    return to_iso(from_iso(parts[1])), parts[2]


def _search_text(record: EventRecord) -> str:
    """
    Build the lower-cased text that ?q= searches.

    :param record: the event's content.
    :returns: its name, description, place name and address, one per line.
    """
    fields = [
        record.name,
        record.description,
        record.location.name or "",
        record.location.address or "",
    ]
    return "\n".join(fields).lower()


def _record_json(record: EventRecord) -> str:
    """
    Serialise a record exactly as its schema (lexicon) spells it.

    :param record: the event's content.
    :returns: the record as camelCase JSON, as stored in the host's account.
    """
    return json.dumps(record.record_json(), separators=(",", ":"))


def _event_row(
    event: IndexedEvent, record_json: str, indexed_at: str
) -> tuple[Any, ...]:
    """
    Column values for INSERT_EVENT_SQL, in column order.

    :param event: the event to store.
    :param record_json: event.record serialised by _record_json.
    :param indexed_at: when the event was first stored (to_iso format).
    :returns: the values to bind to the INSERT statement.
    """
    record = event.record
    lat, lng = _coordinates(record)
    return (
        event.uri,
        event.cid,
        event.author_did,
        event.author_handle,
        event.source,
        record_json,
        _search_text(record),
        to_iso(record.starts_at),
        to_iso(record.ends_at),
        to_iso(record.created_at),
        lat,
        lng,
        record.group.uri if record.group else None,
        event.source_url,
        indexed_at,
        to_iso(event.updated_at),
    )


def _bbox_clauses(query: EventQuery) -> tuple[list[str], list[Any]]:
    """
    WHERE clauses and parameters for the ?bbox= (map area) filter.

    :param query: the query, whose bbox may be None.
    :returns: (clauses, parameters); both empty when there is no bbox.
    """
    bbox = query.bbox
    if bbox is None:
        return [], []
    where = ["lat IS NOT NULL AND lng IS NOT NULL", "lat >= ? AND lat <= ?"]
    params: list[Any] = [bbox.south, bbox.north]
    if bbox.west <= bbox.east:
        where.append("lng >= ? AND lng <= ?")
    else:  # crosses the antimeridian
        where.append("(lng >= ? OR lng <= ?)")
    params += [bbox.west, bbox.east]
    return where, params


def _filter_clauses(
    query: EventQuery, now: datetime
) -> tuple[list[str], list[Any]]:
    """
    WHERE clauses and parameters for every filter in a query.

    :param query: the filters to apply.
    :param now: the current time, used when query.ends_after is not set.
    :returns: (clauses, parameters) to AND together.
    """
    where = ["ends_at >= ?"]
    params: list[Any] = [to_iso(query.ends_after or now)]
    tags = [tag for tag in (normalize_tag(tag) for tag in query.tags) if tag]
    if tags:
        marks = ",".join("?" * len(tags))
        where.append(
            "EXISTS (SELECT 1 FROM event_tags t"
            f" WHERE t.uri = e.uri AND t.tag IN ({marks}))"
        )
        params += tags
    if query.group:
        where.append("grp = ?")
        params.append(query.group)
    if query.text:
        where.append("instr(search, ?) > 0")
        params.append(query.text.lower())
    if query.starts_before:
        where.append("starts_at < ?")
        params.append(to_iso(query.starts_before))
    bbox_where, bbox_params = _bbox_clauses(query)
    return where + bbox_where, params + bbox_params


def _cursor_clauses(query: EventQuery) -> tuple[list[str], list[Any]]:
    """
    WHERE clause and parameters that resume after query.cursor.

    :param query: the query, whose cursor may be None.
    :returns: (clauses, parameters); both empty on the first page.
    :raises ValueError: when the cursor is malformed.
    """
    if not query.cursor:
        return [], []
    after_timestamp, after_uri = decode_cursor(query.cursor, query.sort)
    return (
        [SORT_AFTER_CURSOR[query.sort]],
        [after_timestamp, after_timestamp, after_uri],
    )


def _purge(connection: sqlite3.Connection, uris: list[str]) -> None:
    """
    Delete these events and every row that references them.

    :param connection: the connection of the open transaction.
    :param uris: the ids (AT URIs) of the events to delete.
    """
    params = [(uri,) for uri in uris]
    for table, column in EVENT_TABLES:
        connection.executemany(
            f"DELETE FROM {table} WHERE {column} = ?", params
        )


def _row_to_event(row: sqlite3.Row) -> IndexedEvent:
    """
    Build an IndexedEvent from an ``events`` table row.

    The row is copied into a dict first so columns are read by name through a
    mapping (``sqlite3.Row`` is also a sequence, which only takes int indices).

    :param row: a row selected from the ``events`` table.
    :returns: the indexed event, with its record validated against the model.
    """
    columns = dict(row)
    return IndexedEvent(
        uri=columns["uri"],
        cid=columns["cid"],
        author_did=columns["author_did"],
        author_handle=columns["author_handle"],
        source=columns["source"],
        source_url=columns["source_url"],
        record=EventRecord.model_validate(json.loads(columns["record"])),
        indexed_at=from_iso(columns["indexed_at"]),
        updated_at=from_iso(columns["updated_at"]),
    )


def _row_to_update(row: sqlite3.Row) -> EventUpdate:
    """
    Build an EventUpdate from an ``updates`` table row.

    :param row: one row of the updates table.
    :returns: the announcement.
    """
    return EventUpdate(
        event_uri=row["event_uri"],
        text=row["text"],
        source_uri=row["source_uri"],
        created_at=from_iso(row["created_at"]),
    )


def _row_to_listener(row: sqlite3.Row) -> Listener:
    """
    Build a Listener from a ``listeners`` table row.

    :param row: one row of the listeners table.
    :returns: the listener.
    """
    return Listener(
        uri=row["uri"],
        author_did=row["author_did"],
        record=ListenerRecord.model_validate_json(row["record"]),
    )


def _row_to_notification(row: sqlite3.Row) -> Notification:
    """
    Build a Notification from a ``notifications`` table row.

    :param row: one row of the notifications table.
    :returns: the notification.
    """
    return Notification(
        id=row["id"],
        subscriber_id=row["subscriber_id"],
        event_uri=row["event_uri"],
        kind=row["kind"],
        message=row["message"],
        created_at=from_iso(row["created_at"]),
    )


class SqliteStore:
    """
    EventStore backed by one SQLite file (or ":memory:").
    """

    def __init__(self, path: str) -> None:
        """
        Open (creating if needed) the database and its tables.

        :param path: the SQLite file, or ":memory:" for a throwaway database.
        """
        if path != IN_MEMORY_PATH:
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        self._connection = sqlite3.connect(path, check_same_thread=False)
        self._connection.row_factory = sqlite3.Row
        self._lock = threading.RLock()
        self._connection.execute("PRAGMA journal_mode=WAL")
        stored_version = self._stored_schema_version()
        self._upgrade_old_layout(stored_version)
        self._connection.executescript(SCHEMA)
        self._refresh_search_text(stored_version)
        self._connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    def _stored_schema_version(self) -> int | None:
        """
        Read the layout version of the events already in the database.

        :returns: the stored PRAGMA user_version, or None when the database
            has no events table yet (a new database needs no upgrade).
        """
        has_events = self._connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table'"
            " AND name = 'events'"
        ).fetchone()
        if not has_events:
            return None
        return self._connection.execute("PRAGMA user_version").fetchone()[0]

    def _upgrade_old_layout(self, stored_version: int | None) -> None:
        """
        Empty the event tables of a database made before
        FIRST_READABLE_SCHEMA_VERSION.

        Their events follow the old flat lexicon and can no longer be read;
        the network and seed.py refill the index.

        :param stored_version: the layout version found on disk, or None.
        """
        if (
            stored_version is None
            or stored_version >= FIRST_READABLE_SCHEMA_VERSION
        ):
            return
        for table in TABLES_DROPPED_BY_UPGRADE:
            self._connection.execute(f"DROP TABLE IF EXISTS {table}")

    def _refresh_search_text(self, stored_version: int | None) -> None:
        """
        Rebuild every event's search column from its stored record, for a
        database whose search text was built without the address.

        Upgrades in place: the events stay indexed, only the derived search
        column is recomputed (by _search_text, the one place it is defined).

        :param stored_version: the layout version found on disk, or None.
        """
        if (
            stored_version is None
            or stored_version < FIRST_READABLE_SCHEMA_VERSION
            or stored_version >= SEARCH_INCLUDES_ADDRESS_VERSION
        ):
            return
        rows = self._connection.execute(
            "SELECT uri, record FROM events"
        ).fetchall()
        with self._connection:
            for row in rows:
                record = EventRecord.model_validate(json.loads(row["record"]))
                self._connection.execute(
                    "UPDATE events SET search = ? WHERE uri = ?",
                    (_search_text(record), row["uri"]),
                )

    def close(self) -> None:
        """
        Close the database connection.
        """
        with self._lock:
            self._connection.close()

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        """
        Run the block in one transaction, holding the lock.

        :yields: the connection; changes are committed when the block ends and
            rolled back if it raises.
        """
        with self._lock, self._connection:
            yield self._connection

    def _fetch_all(
        self, sql: str, params: tuple[Any, ...] | list[Any] = ()
    ) -> list[sqlite3.Row]:
        """
        Run a query and return every row.

        :param sql: the SELECT statement, with ? placeholders.
        :param params: the values for the placeholders.
        :returns: the rows.
        """
        with self._lock:
            return self._connection.execute(sql, params).fetchall()

    def _fetch_one(
        self, sql: str, params: tuple[Any, ...] = ()
    ) -> sqlite3.Row | None:
        """
        Run a query and return its first row.

        :param sql: the SELECT statement, with ? placeholders.
        :param params: the values for the placeholders.
        :returns: the first row, or None when there are none.
        """
        with self._lock:
            return self._connection.execute(sql, params).fetchone()

    # events

    def upsert_event(self, event: IndexedEvent) -> UpsertResult:
        """
        Insert or replace an event, keeping its first indexed_at.

        :param event: the event to store.
        :returns: "unchanged" when the record and its version fingerprint
            (cid) match the stored copy,
            otherwise "created" or "updated".
        """
        record_json = _record_json(event.record)
        with self._transaction() as connection:
            row = connection.execute(
                "SELECT cid, record, indexed_at FROM events WHERE uri = ?",
                (event.uri,),
            ).fetchone()
            if (
                row is not None
                and row["cid"] == event.cid
                and row["record"] == record_json
            ):
                return "unchanged"
            indexed_at = (
                row["indexed_at"]
                if row is not None
                else to_iso(event.indexed_at)
            )
            connection.execute(
                INSERT_EVENT_SQL, _event_row(event, record_json, indexed_at)
            )
            connection.execute(
                "DELETE FROM event_tags WHERE uri = ?", (event.uri,)
            )
            connection.executemany(
                "INSERT OR IGNORE INTO event_tags (uri, tag) VALUES (?, ?)",
                [(event.uri, tag) for tag in event.record.tags],
            )
        return "created" if row is None else "updated"

    def get_event(self, uri: str) -> IndexedEvent | None:
        """
        Look up one event.

        :param uri: the event's id (its AT URI).
        :returns: the event, or None when it is not in the index.
        """
        row = self._fetch_one("SELECT * FROM events WHERE uri = ?", (uri,))
        return _row_to_event(row) if row is not None else None

    def delete_event(self, uri: str) -> bool:
        """
        Delete an event and everything attached to it (tags, announcements,
        subscriptions). Publish the "deleted" notification before calling,
        while the subscribers can still be looked up.

        :param uri: the event's id (its AT URI).
        :returns: True when the event existed.
        """
        with self._transaction() as connection:
            existed = connection.execute(
                "SELECT 1 FROM events WHERE uri = ?", (uri,)
            ).fetchone()
            _purge(connection, [uri])
        return existed is not None

    def query_events(self, query: EventQuery, now: datetime) -> Page:
        """
        Return one page of the events that match a query.

        Paging is keyset-based: the cursor holds the sort value and AT URI of
        the last row, so pages stay stable while events are added.

        Events that ended before query.ends_after (default: now) are hidden.

        :param query: the filters, sort order, page size and paging cursor.
        :param now: the current time, used when query.ends_after is not set.
        :returns: the page of events and the cursor for the next page.
        :raises ValueError: when query.cursor is malformed.
        """
        filter_where, filter_params = _filter_clauses(query, now)
        cursor_where, cursor_params = _cursor_clauses(query)
        order_by, cursor_column = SORT_ORDER_BY[query.sort]
        where = " AND ".join(filter_where + cursor_where)
        sql = (
            f"SELECT * FROM events e WHERE {where} ORDER BY {order_by} LIMIT ?"
        )
        # Fetch one extra row to learn whether another page exists.
        params = [*filter_params, *cursor_params, query.limit + 1]
        rows = self._fetch_all(sql, params)
        has_more = len(rows) > query.limit
        rows = rows[: query.limit]
        next_cursor = None
        if has_more:
            last_row = rows[-1]
            next_cursor = encode_cursor(
                query.sort, last_row[cursor_column], last_row["uri"]
            )
        events = [_row_to_event(row) for row in rows]
        return Page(events=events, cursor=next_cursor)

    def delete_expired(self, cutoff: datetime) -> list[str]:
        """
        Delete every event that ended before a cutoff.

        :param cutoff: events whose endsAt is earlier than this are deleted.
        :returns: the ids (AT URIs) of the deleted events.
        """
        with self._transaction() as connection:
            rows = connection.execute(
                "SELECT uri FROM events WHERE ends_at < ?", (to_iso(cutoff),)
            )
            uris = [row["uri"] for row in rows]
            _purge(connection, uris)
        return uris

    def ended_events_with_subscribers(
        self, cutoff: datetime
    ) -> list[IndexedEvent]:
        """
        Return the events that ended before a cutoff and still have
        subscribers: exactly those whose subscribers have not yet been told.

        :param cutoff: events whose endsAt is earlier than this have ended.
        :returns: the events, soonest-ended first.
        """
        rows = self._fetch_all(
            "SELECT * FROM events e WHERE e.ends_at < ? AND EXISTS ("
            " SELECT 1 FROM subscription_records s"
            " WHERE s.event_uri = e.uri)"
            " ORDER BY e.ends_at, e.uri",
            (to_iso(cutoff),),
        )
        return [_row_to_event(row) for row in rows]

    def list_tags(self, now: datetime) -> list[Count]:
        """
        Count the events that are still visible, per tag.

        :param now: the current time; events that have ended are not counted.
        :returns: one Count per tag, most used first.
        """
        return self._counts(
            "SELECT t.tag AS value, COUNT(*) AS n FROM event_tags t"
            " JOIN events e ON e.uri = t.uri WHERE e.ends_at >= ?"
            " GROUP BY t.tag ORDER BY n DESC, value",
            now,
        )

    def list_groups(self, now: datetime) -> list[Count]:
        """
        Count the events that are still visible, per group.

        :param now: the current time; events that have ended are not counted.
        :returns: one Count per group (value: the group record's AT URI,
            label: the name to show), most used first.
        """
        counts = self._counts(
            "SELECT grp AS value, COUNT(*) AS n FROM events"
            " WHERE ends_at >= ? AND grp IS NOT NULL AND grp != ''"
            " GROUP BY grp ORDER BY n DESC, value",
            now,
        )
        return [
            count.model_copy(update={"label": group_label(count.value)})
            for count in counts
        ]

    def _counts(self, sql: str, now: datetime) -> list[Count]:
        """
        Run a (value, n) counting query for the events visible at a time.

        :param sql: the query; its one ? placeholder is the current time.
        :param now: the current time.
        :returns: one Count per value.
        """
        rows = self._fetch_all(sql, (to_iso(now),))
        return [Count(value=row["value"], count=row["n"]) for row in rows]

    # updates

    def add_update(self, update: EventUpdate) -> None:
        """
        Store an announcement for an event.

        :param update: the announcement, e.g. from a host's Bluesky post.
        """
        with self._transaction() as connection:
            connection.execute(
                "INSERT INTO updates (event_uri, text, source_uri,"
                " created_at) VALUES (?, ?, ?, ?)",
                (
                    update.event_uri,
                    update.text,
                    update.source_uri,
                    to_iso(update.created_at),
                ),
            )

    def list_updates(self, event_uri: str) -> list[EventUpdate]:
        """
        Return an event's announcements, oldest first.

        :param event_uri: the event's id (its AT URI).
        :returns: the announcements.
        """
        rows = self._fetch_all(
            "SELECT * FROM updates WHERE event_uri = ?"
            " ORDER BY created_at, id",
            (event_uri,),
        )
        return [_row_to_update(row) for row in rows]

    # listeners

    def upsert_listener(self, listener: Listener) -> None:
        """
        Insert or replace a listener record.

        :param listener: the listener to store.
        """
        with self._transaction() as connection:
            connection.execute(
                "INSERT OR REPLACE INTO listeners (uri, author_did, record)"
                " VALUES (?, ?, ?)",
                (
                    listener.uri,
                    listener.author_did,
                    listener.record.model_dump_json(by_alias=True),
                ),
            )

    def delete_listener(self, uri: str) -> bool:
        """
        Delete a listener.

        :param uri: the listener record's AT URI.
        :returns: True when the listener existed.
        """
        with self._transaction() as connection:
            cursor = connection.execute(
                "DELETE FROM listeners WHERE uri = ?", (uri,)
            )
            return cursor.rowcount > 0

    def listeners_for_did(self, did: str) -> list[Listener]:
        """
        Return every listener created by one host.

        :param did: the host's permanent account id.
        :returns: their listeners, ordered by AT URI.
        """
        rows = self._fetch_all(
            "SELECT * FROM listeners WHERE author_did = ? ORDER BY uri",
            (did,),
        )
        return [_row_to_listener(row) for row in rows]

    def listener_dids(self) -> list[str]:
        """
        Return the account id (DID) of every host with a listener.

        The Jetstream client follows the Bluesky posts of exactly these
        accounts.

        :returns: the DIDs, sorted.
        """
        rows = self._fetch_all(
            "SELECT DISTINCT author_did FROM listeners ORDER BY author_did"
        )
        return [row["author_did"] for row in rows]

    # subscriptions

    def save_subscription(
        self, record_uri: str, subscriber_did: str, event_uri: str
    ) -> None:
        """
        Remember one subscription record (create, or replace on update).

        :param record_uri: the subscription record's own AT URI.
        :param subscriber_did: the account that saved it (the subscriber).
        :param event_uri: the event it follows (its AT URI).
        """
        with self._transaction() as connection:
            connection.execute(
                "INSERT OR REPLACE INTO subscription_records (uri,"
                " subscriber_did, event_uri) VALUES (?, ?, ?)",
                (record_uri, subscriber_did, event_uri),
            )

    def delete_subscription(self, record_uri: str) -> None:
        """
        Forget one subscription record (idempotent).

        :param record_uri: the subscription record's own AT URI.
        """
        with self._transaction() as connection:
            connection.execute(
                "DELETE FROM subscription_records WHERE uri = ?",
                (record_uri,),
            )

    def delete_subscriptions_to(self, event_uri: str) -> None:
        """
        Forget every subscription to an event (e.g. once it has ended).

        :param event_uri: the event's id (its AT URI).
        """
        with self._transaction() as connection:
            connection.execute(
                "DELETE FROM subscription_records WHERE event_uri = ?",
                (event_uri,),
            )

    def subscribers_of(self, event_uri: str) -> list[str]:
        """
        Return every account subscribed to an event, once each.

        :param event_uri: the event's id (its AT URI).
        :returns: the subscribers' DIDs, sorted.
        """
        rows = self._fetch_all(
            "SELECT DISTINCT subscriber_did FROM subscription_records"
            " WHERE event_uri = ? ORDER BY subscriber_did",
            (event_uri,),
        )
        return [row["subscriber_did"] for row in rows]

    def subscriptions_of(self, subscriber_did: str) -> list[str]:
        """
        Return every event an account is subscribed to, once each.

        :param subscriber_did: the subscriber's DID.
        :returns: the events' ids (AT URIs), sorted.
        """
        rows = self._fetch_all(
            "SELECT DISTINCT event_uri FROM subscription_records"
            " WHERE subscriber_did = ? ORDER BY event_uri",
            (subscriber_did,),
        )
        return [row["event_uri"] for row in rows]

    # notifications

    def add_notification(self, notification: Notification) -> Notification:
        """
        Save a notification.

        :param notification: the notification to save (its id is ignored).
        :returns: the saved notification, with its new id set.
        """
        with self._transaction() as connection:
            cursor = connection.execute(
                "INSERT INTO notifications (subscriber_id, event_uri, kind,"
                " message, created_at) VALUES (?, ?, ?, ?, ?)",
                (
                    notification.subscriber_id,
                    notification.event_uri,
                    notification.kind,
                    notification.message,
                    to_iso(notification.created_at),
                ),
            )
        return notification.model_copy(update={"id": cursor.lastrowid})

    def list_notifications(
        self, subscriber_id: str, since_id: int = 0
    ) -> list[Notification]:
        """
        Return a client's notifications newer than since_id, oldest first.

        :param subscriber_id: the subscriber's DID.
        :param since_id: the id of the last notification the client has seen.
        :returns: the notifications with an id greater than since_id.
        """
        rows = self._fetch_all(
            "SELECT * FROM notifications WHERE subscriber_id = ? AND id > ?"
            " ORDER BY id",
            (subscriber_id, since_id),
        )
        return [_row_to_notification(row) for row in rows]

    # ingest cursors

    def get_cursor(self, name: str) -> int | None:
        """
        Return a saved ingest cursor.

        :param name: the cursor's name, e.g. "jetstream".
        :returns: the saved position, or None when nothing was saved yet.
        """
        row = self._fetch_one(
            "SELECT value FROM cursors WHERE name = ?", (name,)
        )
        return row["value"] if row is not None else None

    def set_cursor(self, name: str, value: int) -> None:
        """
        Save an ingest cursor: how far through a live feed we have read.

        :param name: the cursor's name, e.g. "jetstream".
        :param value: the position, e.g. a Jetstream time_us.
        """
        with self._transaction() as connection:
            connection.execute(
                "INSERT OR REPLACE INTO cursors (name, value) VALUES (?, ?)",
                (name, value),
            )

    # propagation metrics

    def record_propagation(
        self,
        event_uri: str,
        event_cid: str | None,
        propagation_milliseconds: int,
        indexed_at: datetime,
    ) -> None:
        """
        Save one propagation sample, once per event version.

        Saving the same (event_uri, event_cid) again keeps the first sample,
        so a Jetstream replay of the same commit does not add a duplicate.

        :param event_uri: the event's AT URI.
        :param event_cid: the record version's fingerprint (CID), or None
            when the commit did not carry one.
        :param propagation_milliseconds: time from the record's createdAt to
            indexing; a negative value (publisher clock skew) is saved as 0.
        :param indexed_at: when the event was indexed.
        """
        with self._transaction() as connection:
            connection.execute(
                INSERT_PROPAGATION_SQL,
                (
                    event_uri,
                    event_cid or MISSING_CID,
                    max(propagation_milliseconds, 0),
                    to_iso(indexed_at),
                ),
            )
