"""
Event storage: the EventStore interface and its SQLite implementation.
"""

from store.base import EventStore, InvalidCursorError, UpsertResult

__all__ = ["EventStore", "InvalidCursorError", "UpsertResult"]
