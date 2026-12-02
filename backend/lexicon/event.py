"""
Validator for app.communitymap.event records.

An event "record" is the JSON a host saves in their own AT Protocol account
when they create an event; "app.communitymap.event" is the name of that
record type (its NSID). The record's schema, its "lexicon", lives in
lexicons/app/communitymap/event.json at the repo root. The server that
stores the host's account does not know our schema, so a record can arrive
with any content at all; this module is what rejects bad ones. (Terms:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md)

Every rule comes from the lexicon file (applied by schema_checker.py), plus
two the lexicon cannot express (extra_rules.py): the event ends after it
starts, and lat/lng are numbers in range. The reasoning is in
docs/projects/triton-event-feed/ADR/Event-Lexicon.md.

Every event the backend indexes passes through parse_event here: records
from Jetstream (ingest/processor.py), events imported from iCal feeds
(ingest/ical.py) and the sample data (seed.py).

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

from typing import Any

from atproto_ids import EVENT_NSID
from models import EventRecord

from .common import InvalidRecord, load_lexicon, record_schema
from .extra_rules import (
    check_event_coordinates,
    check_event_ends_after_it_starts,
)
from .record_validator import RecordValidator

LEXICON = load_lexicon(EVENT_NSID)

_EVENT_PROPERTIES = record_schema(LEXICON)["properties"]
_LOCATION_PROPERTIES = LEXICON["defs"]["location"]["properties"]

# Limits that code outside this module needs (e.g. to shorten text imported
# from calendar feeds so it fits), read from the lexicon like the others.
MAX_NAME_GRAPHEMES: int = _EVENT_PROPERTIES["name"]["maxGraphemes"]
MAX_DESCRIPTION_GRAPHEMES: int = _EVENT_PROPERTIES["description"][
    "maxGraphemes"
]
MAX_LOCATION_NAME_GRAPHEMES: int = _LOCATION_PROPERTIES["name"]["maxGraphemes"]
MAX_TAGS: int = _EVENT_PROPERTIES["tags"]["maxLength"]
MAX_TAG_GRAPHEMES: int = _EVENT_PROPERTIES["tags"]["items"]["maxGraphemes"]

EVENT_VALIDATOR = RecordValidator(
    LEXICON,
    (check_event_ends_after_it_starts, check_event_coordinates),
)


class InvalidEventRecord(InvalidRecord):
    """
    An event record that breaks the lexicon.

    :ivar problems: one readable message per broken rule.
    """


def validate_event(record: Any) -> list[str]:
    """
    Check an app.communitymap.event record.

    Fields that aren't in the lexicon are ignored, because the lexicon
    evolution rules let future versions add new optional fields.

    :param record: the event as a dict (e.g. parsed JSON read from the
        host's account server, their PDS).
    :returns: A list of error messages. An empty list means the record is
        valid. Each message starts with the field it is about, for example
        "name must be at most 100 characters".
    """
    return EVENT_VALIDATOR.validate(record)


def parse_event(record: Any) -> EventRecord:
    """
    Check an event record against the lexicon and return its typed model.

    :param record: the record's JSON (untrusted), e.g. from a host's PDS.
    :returns: the record as an EventRecord.
    :raises InvalidEventRecord: listing every broken rule.
    """
    return EVENT_VALIDATOR.parse(record, EventRecord, InvalidEventRecord)
