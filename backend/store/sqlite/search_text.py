"""
The text that ?q= searches: derived from an event's record, stored in the
events table's search column, and the one place that derivation is defined
(both upsert_event and the schema migration that rebuilt it use it).
"""

from __future__ import annotations

from models import EventRecord

SEARCH_FIELD_SEPARATOR = "\n"


def build_search_text(record: EventRecord) -> str:
    """
    Build the lower-cased text that ?q= searches.

    :param record: the event's content.
    :returns: its name, description, place name and address, one per line.
    """
    searchable_fields = [
        record.name,
        record.description,
        record.location.name or "",
        record.location.address or "",
    ]
    return SEARCH_FIELD_SEPARATOR.join(searchable_fields).lower()
