"""
JSON views returned by the HTTP API, and the Pydantic models that describe
them in the OpenAPI reference (/docs, /openapi.json).

See EventView and GroupView in docs/projects/triton-event-feed/CONTRACTS.md.

The views are built as plain dictionaries (event_view, update_view,
group_view) and
sent through utils/http_cache.cached_json_response, which needs the exact
JSON to compute its ETag. The models below (EventView, EventDetailView,
EventPage, EventUpdateView) only declare that JSON's shape: routes attach
them with response_model=, which documents the schema without re-encoding
a Response. GroupView is declared the same way. tests/test_views.py
checks that every view validates against its model, so the two cannot
drift apart.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict
from pydantic.alias_generators import to_camel

from domain.event_lifecycle import EventStatus, event_status
from models import (
    EventRecord,
    EventUpdate,
    IndexedEvent,
    IndexedGroup,
    Source,
)

UPDATE_VIEW_FIELDS = {"text", "source_uri", "created_at"}
# The keys event_view adds itself, next to the metadata and record fields.
STATUS_KEY = "status"
GROUP_NAME_KEY = "groupName"
ADDED_VIEW_KEYS = {STATUS_KEY, GROUP_NAME_KEY}
# The key group_view adds next to the group's metadata and record fields.
EVENT_COUNT_KEY = "eventCount"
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
    :ivar group_name: the name of the group the record's `group` points
        at, or null (no group, or the group record is not indexed; the
        group's record key can stand in for it then).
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
    group_name: str | None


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


class GroupView(_ResponseView):
    """
    One group as GET /api/group and GET /api/groups/records return it: the
    record's fields beside the index metadata of IndexedGroup, plus how many
    visible events belong to it.

    :ivar uri: the group record's AT URI.
    :ivar cid: the record version's fingerprint, or null.
    :ivar author_did: the permanent account id of the group's creator.
    :ivar author_handle: the creator's username, or null if unknown.
    :ivar name: the group's name.
    :ivar description: what the group is about ("" when none).
    :ivar created_at: when the group was created (the record's createdAt).
    :ivar indexed_at: when the index first stored the group.
    :ivar updated_at: when the index last stored a change to it.
    :ivar event_count: how many visible events belong to the group.
    """

    uri: str
    cid: str | None
    author_did: str
    author_handle: str | None
    name: str
    description: str
    created_at: datetime
    indexed_at: datetime
    updated_at: datetime
    event_count: int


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
    one named like a key event_view adds (status, groupName).

    :param metadata_keys: the index metadata's JSON keys.
    :param record_keys: the record's JSON keys.
    :returns: the clashing keys (empty when the view is safe).
    """
    return (
        (metadata_keys & record_keys)
        | (metadata_keys & ADDED_VIEW_KEYS)
        | (record_keys & ADDED_VIEW_KEYS)
    )


def ensure_view_keys_are_distinct() -> None:
    """
    Refuse to start when a record field would silently overwrite index
    metadata (or a key it adds) in event_view's flat JSON, e.g. a future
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


def event_view(
    event: IndexedEvent, now: datetime, group_name: str | None = None
) -> dict[str, Any]:
    """
    Flatten an event into the camelCase JSON the frontend reads (described
    by EventView).

    :param event: the event to serialise.
    :param now: the current time, used for the "status" field.
    :param group_name: the name of the event's group, or None (no group, or
        its record is not indexed).
    :returns: The index metadata and record fields merged, plus "status"
        and "groupName".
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
        GROUP_NAME_KEY: group_name,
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


def group_view(group: IndexedGroup, event_count: int) -> dict[str, Any]:
    """
    Flatten a group into the camelCase JSON the frontend reads (described
    by GroupView).

    :param group: the group to serialise.
    :param event_count: how many visible events belong to it.
    :returns: The index metadata and record fields merged, plus
        "eventCount".
    """
    record = group.record.model_dump(mode="json", by_alias=True)
    metadata = group.model_dump(
        mode="json", by_alias=True, exclude={RECORD_FIELD}
    )
    return {**metadata, **record, EVENT_COUNT_KEY: event_count}
