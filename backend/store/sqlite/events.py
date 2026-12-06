"""
The EventIndex role on SQLite: events, their tags, and the per-tag and
per-group counts. (Its announcements live in announcements.py.)
"""

from __future__ import annotations

import sqlite3
from datetime import datetime

from models import Count, EventQuery, IndexedEvent, Page, group_label
from store.base import UpsertResult
from store.sqlite.cursor_codec import encode_cursor
from store.sqlite.database import SqliteRole
from store.sqlite.event_filters import (
    SORT_CURSOR_COLUMN,
    SORT_ORDER_BY,
    cursor_clauses,
    filter_clauses,
)
from store.sqlite.event_rows import (
    INSERT_EVENT_SQL,
    event_row,
    record_json,
    row_to_event,
)
from store.sqlite.timestamps import to_iso

# Tables that reference an event, and the column holding its URI; purged
# together so no orphan rows remain.
EVENT_TABLES = (
    ("events", "uri"),
    ("event_tags", "uri"),
    ("updates", "event_uri"),
    ("subscription_records", "event_uri"),
)


def purge_events(connection: sqlite3.Connection, uris: list[str]) -> None:
    """
    Delete these events and every row that references them.

    :param connection: the connection of the open transaction.
    :param uris: the ids (AT URIs) of the events to delete.
    """
    parameters = [(uri,) for uri in uris]
    for table_name, uri_column in EVENT_TABLES:
        connection.executemany(
            f"DELETE FROM {table_name} WHERE {uri_column} = ?", parameters
        )


def replace_event_tags(
    connection: sqlite3.Connection, event: IndexedEvent
) -> None:
    """
    Make the event_tags rows of an event match its record's tags.

    :param connection: the connection of the open transaction.
    :param event: the event whose tags are stored.
    """
    connection.execute("DELETE FROM event_tags WHERE uri = ?", (event.uri,))
    connection.executemany(
        "INSERT OR IGNORE INTO event_tags (uri, tag) VALUES (?, ?)",
        [(event.uri, tag) for tag in event.record.tags],
    )


class SqliteEventIndex(SqliteRole):
    """
    EventIndex (store/base.py) on a shared SqliteDatabase, except the
    announcements, which SqliteAnnouncementLog keeps.
    """

    def upsert_event(self, event: IndexedEvent) -> UpsertResult:
        """
        Insert or replace an event, keeping its first indexed_at.

        :param event: the event to store.
        :returns: "unchanged" when the record and its version fingerprint
            (cid) match the stored copy,
            otherwise "created" or "updated".
        """
        serialized_record = record_json(event.record)
        with self.database.transaction() as connection:
            stored_row = connection.execute(
                "SELECT cid, record, indexed_at FROM events WHERE uri = ?",
                (event.uri,),
            ).fetchone()
            if (
                stored_row is not None
                and stored_row["cid"] == event.cid
                and stored_row["record"] == serialized_record
            ):
                return "unchanged"
            indexed_at = (
                stored_row["indexed_at"]
                if stored_row is not None
                else to_iso(event.indexed_at)
            )
            connection.execute(
                INSERT_EVENT_SQL,
                event_row(event, serialized_record, indexed_at),
            )
            replace_event_tags(connection, event)
        return "created" if stored_row is None else "updated"

    def get_event(self, uri: str) -> IndexedEvent | None:
        """
        Look up one event.

        :param uri: the event's id (its AT URI).
        :returns: the event, or None when it is not in the index.
        """
        row = self.database.fetch_one(
            "SELECT * FROM events WHERE uri = ?", (uri,)
        )
        return row_to_event(row) if row is not None else None

    def delete_event(self, uri: str) -> bool:
        """
        Delete an event and everything attached to it (tags, announcements,
        subscriptions). Publish the "deleted" notification before calling,
        while the subscribers can still be looked up.

        :param uri: the event's id (its AT URI).
        :returns: True when the event existed.
        """
        with self.database.transaction() as connection:
            existed = connection.execute(
                "SELECT 1 FROM events WHERE uri = ?", (uri,)
            ).fetchone()
            purge_events(connection, [uri])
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
        :raises InvalidCursorError: when query.cursor is malformed.
        """
        filter_where, filter_parameters = filter_clauses(query, now)
        cursor_where, cursor_parameters = cursor_clauses(query)
        order_by = SORT_ORDER_BY[query.sort]
        where = " AND ".join(filter_where + cursor_where)
        sql = (
            f"SELECT * FROM events e WHERE {where} ORDER BY {order_by} LIMIT ?"
        )
        # Fetch one extra row to learn whether another page exists.
        parameters = [*filter_parameters, *cursor_parameters, query.limit + 1]
        rows = self.database.fetch_all(sql, parameters)
        page_rows = rows[: query.limit]
        next_cursor = (
            self._next_page_cursor(query, page_rows[-1])
            if len(rows) > query.limit
            else None
        )
        events = [row_to_event(row) for row in page_rows]
        return Page(events=events, cursor=next_cursor)

    @staticmethod
    def _next_page_cursor(query: EventQuery, last_row: sqlite3.Row) -> str:
        """
        Build the cursor that resumes after the last row of a page.

        :param query: the query the page answers (for its sort order).
        :param last_row: the page's last events row.
            Copied into a dict to read columns by name, as in
            event_rows.row_to_event.
        :returns: the opaque cursor.
        """
        cursor_column = SORT_CURSOR_COLUMN[query.sort]
        last_row_columns = dict(last_row)
        return encode_cursor(
            query.sort,
            last_row_columns[cursor_column],
            last_row_columns["uri"],
        )

    def delete_expired(self, cutoff: datetime) -> list[str]:
        """
        Delete every event that ended before a cutoff.

        :param cutoff: events whose endsAt is earlier than this are deleted.
        :returns: the ids (AT URIs) of the deleted events.
        """
        with self.database.transaction() as connection:
            rows = connection.execute(
                "SELECT uri FROM events WHERE ends_at < ?", (to_iso(cutoff),)
            )
            uris = [row["uri"] for row in rows]
            purge_events(connection, uris)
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
        rows = self.database.fetch_all(
            "SELECT * FROM events e WHERE e.ends_at < ? AND EXISTS ("
            " SELECT 1 FROM subscription_records s"
            " WHERE s.event_uri = e.uri)"
            " ORDER BY e.ends_at, e.uri",
            (to_iso(cutoff),),
        )
        return [row_to_event(row) for row in rows]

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
            label: the group's name, or its record key while the group
            record is not indexed), most used first.
        """
        rows = self.database.fetch_all(
            "SELECT events.group_uri AS value, COUNT(*) AS n,"
            " groups.name AS name FROM events"
            " LEFT JOIN groups ON groups.uri = events.group_uri"
            " WHERE events.ends_at >= ? AND events.group_uri IS NOT NULL"
            " AND events.group_uri != ''"
            " GROUP BY events.group_uri ORDER BY n DESC, value",
            (to_iso(now),),
        )
        return [
            Count(
                value=columns["value"],
                count=columns["n"],
                label=columns["name"] or group_label(columns["value"]),
            )
            for columns in map(dict, rows)
        ]

    def _counts(self, sql: str, now: datetime) -> list[Count]:
        """
        Run a (value, n) counting query for the events visible at a time.

        :param sql: the query; its one ? placeholder is the current time.
        :param now: the current time.
        :returns: one Count per value.
        """
        rows = self.database.fetch_all(sql, (to_iso(now),))
        return [Count(value=row["value"], count=row["n"]) for row in rows]
