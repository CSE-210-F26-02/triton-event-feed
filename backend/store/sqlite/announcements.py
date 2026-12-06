"""
The announcement half of the EventIndex role on SQLite: posts that hosts
attach to their events (e.g. a Bluesky post with the event's hashtag).
"""

from __future__ import annotations

from models import EventUpdate
from store.sqlite.database import SqliteRole
from store.sqlite.event_rows import row_to_update
from store.sqlite.timestamps import to_iso


class SqliteAnnouncementLog(SqliteRole):
    """
    The add_update / list_updates part of EventIndex (store/base.py) on a
    shared SqliteDatabase.
    """

    def add_update(self, update: EventUpdate) -> None:
        """
        Store an announcement for an event.

        :param update: the announcement, e.g. from a host's Bluesky post.
        """
        with self.database.transaction() as connection:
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
        rows = self.database.fetch_all(
            "SELECT * FROM updates WHERE event_uri = ?"
            " ORDER BY created_at, id",
            (event_uri,),
        )
        return [row_to_update(row) for row in rows]
