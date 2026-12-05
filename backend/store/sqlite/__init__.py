"""
SQLite implementation of EventStore (stdlib sqlite3, one shared connection).

The package is split by role, along the Protocols of store/base.py:

  * database.py: the shared connection, its lock and transaction helpers.
  * schema.py / migrations.py: the current layout, and the numbered steps
    that upgrade older databases to it in place.
  * events.py, announcements.py: EventIndex (with event_rows.py,
    event_filters.py, cursor_codec.py, search_text.py and timestamps.py).
  * listeners.py, subscriptions.py, notifications.py, cursors.py,
    metrics.py: the other roles.
  * store.py: SqliteStore, which combines them all.

``from store.sqlite import SqliteStore`` is the entry point.
"""

from store.sqlite.cursor_codec import decode_cursor, encode_cursor
from store.sqlite.migrations import (
    SCHEMA_VERSION,
    UnsupportedSchemaVersionError,
)
from store.sqlite.store import SqliteStore
from store.sqlite.timestamps import from_iso, to_iso

__all__ = [
    "SCHEMA_VERSION",
    "SqliteStore",
    "UnsupportedSchemaVersionError",
    "decode_cursor",
    "encode_cursor",
    "from_iso",
    "to_iso",
]
