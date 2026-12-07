"""
Shared domain models: the contract between ingest, store and API.

Two kinds of model live here (AT Protocol words are explained in
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md):

  * "Record" models (EventRecord, ListenerRecord) mirror, field for field,
    the JSON that users store in their own accounts. The allowed fields of
    each record type are defined by its lexicon (a schema) in lexicons/.
    An event record is checked against its lexicon by lexicon/event.py
    (parse_event), the single place its rules live; EventRecord is only the
    typed shape of a record that passed.
  * Index models (IndexedEvent, IndexedGroup, Listener, ...) are our own:
    a record plus what we know about it, such as its address and its
    author.

Lexicon record JSON is camelCase; Python attributes are snake_case. Use
`model_validate(record_json)` to parse and `model_dump(by_alias=True)` to emit.

Record type names, DIDs and AT URIs are spelled in atproto_ids.py; the HTTP
API's own limits live in api/.
"""

from __future__ import annotations

import math
from datetime import datetime
from typing import Any, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)
from pydantic.alias_generators import to_camel

from atproto_ids import EVENT_NSID, record_key_of

# Record field limits live in the lexicons (lexicons/app/communitymap/*.json)
# and are applied by the validators in lexicon/; they are not repeated here.
# Paging limits for EventQuery: how many events one page holds.
DEFAULT_PAGE_SIZE = 20
MAX_PAGE_SIZE = 100

# Valid coordinate ranges, in degrees.
MIN_LATITUDE, MAX_LATITUDE = -90.0, 90.0
MIN_LONGITUDE, MAX_LONGITUDE = -180.0, 180.0

HASHTAG_PREFIX = "#"


def normalize_tag(tag: str) -> str:
    """
    Turn a tag or hashtag as someone typed it into the form we store and
    compare: no surrounding whitespace, no leading "#", lower case.

    The one place this rule lives; event tags, listener hashtags, iCal
    categories, post hashtags and the ?tag= filter all use it, so "#Food",
    " food" and "FOOD" always mean the same tag.

    :param tag: the tag as written, e.g. " #FreeFood".
    :returns: the normalized tag, e.g. "freefood" ("" when nothing is left).
    """
    return tag.strip().lstrip(HASHTAG_PREFIX).lower()


class _Camel(BaseModel):
    """
    Base model: camelCase JSON aliases, snake_case Python names.
    """

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class StrongRef(_Camel):
    """
    A pointer to one exact version of a record (com.atproto.repo.strongRef):
    its address (AT URI) and a fingerprint of that version (CID).
    """

    uri: str
    cid: str


def group_label(group_uri: str) -> str:
    """
    The name shown for a group whose record is not in the index (not
    delivered yet, or deleted): its record key, the last part of its AT URI.
    Indexed groups are shown by their own name instead.

    :param group_uri: e.g. "at://did:plc:acm/app.communitymap.group/acm".
    :returns: e.g. "acm".
    """
    return record_key_of(group_uri)


class Location(_Camel):
    """
    Where an event happens: map coordinates (decimal strings, because
    lexicons have no float type), plus an optional place name and address.
    """

    lat: str
    lng: str
    name: str | None = None
    address: str | None = None


class EventRecord(_Camel):
    """
    The content of one event, exactly as the host stored it in their
    account (an app.communitymap.event record). Build it with
    lexicon.event.parse_event, which checks the lexicon's rules first.
    """

    name: str
    description: str = ""
    starts_at: datetime
    ends_at: datetime
    location: Location
    tags: list[str] = Field(default_factory=list)
    group: StrongRef | None = None
    created_at: datetime

    @field_validator("tags")
    @classmethod
    def _normalize_tags(cls, tags: list[str]) -> list[str]:
        """
        Lower-case, strip "#", truncate and de-duplicate tags.

        :param tags: the tags as written in the record.
        :returns: the cleaned tags, in their first-seen order.
        """
        normalized: list[str] = []
        for tag in tags:
            cleaned = normalize_tag(tag)
            if cleaned and cleaned not in normalized:
                normalized.append(cleaned)
        return normalized

    def record_json(self) -> dict[str, Any]:
        """
        The record as its lexicon spells it: camelCase, with its $type, and
        without the optional fields it does not have.

        :returns: the JSON-ready record.
        """
        return {
            "$type": EVENT_NSID,
            **self.model_dump(mode="json", by_alias=True, exclude_none=True),
        }


Source = Literal["atproto", "ical"]


class IndexedEvent(_Camel):
    """
    An event as stored in our searchable index.

    Our backend is the event "AppView": it collects event records from
    everyone's accounts and serves them to the map and list. This model is
    the record plus what we know about where it came from.

    :ivar uri: the event's unique id. For network events, its AT URI
        at://<author DID>/app.communitymap.event/<record key>; for imported
        calendar events, ical://<feed>/<uid>.
    :ivar cid: a fingerprint of this version of the record (it changes on
        every edit), or None for calendar events.
    :ivar author_did: the author's permanent account id.
    :ivar author_handle: the author's username, e.g.
        "tritonfood.bsky.social", if it could be looked up.
    :ivar source: "atproto" (from the network) or "ical" (from a feed).
    :ivar source_url: for calendar events, the page the feed links to (the
        feed's URL property); not part of the record, which has no such
        field.
    :ivar record: the event's content.
    :ivar indexed_at: when we first stored the event.
    :ivar updated_at: when we last stored a change to it.
    """

    uri: str
    cid: str | None = None
    author_did: str
    author_handle: str | None = None
    source: Source = "atproto"
    source_url: str | None = None
    record: EventRecord
    indexed_at: datetime
    updated_at: datetime


class ListenerRecord(_Camel):
    """
    A host's request to show their hashtagged posts on their event.

    Exactly the app.communitymap.listener record: "when I post on Bluesky
    with #hashtag, attach the post to the event at `subject`" (subject is
    that event's AT URI). Build it with lexicon.listener.parse_listener,
    which checks the lexicon's rules (such as the hashtag's length in
    bytes) first.
    """

    subject: str
    hashtag: str
    created_at: datetime

    @field_validator("hashtag")
    @classmethod
    def _normalize_hashtag(cls, hashtag: str) -> str:
        """
        Lower-case the hashtag and strip a leading "#".

        :param hashtag: the hashtag as written in the record.
        :returns: the cleaned hashtag.
        """
        return normalize_tag(hashtag)


class SubscriptionRecord(_Camel):
    """
    A user's request to be notified about one event.

    Exactly the app.communitymap.subscription record. Build it with
    lexicon.subscription.parse_subscription, which checks the lexicon first.

    :ivar subject: the followed event: its AT URI and the version (CID)
        that was followed.
    :ivar created_at: when the user subscribed.
    """

    subject: StrongRef
    created_at: datetime


class Listener(_Camel):
    """
    A listener record as stored in our index.

    :ivar uri: the listener record's own AT URI.
    :ivar author_did: the permanent account id of the host who created it.
    :ivar record: the listener's content.
    """

    uri: str
    author_did: str
    record: ListenerRecord


class GroupRecord(_Camel):
    """
    A named collection of events, such as a campus club (#17).

    Exactly the app.communitymap.group record. Build it with
    lexicon.group.parse_group, which checks the lexicon's rules (such as
    the name's length in characters) first.

    :ivar name: the group's name, trimmed.
    :ivar description: what the group is about, trimmed ("" when none).
    :ivar created_at: when the group was created.
    """

    name: str
    description: str = ""
    created_at: datetime

    @field_validator("name", "description")
    @classmethod
    def _strip_surrounding_whitespace(cls, text: str) -> str:
        """
        Trim the spaces someone typed around a name or description.

        :param text: the text as written in the record.
        :returns: the trimmed text.
        """
        return text.strip()


class IndexedGroup(_Camel):
    """
    A group record as stored in our index.

    :ivar uri: the group record's AT URI,
        at://<creator DID>/app.communitymap.group/<record key>.
    :ivar cid: a fingerprint of this version of the record.
    :ivar author_did: the permanent account id of the group's creator; only
        their own events can join the group.
    :ivar author_handle: the creator's username, if it could be looked up.
    :ivar record: the group's content.
    :ivar indexed_at: when we first stored the group.
    :ivar updated_at: when we last stored a change to it.
    """

    uri: str
    cid: str | None = None
    author_did: str
    author_handle: str | None = None
    record: GroupRecord
    indexed_at: datetime
    updated_at: datetime


class EventUpdate(_Camel):
    """
    An announcement attached to an event (e.g. from a Bluesky post
    picked up by a listener).
    """

    event_uri: str
    text: str
    # AT URI (address on the network) of the Bluesky post it came from.
    source_uri: str | None = None
    created_at: datetime


NotificationKind = Literal["updated", "deleted", "announcement", "expired"]

# The JSON key of Notification.subscriber_did. The frontend and the live
# stream already read "subscriberId", so the key keeps that name although
# the value is a DID (and the store's column is subscriber_did).
SUBSCRIBER_JSON_KEY = "subscriberId"


class Notification(_Camel):
    """
    One message for one subscriber about one event; GET /api/notifications
    and the live stream send it as camelCase JSON.

    :ivar id: the notification's id, increasing; None until it is saved.
    :ivar subscriber_did: the subscriber's DID (JSON key "subscriberId").
    :ivar event_uri: the event it is about (its AT URI).
    :ivar kind: what happened (updated, deleted, announcement, expired).
    :ivar message: the readable text shown to the subscriber.
    :ivar created_at: when it was created.
    """

    id: int | None = None
    # Spelled as validation_alias and serialization_alias, not alias=, so
    # type checkers still take subscriber_did= in the constructor (as for
    # every other field, whose alias comes from the alias generator).
    subscriber_did: str = Field(
        validation_alias=SUBSCRIBER_JSON_KEY,
        serialization_alias=SUBSCRIBER_JSON_KEY,
    )
    event_uri: str
    kind: NotificationKind
    message: str
    created_at: datetime


class Page(_Camel):
    """
    One page of query results plus the cursor for the next page.
    """

    events: list[IndexedEvent]
    cursor: str | None = None


class Count(_Camel):
    """
    How many visible events share one tag or group value.

    :ivar value: the tag, or the group's record address (AT URI).
    :ivar count: how many visible events have it.
    :ivar label: for groups, the name to show: the group record's name, or
        its record key while the record is not in the index.
    """

    value: str
    count: int
    label: str | None = None


SortOrder = Literal["soonest", "newest"]


class BoundingBox(_Camel):
    """
    Geographic bounds in west,south,east,north order
    (minLng,minLat,maxLng,maxLat).
    """

    west: float
    south: float
    east: float
    north: float

    @model_validator(mode="after")
    def _check_bounds(self) -> BoundingBox:
        """
        Reject non-finite or out-of-range coordinates.

        :returns: the box, unchanged.
        :raises ValueError: when a coordinate is not finite or out of range.
        """
        coordinates = (self.west, self.south, self.east, self.north)
        if not all(math.isfinite(value) for value in coordinates):
            raise ValueError("bbox coordinates must be finite numbers")
        if not MIN_LATITUDE <= self.south <= self.north <= MAX_LATITUDE:
            raise ValueError(
                "bbox latitudes must satisfy -90 <= south <= north <= 90"
            )
        if not all(
            MIN_LONGITUDE <= longitude <= MAX_LONGITUDE
            for longitude in (self.west, self.east)
        ):
            raise ValueError("bbox longitudes must be between -180 and 180")
        return self


# A campus building code: capital letters and digits, as UCSD writes them in
# room names ("WLH" in "WLH 2005"); the longest in use has 5 characters.
CAMPUS_BUILDING_CODE_PATTERN = r"^[A-Z0-9]+$"
MAX_CAMPUS_BUILDING_CODE_LENGTH = 8
# A campus id, e.g. "ucsd": the name of the campus's building list file
# (places/campus_buildings/ucsd.csv), so lower-case letters, digits, "-"
# and "_".
CAMPUS_ID_PATTERN = r"^[a-z0-9_-]+$"
MAX_CAMPUS_ID_LENGTH = 64


class CampusBuilding(BaseModel):
    """
    A campus building where classes meet, with the short code the campus
    writes before a room number (each campus's list is a file in
    places/campus_buildings/, read by places/campus_building_lists.py).

    :ivar campus: the campus it belongs to, e.g. "ucsd"; a code is unique
        within its campus only.
    :ivar code: the building's code, e.g. "WLH".
    :ivar name: its full name, e.g. "Warren Lecture Hall".
    :ivar lat: latitude of the building, in degrees.
    :ivar lng: longitude of the building, in degrees.
    """

    model_config = ConfigDict(frozen=True, str_strip_whitespace=True)

    campus: str = Field(
        min_length=1,
        max_length=MAX_CAMPUS_ID_LENGTH,
        pattern=CAMPUS_ID_PATTERN,
    )
    code: str = Field(
        min_length=1,
        max_length=MAX_CAMPUS_BUILDING_CODE_LENGTH,
        pattern=CAMPUS_BUILDING_CODE_PATTERN,
    )
    name: str = Field(min_length=1)
    lat: float = Field(ge=MIN_LATITUDE, le=MAX_LATITUDE, allow_inf_nan=False)
    lng: float = Field(ge=MIN_LONGITUDE, le=MAX_LONGITUDE, allow_inf_nan=False)


class EventQuery(_Camel):
    """
    Filters, sort order and paging for EventStore.query_events.
    """

    # Match ANY of these tags.
    tags: list[str] = Field(default_factory=list)
    group: str | None = None
    # Case-insensitive substring over name, description, place name and
    # address (build_search_text in store/sqlite/search_text.py).
    text: str | None = None
    starts_before: datetime | None = None
    # Default: now (hide expired events).
    ends_after: datetime | None = None
    bbox: BoundingBox | None = None
    sort: SortOrder = "soonest"
    limit: int = Field(default=DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE)
    # Opaque, from Page.cursor.
    cursor: str | None = None
