"""
Validators for this app's record types.

A "lexicon" is the AT Protocol word for a schema: it lists the fields a kind
of record may have, their types and their size limits (ours are in
lexicons/). The servers that store users' accounts do not check our
lexicons, so anything can arrive in a record; these validators reject what
does not fit. See docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md.

Every record type has the same two functions: validate_<type>(record)
returns a list of problems, and parse_<type>(record) returns the typed model
or raises a subclass of InvalidRecord listing them.
"""

from .common import InvalidRecord
from .event import InvalidEventRecord, parse_event, validate_event
from .listener import InvalidListenerRecord, parse_listener, validate_listener
from .subscription import (
    InvalidSubscriptionRecord,
    parse_subscription,
    validate_subscription,
)

__all__ = [
    "InvalidEventRecord",
    "InvalidListenerRecord",
    "InvalidRecord",
    "InvalidSubscriptionRecord",
    "parse_event",
    "parse_listener",
    "parse_subscription",
    "validate_event",
    "validate_listener",
    "validate_subscription",
]
