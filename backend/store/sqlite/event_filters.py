"""
The SQL for query_events: WHERE clauses for each filter of an EventQuery,
the ORDER BY of each sort mode, and the keyset condition that resumes after a
paging cursor.

Every clause pairs with a list of parameters for its ? placeholders; values
from the client are never put into the SQL text itself.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from models import EventQuery, normalize_tag
from store.sqlite.cursor_codec import decode_cursor
from store.sqlite.timestamps import to_iso

type WhereClauses = tuple[list[str], list[Any]]

# ORDER BY clause for each sort mode.
SORT_ORDER_BY = {
    "newest": "created_at DESC, uri DESC",
    "soonest": "starts_at ASC, uri ASC",
}
# The column whose value a paging cursor holds, for each sort mode.
SORT_CURSOR_COLUMN = {
    "newest": "created_at",
    "soonest": "starts_at",
}
# Keyset-pagination condition for each sort mode ("after" the cursor).
SORT_AFTER_CURSOR = {
    "newest": "(created_at < ? OR (created_at = ? AND uri < ?))",
    "soonest": "(starts_at > ? OR (starts_at = ? AND uri > ?))",
}


def bounding_box_clauses(query: EventQuery) -> WhereClauses:
    """
    WHERE clauses and parameters for the ?bbox= (map area) filter.

    :param query: the query, whose bbox may be None.
    :returns: (clauses, parameters); both empty when there is no bbox.
    """
    bounding_box = query.bbox
    if bounding_box is None:
        return [], []
    where = ["lat IS NOT NULL AND lng IS NOT NULL", "lat >= ? AND lat <= ?"]
    parameters: list[Any] = [bounding_box.south, bounding_box.north]
    if bounding_box.west <= bounding_box.east:
        where.append("lng >= ? AND lng <= ?")
    else:  # crosses the antimeridian
        where.append("(lng >= ? OR lng <= ?)")
    parameters += [bounding_box.west, bounding_box.east]
    return where, parameters


def tag_clauses(query: EventQuery) -> WhereClauses:
    """
    WHERE clause and parameters for the ?tags= filter (any of the tags).

    :param query: the query, whose tags may be empty.
    :returns: (clauses, parameters); both empty when no tag is usable.
    """
    tags = [tag for tag in (normalize_tag(tag) for tag in query.tags) if tag]
    if not tags:
        return [], []
    placeholders = ",".join("?" * len(tags))
    clause = (
        "EXISTS (SELECT 1 FROM event_tags t"
        f" WHERE t.uri = e.uri AND t.tag IN ({placeholders}))"
    )
    return [clause], list(tags)


def filter_clauses(query: EventQuery, now: datetime) -> WhereClauses:
    """
    WHERE clauses and parameters for every filter in a query.

    :param query: the filters to apply.
    :param now: the current time, used when query.ends_after is not set.
    :returns: (clauses, parameters) to AND together.
    """
    where = ["ends_at >= ?"]
    parameters: list[Any] = [to_iso(query.ends_after or now)]
    tag_where, tag_parameters = tag_clauses(query)
    where += tag_where
    parameters += tag_parameters
    if query.group:
        where.append("group_uri = ?")
        parameters.append(query.group)
    if query.text:
        where.append("instr(search, ?) > 0")
        parameters.append(query.text.lower())
    if query.starts_before:
        where.append("starts_at < ?")
        parameters.append(to_iso(query.starts_before))
    bounding_box_where, bounding_box_parameters = bounding_box_clauses(query)
    return where + bounding_box_where, parameters + bounding_box_parameters


def cursor_clauses(query: EventQuery) -> WhereClauses:
    """
    WHERE clause and parameters that resume after query.cursor.

    :param query: the query, whose cursor may be None.
    :returns: (clauses, parameters); both empty on the first page.
    :raises InvalidCursorError: when the cursor is malformed.
    """
    if not query.cursor:
        return [], []
    after_timestamp, after_uri = decode_cursor(query.cursor, query.sort)
    return (
        [SORT_AFTER_CURSOR[query.sort]],
        [after_timestamp, after_timestamp, after_uri],
    )
