"""
Validator for app.communitymap.listener records.

A listener record is a host saying "when I post on Bluesky with #hashtag,
attach the post to my event at `subject`". Like every AT Protocol record it
lives in the host's own account (their PDS), whose server does not know our
schema, so it can arrive with any content. Its schema ("lexicon") lives in
lexicons/app/communitymap/listener.json; this module reads its limits from
there, so they are never copied into Python. (Terms:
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

from pydantic import ValidationError

from atproto_ids import EVENT_NSID, LISTENER_NSID, parse_at_uri
from models import ListenerRecord, normalize_tag

from .common import (
    InvalidRecord,
    check_datetime,
    check_string,
    load_lexicon,
    record_schema,
)

LEXICON = load_lexicon(LISTENER_NSID)

_RECORD = record_schema(LEXICON)
LISTENER_PROPS: dict[str, dict] = _RECORD["properties"]
LISTENER_REQUIRED: list[str] = _RECORD["required"]
# Longest hashtag, in UTF-8 bytes, as the lexicon states it.
MAX_HASHTAG_BYTES: int = LISTENER_PROPS["hashtag"]["maxLength"]


class InvalidListenerRecord(InvalidRecord):
    """
    A listener record that breaks the lexicon.

    :ivar problems: one readable message per broken rule.
    """


def _check_subject(subject: Any) -> list[str]:
    """
    Check that subject is the address (AT URI) of an event record.

    Who owns that event is not checked here: that needs the record's
    author, which the indexer (ingest/processor.py) knows.

    :param subject: the subject's value (untrusted).
    :returns: one message per problem (empty when it is fine).
    """
    subject_address = parse_at_uri(subject)
    if subject_address is None:
        return ["subject must be the AT URI of a record"]
    if subject_address.collection != EVENT_NSID:
        return [f"subject must point at an {EVENT_NSID} record"]
    return []


def _check_hashtag(hashtag: Any) -> list[str]:
    """
    Check the hashtag: a string within the lexicon's byte limit that is
    still a tag once normalized (so "#" alone is refused).

    :param hashtag: the hashtag's value (untrusted).
    :returns: one message per problem (empty when it is fine).
    """
    errors = check_string(hashtag, "hashtag", LISTENER_PROPS["hashtag"])
    if not errors and not normalize_tag(hashtag):
        errors.append("hashtag must contain more than '#' and spaces")
    return errors


def validate_listener(record: Any) -> list[str]:
    """
    Check an app.communitymap.listener record.

    :param record: the listener as a dict (untrusted).
    :returns: A list of error messages; empty means the record is valid.
        Each message starts with the field it is about.

    Fields that aren't in the lexicon are ignored, because the lexicon
    evolution rules let future versions add new optional fields.
    """
    if not isinstance(record, dict):
        return ["record must be an object"]

    errors = []
    if record.get("$type") != LISTENER_NSID:
        errors.append(f'$type must be "{LISTENER_NSID}"')
    for field in LISTENER_REQUIRED:
        if field not in record:
            errors.append(f"{field} is required")

    if "subject" in record:
        errors += _check_subject(record["subject"])
    if "hashtag" in record:
        errors += _check_hashtag(record["hashtag"])
    if "createdAt" in record:
        errors += check_datetime(record["createdAt"], "createdAt")
    return errors


def parse_listener(record: Any) -> ListenerRecord:
    """
    Check a listener record against the lexicon and return its typed model
    (with its hashtag normalized, e.g. "#Food" becomes "food").

    :param record: the record's JSON (untrusted), e.g. from a host's PDS.
    :returns: the record as a ListenerRecord.
    :raises InvalidListenerRecord: listing every broken rule.
    """
    problems = validate_listener(record)
    if problems:
        raise InvalidListenerRecord(problems)
    try:
        return ListenerRecord.model_validate(record)
    except ValidationError as error:  # a shape validate_listener let through
        raise InvalidListenerRecord([str(error)]) from error
