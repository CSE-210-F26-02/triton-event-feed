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

Layout: schema_checker.py applies a lexicon file's rules by walking its
JSON; extra_rules.py holds the rules a lexicon cannot express;
record_validator.py runs both for one record type; event.py, group.py,
listener.py and subscription.py only pick the lexicon and extra rules.
common.py says why no library is used.
"""

from .common import InvalidRecord
from .event import InvalidEventRecord, parse_event, validate_event
from .group import InvalidGroupRecord, parse_group, validate_group
from .listener import InvalidListenerRecord, parse_listener, validate_listener
from .subscription import (
    InvalidSubscriptionRecord,
    parse_subscription,
    validate_subscription,
)

__all__ = [
    "InvalidEventRecord",
    "InvalidGroupRecord",
    "InvalidListenerRecord",
    "InvalidRecord",
    "InvalidSubscriptionRecord",
    "parse_event",
    "parse_group",
    "parse_listener",
    "parse_subscription",
    "validate_event",
    "validate_group",
    "validate_listener",
    "validate_subscription",
]
