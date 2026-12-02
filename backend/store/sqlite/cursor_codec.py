"""
The opaque paging cursor of query_events: which sort order a page was built
with, and the sort value and AT URI of its last row, as URL-safe base64.
"""

from __future__ import annotations

import base64
import binascii

from models import SortOrder
from store.base import InvalidCursorError
from store.sqlite.timestamps import from_iso, to_iso

CURSOR_SEPARATOR = "|"
# A decoded cursor is "sort|timestamp|uri"; the URI may itself contain "|",
# so the text is split at most CURSOR_PARTS - 1 times.
CURSOR_PARTS = 3
INVALID_CURSOR_MESSAGE = "invalid cursor"


def encode_cursor(sort: SortOrder, timestamp: str, uri: str) -> str:
    """
    Build the opaque paging cursor for the last row of a page.

    :param sort: the sort order the page was built with.
    :param timestamp: the last row's sort value (to_iso format).
    :param uri: the last row's AT URI, which breaks ties.
    :returns: a URL-safe base64 string.
    """
    decoded_cursor = CURSOR_SEPARATOR.join((sort, timestamp, uri))
    return base64.urlsafe_b64encode(decoded_cursor.encode()).decode()


def _decode_base64_text(cursor: str) -> str:
    """
    Undo the base64 layer of a cursor.

    :param cursor: the cursor from the client (untrusted).
    :returns: the decoded "sort|timestamp|uri" text.
    :raises InvalidCursorError: when it is not base64-encoded UTF-8.
    """
    try:
        return base64.urlsafe_b64decode(cursor.encode()).decode()
    except (binascii.Error, UnicodeError) as error:
        raise InvalidCursorError(INVALID_CURSOR_MESSAGE) from error


def _normalized_timestamp(timestamp_text: str) -> str:
    """
    Re-format a cursor's timestamp the way the index stores times.

    :param timestamp_text: the timestamp part of a decoded cursor.
    :returns: the same time in to_iso format.
    :raises InvalidCursorError: when it is not an ISO time.
    """
    try:
        return to_iso(from_iso(timestamp_text))
    except ValueError as error:
        raise InvalidCursorError(INVALID_CURSOR_MESSAGE) from error


def decode_cursor(
    cursor: str, expected_sort: SortOrder = "soonest"
) -> tuple[str, str]:
    """
    Read back a cursor made by encode_cursor.

    :param cursor: the cursor from the client (untrusted).
    :param expected_sort: the sort order of the current query; a cursor
        from another sort order is refused.
    :returns: (timestamp, uri) of the row to resume after.
    :raises InvalidCursorError: on a malformed cursor or a sort-mode
        mismatch (a ValueError, so older callers still catch it).
    """
    decoded_cursor = _decode_base64_text(cursor)
    parts = decoded_cursor.split(CURSOR_SEPARATOR, CURSOR_PARTS - 1)
    if len(parts) != CURSOR_PARTS:
        raise InvalidCursorError(INVALID_CURSOR_MESSAGE)
    sort, timestamp_text, uri = parts
    if sort != expected_sort or not uri:
        raise InvalidCursorError(INVALID_CURSOR_MESSAGE)
    return _normalized_timestamp(timestamp_text), uri
