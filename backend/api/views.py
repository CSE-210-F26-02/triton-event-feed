"""
JSON views returned by the HTTP API, and the Pydantic models that describe
them in the OpenAPI reference (/docs, /openapi.json).

See EventView in docs/projects/triton-event-feed/CONTRACTS.md.

The views are built as plain dictionaries (event_view, update_view) and
sent through utils/http_cache.cached_json_response, which needs the exact
JSON to compute its ETag. The models below (EventView, EventDetailView,
EventPage, EventUpdateView) only declare that JSON's shape: routes attach
them with response_model=, which documents the schema without re-encoding
a Response. tests/test_views.py checks that every view validates against
its model, so the two cannot drift apart.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from domain.event_lifecycle import EventStatus, event_status
from models import EventRecord, EventUpdate, IndexedEvent, Source

UPDATE_VIEW_FIELDS = {"text", "source_uri", "created_at"}
# The key event_view adds itself, next to the metadata and record fields.
STATUS_KEY = "status"
# IndexedEvent's field holding the record, which event_view flattens.
RECORD_FIELD = "record"


class _ResponseView(BaseModel):
    """
    Base of the response models: camelCase JSON keys, and no keys beyond
    the declared ones (so a test validating a real response against the
    model fails when the response grows a field the model lacks).
    """

    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, extra="forbid"
    )


class EventView(EventRecord):
    """
    One event as GET /api/events and GET /api/event return it: the record's
    fields (inherited from EventRecord, so a new lexicon field appears here
    too), the index metadata of IndexedEvent beside them, and the status.

    Optional record fields the event lacks (group, a location's name or
    address) are left out of the JSON; optional metadata is sent as null.

    :ivar uri: the event's id: its AT URI, or ical://<feed>/<uid>.
    :ivar cid: the record version's fingerprint; null for calendar events.
    :ivar author_did: the author's permanent account id.
    :ivar author_handle: the author's username, or null if unknown.
    :ivar source: "atproto" (from the network) or "ical" (from a feed).
    :ivar source_url: for calendar events, the page the feed links to.
    :ivar indexed_at: when the index first stored the event.
    :ivar updated_at: when the index last stored a change to it.
    :ivar status: upcoming, live, ending_soon or ended, at request time.
    """

    model_config = ConfigDict(extra="forbid")

    uri: str
    cid: str | None
    author_did: str
    author_handle: str | None
    source: Source
    source_url: str | None
    indexed_at: datetime
    updated_at: datetime
    status: EventStatus


class EventUpdateView(_ResponseView):
    """
    One announcement on an event, as GET /api/event lists it.

    :ivar text: the announcement's text.
    :ivar source_uri: the AT URI of the Bluesky post it came from, or null.
    :ivar created_at: when it was posted.
    """

    text: str
    source_uri: str | None
    created_at: datetime


class EventDetailView(EventView):
    """
    One event as GET /api/event returns it: an EventView plus its
    announcements.

    :ivar updates: the event's announcements, oldest first.
    """

    updates: list[EventUpdateView]


class EventPage(_ResponseView):
    """
    One page of GET /api/events.

    :ivar events: the page's events.
    :ivar cursor: pass it as ?cursor= for the next page; null on the last.
    """

    events: list[EventView]
    cursor: str | None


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

    main.create_app calls it once while building the app, so a clash stops
    the server's startup (and tests/test_views.py) instead of corrupting
    API responses; importing this module has no such side effect.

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


def event_view(event: IndexedEvent, now: datetime) -> dict[str, Any]:
    """
    Flatten an event into the camelCase JSON the frontend reads (described
    by EventView).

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
    # Safe to flatten: ensure_view_keys_are_distinct (run at startup)
    # proved no key clashes.
    return {
        **metadata,
        **record,
        STATUS_KEY: event_status(event.record, now),
    }


def update_view(update: EventUpdate) -> dict[str, Any]:
    """
    Serialise an announcement (text, source and time only; described by
    EventUpdateView).

    :param update: the announcement.
    :returns: its JSON-ready dictionary, with camelCase keys.
    """
    return update.model_dump(
        mode="json", by_alias=True, include=UPDATE_VIEW_FIELDS
    )
