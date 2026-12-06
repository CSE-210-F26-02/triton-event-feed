"""
Conversions between models and rows of the events and updates tables.
"""

from __future__ import annotations

import json
import math
import sqlite3
from typing import Any

from models import EventRecord, EventUpdate, IndexedEvent
from store.sqlite.search_text import build_search_text
from store.sqlite.timestamps import from_iso, to_iso

INSERT_EVENT_SQL = (
    "INSERT OR REPLACE INTO events (uri, cid, author_did, author_handle,"
    " source, record, search, starts_at, ends_at, created_at, lat, lng,"
    " group_uri, source_url, indexed_at, updated_at)"
    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
)
# Compact JSON: no spaces after "," and ":", so equal records compare equal.
COMPACT_JSON_SEPARATORS = (",", ":")


def event_coordinates(
    record: EventRecord,
) -> tuple[float | None, float | None]:
    """
    Return the event's position as numbers.

    :param record: the event's content.
    :returns: (latitude, longitude) as floats, or (None, None) when they
        are not finite numbers.
    """
    latitude = float(record.location.lat)
    longitude = float(record.location.lng)
    if not (math.isfinite(latitude) and math.isfinite(longitude)):
        return None, None
    return latitude, longitude


def record_json(record: EventRecord) -> str:
    """
    Serialise a record exactly as its schema (lexicon) spells it.

    :param record: the event's content.
    :returns: the record as camelCase JSON, as stored in the host's account.
    """
    return json.dumps(record.record_json(), separators=COMPACT_JSON_SEPARATORS)


def event_row(
    event: IndexedEvent, serialized_record: str, indexed_at: str
) -> tuple[Any, ...]:
    """
    Column values for INSERT_EVENT_SQL, in column order.

    :param event: the event to store.
    :param serialized_record: event.record serialised by record_json.
    :param indexed_at: when the event was first stored (to_iso format).
    :returns: the values to bind to the INSERT statement.
    """
    record = event.record
    latitude, longitude = event_coordinates(record)
    return (
        event.uri,
        event.cid,
        event.author_did,
        event.author_handle,
        event.source,
        serialized_record,
        build_search_text(record),
        to_iso(record.starts_at),
        to_iso(record.ends_at),
        to_iso(record.created_at),
        latitude,
        longitude,
        record.group.uri if record.group else None,
        event.source_url,
        indexed_at,
        to_iso(event.updated_at),
    )


def row_to_event(row: sqlite3.Row) -> IndexedEvent:
    """
    Build an IndexedEvent from an ``events`` table row.

    The row is copied into a dict first so columns are read by name through a
    mapping (``sqlite3.Row`` is also a sequence, which only takes int indices).

    :param row: a row selected from the ``events`` table.
    :returns: the indexed event, with its record validated against the model.
    """
    columns = dict(row)
    return IndexedEvent(
        uri=columns["uri"],
        cid=columns["cid"],
        author_did=columns["author_did"],
        author_handle=columns["author_handle"],
        source=columns["source"],
        source_url=columns["source_url"],
        record=EventRecord.model_validate(json.loads(columns["record"])),
        indexed_at=from_iso(columns["indexed_at"]),
        updated_at=from_iso(columns["updated_at"]),
    )


def row_to_update(row: sqlite3.Row) -> EventUpdate:
    """
    Build an EventUpdate from an ``updates`` table row.

    :param row: one row of the updates table.
        Copied into a dict to read columns by name, as in
        event_rows.row_to_event.
    :returns: the announcement.
    """
    columns = dict(row)
    return EventUpdate(
        event_uri=columns["event_uri"],
        text=columns["text"],
        source_uri=columns["source_uri"],
        created_at=from_iso(columns["created_at"]),
    )
