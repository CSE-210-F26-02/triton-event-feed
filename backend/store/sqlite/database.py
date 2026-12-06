"""
The one SQLite connection every part of the store shares, with the lock and
transaction helpers that make it safe to use from several threads.

Each role class (SqliteEventIndex, SqliteListenerIndex, ...) extends
SqliteRole and reaches the database only through these helpers.
"""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Generator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any

# The path that makes sqlite3 open a throwaway database in memory.
IN_MEMORY_PATH = ":memory:"
# Write-ahead logging lets readers continue while a write is in progress.
ENABLE_WRITE_AHEAD_LOG_SQL = "PRAGMA journal_mode=WAL"

SqlParameters = Sequence[Any]


def _create_parent_folder(path: str) -> None:
    """
    Create the folder a database file will live in, when it is missing.

    :param path: the SQLite file, or IN_MEMORY_PATH (which needs no folder).
    """
    if path == IN_MEMORY_PATH:
        return
    Path(path).resolve().parent.mkdir(parents=True, exist_ok=True)


class SqliteDatabase:
    """
    One open SQLite database: its connection and the lock around it.

    :ivar connection: the sqlite3 connection; its rows are sqlite3.Row, so
        columns can be read by name. Use it directly only while no other
        thread can use the database (opening, migrations, tests).
    """

    def __init__(self, path: str) -> None:
        """
        Open (creating if needed) a SQLite database.

        :param path: the SQLite file, or ":memory:" for a throwaway database.
        :raises ValueError: when path is empty.
        """
        if not path:
            raise ValueError("a database path is required")
        _create_parent_folder(path)
        self.connection = sqlite3.connect(path, check_same_thread=False)
        self.connection.row_factory = sqlite3.Row
        self.connection.execute(ENABLE_WRITE_AHEAD_LOG_SQL)
        self._lock = threading.RLock()

    def close(self) -> None:
        """
        Close the database connection.
        """
        with self._lock:
            self.connection.close()

    @contextmanager
    def transaction(self) -> Generator[sqlite3.Connection]:
        """
        Run the block in one transaction, holding the lock.

        :yields: the connection; changes are committed when the block ends and
            rolled back if it raises.
        """
        with self._lock, self.connection:
            yield self.connection

    def fetch_all(
        self, sql: str, parameters: SqlParameters = ()
    ) -> list[sqlite3.Row]:
        """
        Run a query and return every row.

        :param sql: the SELECT statement, with ? placeholders.
        :param parameters: the values for the placeholders.
        :returns: the rows.
        """
        with self._lock:
            return self.connection.execute(sql, parameters).fetchall()

    def fetch_one(
        self, sql: str, parameters: SqlParameters = ()
    ) -> sqlite3.Row | None:
        """
        Run a query and return its first row.

        :param sql: the SELECT statement, with ? placeholders.
        :param parameters: the values for the placeholders.
        :returns: the first row, or None when there are none.
        """
        with self._lock:
            return self.connection.execute(sql, parameters).fetchone()


class SqliteRole:
    """
    Base of the classes that each implement one role of the store (one
    Protocol of store/base.py) on a shared SqliteDatabase.

    :ivar database: the database this role reads and writes.
    """

    def __init__(self, database: SqliteDatabase) -> None:
        """
        Attach the role to an open (and migrated) database.

        :param database: the shared database.
        """
        self.database = database
