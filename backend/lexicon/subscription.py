"""
Validator for app.communitymap.subscription records.

A subscription record means "notify me when this event changes". Like
every AT Protocol record it is saved in its creator's own account (on their
"PDS", the server that stores their account), not in our database, and it is
public. Its schema ("lexicon") lives in
lexicons/app/communitymap/subscription.json at the repo root.

The record points at the event it follows with a "strongRef",
{"uri": "at://...", "cid": "..."}: the event record's address on the
network (AT URI) and a fingerprint (CID) of the version that was followed.
schema_checker.py applies the lexicon's rules (the strongRef's own lexicon
is in lexicon/standard/), and extra_rules.py adds the one it cannot
express: the URI is an event's. The indexer (ingest/processor.py) runs this
validator on every subscription record it receives, so the backend knows
who to notify when an event changes. (Terms:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md)

The frontend has its own validator
(frontend/src/lexicon/validateSubscription.js). Both are tested against the
same example records in fixtures/subscription/, which keeps them in agreement.

Example:
    >>> from lexicon import validate_subscription
    >>> validate_subscription({"$type": "app.communitymap.subscription"})
    ['subject is required', 'createdAt is required']
"""

from typing import Any

from atproto_ids import SUBSCRIPTION_NSID
from models import SubscriptionRecord

from .common import InvalidRecord, load_lexicon
from .extra_rules import check_subscription_subject_is_an_event
from .record_validator import RecordValidator

LEXICON = load_lexicon(SUBSCRIPTION_NSID)

SUBSCRIPTION_VALIDATOR = RecordValidator(
    LEXICON, (check_subscription_subject_is_an_event,)
)


class InvalidSubscriptionRecord(InvalidRecord):
    """
    A subscription record that breaks the lexicon.

    :ivar problems: one readable message per broken rule.
    """


def validate_subscription(record: Any) -> list[str]:
    """
    Check an app.communitymap.subscription record.

    Fields that aren't in the lexicon are ignored, because the lexicon
    evolution rules let future versions add new optional fields.

    :param record: the subscription as a dict (e.g. parsed JSON read from
        the subscriber's account server, their PDS).
    :returns: A list of error messages. An empty list means the record is
        valid. Each message starts with the field it is about, for example
        "subject.cid is required".
    """
    return SUBSCRIPTION_VALIDATOR.validate(record)


def parse_subscription(record: Any) -> SubscriptionRecord:
    """
    Check a subscription record against the lexicon and return its model.

    :param record: the record's JSON (untrusted), e.g. from the subscriber's
        PDS by way of Jetstream.
    :returns: the record as a SubscriptionRecord.
    :raises InvalidSubscriptionRecord: listing every broken rule.
    """
    return SUBSCRIPTION_VALIDATOR.parse(
        record, SubscriptionRecord, InvalidSubscriptionRecord
    )
