"""
SqliteStore: the whole EventStore on one SQLite file, made of the role
classes of this package.

Each role class implements one Protocol of store/base.py on a shared
SqliteDatabase and can be used alone (e.g. SqliteCursorStore(database) in a
test). SqliteStore opens and upgrades the database once, then inherits every
role, so one object still satisfies EventStore for main.py and seed.py.
"""

from __future__ import annotations

from store.sqlite.announcements import SqliteAnnouncementLog
from store.sqlite.campus_buildings import SqliteCampusBuildingDirectory
from store.sqlite.cursors import SqliteCursorStore
from store.sqlite.database import SqliteDatabase, SqliteRole
from store.sqlite.events import SqliteEventIndex
from store.sqlite.groups import SqliteGroupIndex
from store.sqlite.listeners import SqliteListenerIndex
from store.sqlite.metrics import SqlitePropagationMetrics
from store.sqlite.migrations import run_migrations
from store.sqlite.notifications import SqliteNotificationLog
from store.sqlite.schema import create_current_layout
from store.sqlite.subscriptions import SqliteSubscriptionIndex


def open_upgraded_database(path: str) -> SqliteDatabase:
    """
    Open a database and bring it to the current layout.

    Runs the numbered upgrade steps for an older database, then creates any
    missing table, so every role can rely on the current layout.

    :param path: the SQLite file, or ":memory:" for a throwaway database.
    :returns: the open database.
    :raises UnsupportedSchemaVersionError: when the file was written by a
        newer layout (the connection is closed again).
    """
    database = SqliteDatabase(path)
    try:
        run_migrations(database.connection)
        create_current_layout(database.connection)
    except BaseException:
        database.close()
        raise
    return database


class SqliteStore(
    SqliteEventIndex,
    SqliteGroupIndex,
    SqliteAnnouncementLog,
    SqliteListenerIndex,
    SqliteSubscriptionIndex,
    SqliteNotificationLog,
    SqliteCursorStore,
    SqlitePropagationMetrics,
    SqliteCampusBuildingDirectory,
):
    """
    EventStore backed by one SQLite file (or ":memory:"): every role class
    of this package, sharing one database. It is also the
    CampusBuildingDirectory the place search reads.
    """

    def __init__(self, path: str) -> None:
        """
        Open (creating if needed) the database and upgrade its tables.

        :param path: the SQLite file, or ":memory:" for a throwaway database.
        """
        SqliteRole.__init__(self, open_upgraded_database(path))

    def close(self) -> None:
        """
        Close the database connection.
        """
        self.database.close()
