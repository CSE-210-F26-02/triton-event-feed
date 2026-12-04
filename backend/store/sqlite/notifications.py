"""
The NotificationLog role on SQLite: saved notifications, so a subscriber can
catch up after being offline.
"""

from __future__ import annotations

import sqlite3

from models import Notification
from store.sqlite.database import SqliteRole
from store.sqlite.timestamps import from_iso, to_iso

INSERT_NOTIFICATION_SQL = (
    "INSERT INTO notifications (subscriber_did, event_uri, kind,"
    " message, created_at) VALUES (?, ?, ?, ?, ?)"
)


def row_to_notification(row: sqlite3.Row) -> Notification:
    """
    Build a Notification from a ``notifications`` table row.

    :param row: one row of the notifications table.
        Copied into a dict to read columns by name, as in
        event_rows.row_to_event.
    :returns: the notification.
    """
    columns = dict(row)
    return Notification(
        id=columns["id"],
        subscriber_did=columns["subscriber_did"],
        event_uri=columns["event_uri"],
        kind=columns["kind"],
        message=columns["message"],
        created_at=from_iso(columns["created_at"]),
    )


def insert_notification(
    connection: sqlite3.Connection, notification: Notification
) -> Notification:
    """
    Insert one notification inside an open transaction.

    :param connection: the connection of the open transaction.
    :param notification: the notification to save (its id is ignored).
    :returns: the saved notification, with its new id set.
    :raises TypeError: when given something other than a Notification.
    """
    if not isinstance(notification, Notification):
        raise TypeError(
            f"expected a Notification, got {type(notification).__name__}"
        )
    cursor = connection.execute(
        INSERT_NOTIFICATION_SQL,
        (
            notification.subscriber_did,
            notification.event_uri,
            notification.kind,
            notification.message,
            to_iso(notification.created_at),
        ),
    )
    return notification.model_copy(update={"id": cursor.lastrowid})


class SqliteNotificationLog(SqliteRole):
    """
    NotificationLog (store/base.py) on a shared SqliteDatabase.
    """

    def add_notification(self, notification: Notification) -> Notification:
        """
        Save a notification.

        :param notification: the notification to save (its id is ignored).
        :returns: the saved notification, with its new id set.
        """
        with self.database.transaction() as connection:
            return insert_notification(connection, notification)

    def add_notifications(
        self, notifications: list[Notification]
    ) -> list[Notification]:
        """
        Save several notifications in one transaction: all of them, or (when
        one cannot be saved) none of them.

        :param notifications: the notifications to save, in order (their ids
            are ignored).
        :returns: the saved notifications, in the same order, each with its
            new id set; an empty list for an empty input.
        :raises TypeError: when an item is not a Notification (nothing is
            saved).
        """
        if not notifications:
            return []
        with self.database.transaction() as connection:
            return [
                insert_notification(connection, notification)
                for notification in notifications
            ]

    def list_notifications(
        self, subscriber_did: str, since_id: int = 0
    ) -> list[Notification]:
        """
        Return a client's notifications newer than since_id, oldest first.

        :param subscriber_did: the subscriber's DID.
        :param since_id: the id of the last notification the client has seen.
        :returns: the notifications with an id greater than since_id.
        """
        rows = self.database.fetch_all(
            "SELECT * FROM notifications WHERE subscriber_did = ? AND id > ?"
            " ORDER BY id",
            (subscriber_did, since_id),
        )
        return [row_to_notification(row) for row in rows]
