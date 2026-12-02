"""
Validator for app.communitymap.listener records.

A listener record is a host saying "when I post on Bluesky with #hashtag,
attach the post to my event at `subject`". Like every AT Protocol record it
lives in the host's own account (their PDS), whose server does not know our
schema, so it can arrive with any content. Its schema ("lexicon") lives in
lexicons/app/communitymap/listener.json; schema_checker.py applies its
rules, read from that file, and extra_rules.py adds two it cannot express:
the subject is an event's address, and the hashtag is not blank. (Terms:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md)

The hashtag's maxLength is in UTF-8 bytes, as the lexicon spec defines it,
not in characters: 64 ASCII letters fit, but only 32 "é". The frontend
(frontend/src/records/listenerRecord.js) applies the same limit, read from
the same file.

Example:
    >>> from lexicon import validate_listener
    >>> validate_listener({"$type": "app.communitymap.listener"})
    ['subject is required', 'hashtag is required', 'createdAt is required']
"""

from typing import Any

from atproto_ids import LISTENER_NSID
from models import ListenerRecord

from .common import InvalidRecord, load_lexicon, record_schema
from .extra_rules import (
    check_listener_hashtag_is_not_blank,
    check_listener_subject_is_an_event,
)
from .record_validator import RecordValidator

LEXICON = load_lexicon(LISTENER_NSID)

# Longest hashtag, in UTF-8 bytes, as the lexicon states it.
MAX_HASHTAG_BYTES: int = record_schema(LEXICON)["properties"]["hashtag"][
    "maxLength"
]

LISTENER_VALIDATOR = RecordValidator(
    LEXICON,
    (check_listener_subject_is_an_event, check_listener_hashtag_is_not_blank),
)


class InvalidListenerRecord(InvalidRecord):
    """
    A listener record that breaks the lexicon.

    :ivar problems: one readable message per broken rule.
    """


def validate_listener(record: Any) -> list[str]:
    """
    Check an app.communitymap.listener record.

    Fields that aren't in the lexicon are ignored, because the lexicon
    evolution rules let future versions add new optional fields.

    :param record: the listener as a dict (untrusted).
    :returns: A list of error messages; empty means the record is valid.
        Each message starts with the field it is about.
    """
    return LISTENER_VALIDATOR.validate(record)


def parse_listener(record: Any) -> ListenerRecord:
    """
    Check a listener record against the lexicon and return its typed model
    (with its hashtag normalized, e.g. "#Food" becomes "food").

    :param record: the record's JSON (untrusted), e.g. from a host's PDS.
    :returns: the record as a ListenerRecord.
    :raises InvalidListenerRecord: listing every broken rule.
    """
    return LISTENER_VALIDATOR.parse(
        record, ListenerRecord, InvalidListenerRecord
    )
