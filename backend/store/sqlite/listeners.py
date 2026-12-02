"""
The ListenerIndex role on SQLite: hosts' listener records ("attach my
#hashtag posts to my event").
"""

from __future__ import annotations

import sqlite3

from models import Listener, ListenerRecord
from store.sqlite.database import SqliteRole


def row_to_listener(row: sqlite3.Row) -> Listener:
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


class SqliteListenerIndex(SqliteRole):
    """
    ListenerIndex (store/base.py) on a shared SqliteDatabase.
    """

    def upsert_listener(self, listener: Listener) -> None:
        """
        Insert or replace a listener record.

        :param listener: the listener to store.
        """
        with self.database.transaction() as connection:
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
        with self.database.transaction() as connection:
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
        rows = self.database.fetch_all(
            "SELECT * FROM listeners WHERE author_did = ? ORDER BY uri",
            (did,),
        )
        return [row_to_listener(row) for row in rows]

    def listener_dids(self) -> list[str]:
        """
        Return the account id (DID) of every host with a listener.

        The Jetstream client follows the Bluesky posts of exactly these
        accounts.

        :returns: the DIDs, sorted.
        """
        rows = self.database.fetch_all(
            "SELECT DISTINCT author_did FROM listeners ORDER BY author_did"
        )
        return [row["author_did"] for row in rows]
