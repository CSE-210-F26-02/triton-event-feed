"""
The GroupIndex role on SQLite: group records, the named collections of
events (such as a campus club) that an event's group field points at.
"""

from __future__ import annotations

import sqlite3

from models import GroupRecord, IndexedGroup
from store.base import UpsertResult
from store.sqlite.database import SqliteRole
from store.sqlite.timestamps import from_iso, to_iso

INSERT_GROUP_SQL = (
    "INSERT OR REPLACE INTO groups (uri, cid, author_did, author_handle,"
    " name, record, indexed_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
)
GROUP_ORDER_SQL = " ORDER BY name, uri"


def row_to_group(row: sqlite3.Row) -> IndexedGroup:
    """
    Build an IndexedGroup from a ``groups`` table row.

    :param row: one row of the groups table.
        Copied into a dict to read columns by name, as in
        event_rows.row_to_event.
    :returns: the group.
    """
    columns = dict(row)
    return IndexedGroup(
        uri=columns["uri"],
        cid=columns["cid"],
        author_did=columns["author_did"],
        author_handle=columns["author_handle"],
        record=GroupRecord.model_validate_json(columns["record"]),
        indexed_at=from_iso(columns["indexed_at"]),
        updated_at=from_iso(columns["updated_at"]),
    )


def group_row(
    group: IndexedGroup, serialized_record: str, indexed_at: str
) -> tuple[str | None, ...]:
    """
    The column values of INSERT_GROUP_SQL for one group.

    :param group: the group to store.
    :param serialized_record: its record as JSON.
    :param indexed_at: when it was first stored (ISO text).
    :returns: the values, in INSERT_GROUP_SQL's column order.
    """
    return (
        group.uri,
        group.cid,
        group.author_did,
        group.author_handle,
        group.record.name,
        serialized_record,
        indexed_at,
        to_iso(group.updated_at),
    )


class SqliteGroupIndex(SqliteRole):
    """
    GroupIndex (store/base.py) on a shared SqliteDatabase.
    """

    def upsert_group(self, group: IndexedGroup) -> UpsertResult:
        """
        Insert or replace a group; report whether anything changed. The
        stored indexed_at is kept when the group already exists.

        :param group: the group to store.
        :returns: "created", "updated" or "unchanged".
        """
        serialized_record = group.record.model_dump_json(by_alias=True)
        with self.database.transaction() as connection:
            stored_row = connection.execute(
                "SELECT cid, record, indexed_at FROM groups WHERE uri = ?",
                (group.uri,),
            ).fetchone()
            stored = dict(stored_row) if stored_row is not None else None
            if (
                stored is not None
                and stored["cid"] == group.cid
                and stored["record"] == serialized_record
            ):
                return "unchanged"
            indexed_at = (
                stored["indexed_at"]
                if stored is not None
                else to_iso(group.indexed_at)
            )
            connection.execute(
                INSERT_GROUP_SQL,
                group_row(group, serialized_record, indexed_at),
            )
        return "created" if stored is None else "updated"

    def get_group(self, uri: str) -> IndexedGroup | None:
        """
        Look up one group.

        :param uri: the group record's AT URI.
        :returns: the group, or None when it is not in the index.
        """
        row = self.database.fetch_one(
            "SELECT * FROM groups WHERE uri = ?", (uri,)
        )
        return row_to_group(row) if row is not None else None

    def delete_group(self, uri: str) -> bool:
        """
        Delete a group (its events keep pointing at it).

        :param uri: the group record's AT URI.
        :returns: True when the group existed.
        """
        with self.database.transaction() as connection:
            cursor = connection.execute(
                "DELETE FROM groups WHERE uri = ?", (uri,)
            )
            return cursor.rowcount > 0

    def list_group_records(
        self, author_did: str | None = None, limit: int | None = None
    ) -> list[IndexedGroup]:
        """
        Return the indexed groups, optionally only one account's.

        :param author_did: only groups created by this account, or None for
            every group.
        :param limit: return at most this many (None: no limit).
        :returns: the groups, ordered by name, then AT URI.
        """
        sql = "SELECT * FROM groups"
        parameters: list[object] = []
        if author_did is not None:
            sql += " WHERE author_did = ?"
            parameters.append(author_did)
        sql += GROUP_ORDER_SQL
        if limit is not None:
            sql += " LIMIT ?"
            parameters.append(limit)
        rows = self.database.fetch_all(sql, tuple(parameters))
        return [row_to_group(row) for row in rows]

    def group_names(self, group_uris: list[str]) -> dict[str, str]:
        """
        Look up the names of several groups at once.

        :param group_uris: the groups' AT URIs (duplicates are fine).
        :returns: name by AT URI, for the groups that are in the index.
        """
        unique_uris = sorted(set(group_uris))
        if not unique_uris:
            return {}
        placeholders = ", ".join("?" * len(unique_uris))
        rows = self.database.fetch_all(
            f"SELECT uri, name FROM groups WHERE uri IN ({placeholders})",
            tuple(unique_uris),
        )
        return {columns["uri"]: columns["name"] for columns in map(dict, rows)}
