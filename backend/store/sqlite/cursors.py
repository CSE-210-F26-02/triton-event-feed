"""
The CursorStore role on SQLite: how far through a live feed we have read
(e.g. the Jetstream time_us of the last message), so a restart resumes there.

Not to be confused with cursor_codec.py, the paging cursor of query_events.
"""

from __future__ import annotations

from store.sqlite.database import SqliteRole


class SqliteCursorStore(SqliteRole):
    """
    CursorStore (store/base.py) on a shared SqliteDatabase.
    """

    def get_cursor(self, name: str) -> int | None:
        """
        Return a saved ingest cursor.

        :param name: the cursor's name, e.g. "jetstream".
        :returns: the saved position, or None when nothing was saved yet.
        """
        row = self.database.fetch_one(
            "SELECT value FROM cursors WHERE name = ?", (name,)
        )
        return row["value"] if row is not None else None

    def set_cursor(self, name: str, value: int) -> None:
        """
        Save an ingest cursor: how far through a live feed we have read.

        :param name: the cursor's name, e.g. "jetstream".
        :param value: the position, e.g. a Jetstream time_us.
        """
        with self.database.transaction() as connection:
            connection.execute(
                "INSERT OR REPLACE INTO cursors (name, value) VALUES (?, ?)",
                (name, value),
            )
