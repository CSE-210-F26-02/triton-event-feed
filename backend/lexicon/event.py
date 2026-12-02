"""
Validator for app.communitymap.event records.

An event "record" is the JSON a host saves in their own AT Protocol account
when they create an event; "app.communitymap.event" is the name of that
record type (its NSID). The record's schema, its "lexicon", lives in
lexicons/app/communitymap/event.json at the repo root. The server that
stores the host's account does not know our schema, so a record can arrive
with any content at all; this module is what rejects bad ones. (Terms:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md)

This module reads its size limits from the lexicon file, so the numbers here
can never go out of date. The reasoning is in
docs/projects/triton-event-feed/ADR/Event-Lexicon.md.

Every event the backend indexes passes through parse_event here: records
from Jetstream (ingest/processor.py), events imported from iCal feeds
(ingest/ical.py) and the sample data (seed.py). It checks the lexicon's
rules, then returns the typed models.EventRecord.

The frontend has its own validator (frontend/src/lexicon/validateEvent.js).
Both are tested against the same example records in fixtures/event/, which
keeps them in agreement.

"Start can't be in the past" is intentionally NOT checked here. It is a
create-event form rule (issue #6); otherwise every event that has already
happened would be rejected.

Example:
    >>> from lexicon import validate_event
    >>> validate_event({"$type": "app.communitymap.event"})
    ['name is required', ...]
"""

import re
from typing import Any

from pydantic import ValidationError

from atproto_ids import EVENT_NSID
from models import (
    MAX_LATITUDE,
    MAX_LONGITUDE,
    MIN_LATITUDE,
    MIN_LONGITUDE,
    EventRecord,
)

from .common import (
    InvalidRecord,
    check_datetime,
    check_string,
    load_lexicon,
    parse_datetime,
    record_schema,
)

LEXICON = load_lexicon(EVENT_NSID)

_RECORD = record_schema(LEXICON)
_LOCATION = LEXICON["defs"]["location"]

# Each field's rules straight from the JSON, e.g. {"type": "string",
# "maxLength": 1000, "maxGraphemes": 100} for "name".
EVENT_PROPS: dict[str, dict] = _RECORD["properties"]
LOCATION_PROPS: dict[str, dict] = _LOCATION["properties"]
EVENT_REQUIRED: list[str] = _RECORD["required"]
LOCATION_REQUIRED: list[str] = _LOCATION["required"]

# Limits that code outside this module needs (e.g. to shorten text imported
# from calendar feeds so it fits), read from the lexicon like the others.
MAX_NAME_GRAPHEMES: int = EVENT_PROPS["name"]["maxGraphemes"]
MAX_DESCRIPTION_GRAPHEMES: int = EVENT_PROPS["description"]["maxGraphemes"]
MAX_LOCATION_NAME_GRAPHEMES: int = LOCATION_PROPS["name"]["maxGraphemes"]
MAX_TAGS: int = EVENT_PROPS["tags"]["maxLength"]
MAX_TAG_GRAPHEMES: int = EVENT_PROPS["tags"]["items"]["maxGraphemes"]


class InvalidEventRecord(InvalidRecord):
    """
    An event record that breaks the lexicon.

    :ivar problems: one readable message per broken rule.
    """


# A plain decimal number such as "32.8801" or "-117.2375". Stricter than
# float(), which would also accept " 1", "1e2", "nan" or "inf".
_DECIMAL_RE = re.compile(r"^-?\d+(\.\d+)?$")

# lat/lng ranges, in decimal degrees (defined once, in models.py).
_COORD_RANGES = {
    "lat": (MIN_LATITUDE, MAX_LATITUDE),
    "lng": (MIN_LONGITUDE, MAX_LONGITUDE),
}


def _check_coordinate(value: Any, field: str) -> list[str]:
    """
    Check a lat or lng: a decimal-number string within range.

    :param value: the coordinate (untrusted).
    :param field: "lat" or "lng".
    :returns: one message per problem (empty when it is fine).
    """
    name = f"location.{field}"
    errors = check_string(value, name, LOCATION_PROPS[field])
    if errors:
        return errors
    if not _DECIMAL_RE.match(value):
        return [f'{name} must be a decimal number, e.g. "32.8801"']
    minimum, maximum = _COORD_RANGES[field]
    if not minimum <= float(value) <= maximum:
        return [f"{name} must be between {minimum} and {maximum}"]
    return []


def _check_location(location: Any) -> list[str]:
    """
    Check the location object: required lat/lng plus optional text.

    :param location: the record's "location" value (untrusted).
    :returns: one message per problem (empty when it is fine).
    """
    if not isinstance(location, dict):
        return ["location must be an object"]

    errors = []
    for field in LOCATION_REQUIRED:
        if field not in location:
            errors.append(f"location.{field} is required")
    for field in ("lat", "lng"):
        if field in location:
            errors += _check_coordinate(location[field], field)
    for field in ("name", "address"):
        if field in location:
            errors += check_string(
                location[field], f"location.{field}", LOCATION_PROPS[field]
            )
    return errors


def _check_tags(tags: Any) -> list[str]:
    """
    Check the tags list: how many there are, and each tag's length.

    :param tags: the record's "tags" value (untrusted).
    :returns: one message per problem (empty when it is fine).
    """
    if not isinstance(tags, list):
        return ["tags must be a list"]

    max_count = EVENT_PROPS["tags"]["maxLength"]
    tag_rules = EVENT_PROPS["tags"]["items"]

    errors = []
    if len(tags) > max_count:
        errors.append(f"tags must have at most {max_count} items")
    for index, tag in enumerate(tags):
        errors += check_string(tag, f"tags[{index}]", tag_rules)
    return errors


def _check_group(group: Any) -> list[str]:
    """
    Check the group field: a pointer to the group the event belongs to.

    It is a "strongRef", {"uri": "at://...", "cid": "..."}: the group
    record's address on the network (AT URI) plus a fingerprint (CID) of the
    exact version that was linked.

    :param group: the field's value (untrusted).
    :returns: one message per problem (empty when it is fine).
    """
    if not isinstance(group, dict):
        return ["group must be an object with uri and cid"]

    errors = []
    group_uri = group.get("uri")
    if not isinstance(group_uri, str) or not group_uri.startswith("at://"):
        errors.append('group.uri must be a string starting with "at://"')
    group_cid = group.get("cid")
    if not isinstance(group_cid, str) or not group_cid:
        errors.append("group.cid must be a non-empty string")
    return errors


def validate_event(record: Any) -> list[str]:
    """
    Check an app.communitymap.event record.

    :param record: the event as a dict (e.g. parsed JSON read from the
        host's account server, their PDS).
    :returns: A list of error messages. An empty list means the record is
        valid. Each message starts with the field it is about, for example
        "name must be at most 100 characters".

    Fields that aren't in the lexicon are ignored, because the lexicon
    evolution rules let future versions add new optional fields.
    """
    if not isinstance(record, dict):
        return ["record must be an object"]

    errors = []

    if record.get("$type") != EVENT_NSID:
        errors.append(f'$type must be "{EVENT_NSID}"')

    for field in EVENT_REQUIRED:
        if field not in record:
            errors.append(f"{field} is required")

    # Each optional or required field is only checked if it is present;
    # missing required fields were already reported above.
    for field in ("name", "description"):
        if field in record:
            errors += check_string(record[field], field, EVENT_PROPS[field])
    for field in ("startsAt", "endsAt", "createdAt"):
        if field in record:
            errors += check_datetime(record[field], field)
    if "location" in record:
        errors += _check_location(record["location"])
    if "tags" in record:
        errors += _check_tags(record["tags"])
    if "group" in record:
        errors += _check_group(record["group"])

    # A rule the lexicon language can't express: the event must end after
    # it starts. Only checked when both datetimes are themselves valid.
    starts_at = parse_datetime(record.get("startsAt"))
    ends_at = parse_datetime(record.get("endsAt"))
    if starts_at and ends_at and ends_at <= starts_at:
        errors.append("endsAt must be after startsAt")

    return errors


def parse_event(record: Any) -> EventRecord:
    """
    Check an event record against the lexicon and return its typed model.

    :param record: the record's JSON (untrusted), e.g. from a host's PDS.
    :returns: the record as an EventRecord.
    :raises InvalidEventRecord: listing every broken rule.
    """
    problems = validate_event(record)
    if problems:
        raise InvalidEventRecord(problems)
    try:
        return EventRecord.model_validate(record)
    except ValidationError as error:  # a shape validate_event let through
        raise InvalidEventRecord([str(error)]) from error
