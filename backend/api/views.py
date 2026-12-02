"""
JSON views returned by the HTTP API.

See EventView in docs/projects/triton-event-feed/CONTRACTS.md.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel

from models import EventRecord, EventUpdate, IndexedEvent
from utils.clock import as_utc

ENDING_SOON = timedelta(hours=1)

Status = Literal["upcoming", "live", "ending_soon", "ended"]

UPDATE_VIEW_FIELDS = {"text", "source_uri", "created_at"}
# The key event_view adds itself, next to the metadata and record fields.
STATUS_KEY = "status"
# IndexedEvent's field holding the record, which event_view flattens.
RECORD_FIELD = "record"


def json_field_names(model: type[BaseModel], exclude: set[str]) -> set[str]:
    """
    List the JSON keys a model is dumped with (its camelCase aliases).

    :param model: the Pydantic model class.
    :param exclude: Python field names to leave out.
    :returns: the JSON key of every other field.
    """
    return {
        field.alias or name
        for name, field in model.model_fields.items()
        if name not in exclude
    }


def colliding_view_keys(
    metadata_keys: set[str], record_keys: set[str]
) -> set[str]:
    """
    Find keys that would overwrite each other when event_view flattens an
    event: a record field with the same name as a metadata field, or either
    one named like the status key event_view adds.

    :param metadata_keys: the index metadata's JSON keys.
    :param record_keys: the record's JSON keys.
    :returns: the clashing keys (empty when the view is safe).
    """
    return (
        (metadata_keys & record_keys)
        | (metadata_keys & {STATUS_KEY})
        | (record_keys & {STATUS_KEY})
    )


def ensure_view_keys_are_distinct() -> None:
    """
    Refuse to start when a record field would silently overwrite index
    metadata (or the status) in event_view's flat JSON, e.g. a future
    lexicon field named "uri" or "source".

    Runs once when this module is imported, so the clash fails every test
    and the server's startup instead of corrupting API responses.

    :raises TypeError: naming the clashing keys.
    """
    clashes = colliding_view_keys(
        json_field_names(IndexedEvent, exclude={RECORD_FIELD}),
        json_field_names(EventRecord, exclude=set()),
    )
    if clashes:
        raise TypeError(
            "event_view would overwrite these keys; rename the field or "
            f"nest the record: {sorted(clashes)}"
        )


ensure_view_keys_are_distinct()


def event_status(event: IndexedEvent, now: datetime) -> Status:
    """
    Classify an event as upcoming, live, ending soon or ended.

    :param event: the event to classify.
    :param now: the current time.
    :returns: The event's status at `now`.
    """
    now = as_utc(now)
    ends_at = as_utc(event.record.ends_at)
    if now >= ends_at:
        return "ended"
    if now < as_utc(event.record.starts_at):
        return "upcoming"
    if ends_at - now <= ENDING_SOON:
        return "ending_soon"
    return "live"


def event_view(event: IndexedEvent, now: datetime) -> dict[str, Any]:
    """
    Flatten an event into the camelCase JSON the frontend reads.

    :param event: the event to serialise.
    :param now: the current time, used for the "status" field.
    :returns: The index metadata and record fields merged, plus "status".
    """
    record = event.record.model_dump(
        mode="json", by_alias=True, exclude_none=True
    )
    metadata = event.model_dump(
        mode="json", by_alias=True, exclude={RECORD_FIELD}
    )
    # Safe to flatten: ensure_view_keys_are_distinct proved no key clashes.
    return {**metadata, **record, STATUS_KEY: event_status(event, now)}


def update_view(update: EventUpdate) -> dict[str, Any]:
    """
    Serialise an announcement (text, source and time only).

    :param update: the announcement.
    :returns: its JSON-ready dictionary, with camelCase keys.
    """
    return update.model_dump(
        mode="json", by_alias=True, include=UPDATE_VIEW_FIELDS
    )
