"""
AT Protocol identifiers: record type names (NSIDs), account ids (DIDs) and
record addresses (AT URIs). The one place their syntax is written down.

Background for newcomers (docs/projects/triton-event-feed/
AT_PROTOCOL_GLOSSARY.md): every account has a permanent id, its DID
("did:plc:ab12cd"). Every record an account stores has a type, named by an
NSID ("app.communitymap.event"), and an address, its AT URI:
at://<account DID>/<record type NSID>/<record key>.

models.py holds the data models built from these ids; this module only knows
how the ids themselves are spelled.
"""

from __future__ import annotations

import re
from typing import NamedTuple

# Record type names (NSIDs). Every record says which type it is, the way a
# file extension does, and Jetstream filters by these names.
EVENT_NSID = "app.communitymap.event"
LISTENER_NSID = "app.communitymap.listener"
SUBSCRIPTION_NSID = "app.communitymap.subscription"
# A named collection of events, such as a campus club (#17); an event's
# group field points at one of these records.
GROUP_NSID = "app.communitymap.group"
POST_NSID = "app.bsky.feed.post"

# An account's permanent id (DID), e.g. "did:plc:ab12cd". Syntax and length
# limit from the AT Protocol DID spec (https://atproto.com/specs/did).
DID_PATTERN = r"^did:[a-z]+:[a-zA-Z0-9._:%-]*[a-zA-Z0-9._-]$"
MAX_DID_LENGTH = 2048
_DID_RE = re.compile(DID_PATTERN)

# Every record address starts with this scheme.
AT_URI_SCHEME = "at://"
# Separator between an AT URI's parts.
AT_URI_PATH_SEPARATOR = "/"
# at://<account DID>/<record type NSID>/<record key>, nothing after the key.
_RECORD_URI_RE = re.compile(r"^at://([^/]+)/([^/]+)/([^/?#]+)$")


class AtUri(NamedTuple):
    """
    The three parts of a record's address (AT URI).

    :ivar did: the account that stores the record.
    :ivar collection: the record's type (NSID).
    :ivar record_key: the record's key within that account and type.
    """

    did: str
    collection: str
    record_key: str


def is_valid_did(value: object) -> bool:
    """
    Tell whether a value is a well-formed DID within the spec's length limit.

    :param value: the untrusted value to check (any type).
    :returns: True when it is a string shaped like "did:<method>:<id>".
    """
    return (
        isinstance(value, str)
        and len(value) <= MAX_DID_LENGTH
        and _DID_RE.match(value) is not None
    )


def build_at_uri(did: str, collection: str, record_key: str) -> str:
    """
    Build a record's address from its three parts.

    :param did: the account that stores the record, e.g. "did:plc:ab12cd".
    :param collection: the record's type (NSID), e.g. EVENT_NSID.
    :param record_key: the record's key, e.g. "3kxyz".
    :returns: e.g. "at://did:plc:ab12cd/app.communitymap.event/3kxyz".
    """
    return AT_URI_PATH_SEPARATOR.join(
        (f"{AT_URI_SCHEME}{did}", collection, record_key)
    )


def parse_at_uri(value: object) -> AtUri | None:
    """
    Split a record's address into its three parts.

    :param value: the untrusted value to parse (any type).
    :returns: the parts, or None when the value is not a record's AT URI
        (wrong type, wrong scheme, or not exactly did/collection/key).
    """
    if not isinstance(value, str):
        return None
    match = _RECORD_URI_RE.match(value)
    if match is None:
        return None
    did, collection, record_key = match.groups()
    return AtUri(did=did, collection=collection, record_key=record_key)


def is_own_group(group_uri: object, author_did: str) -> bool:
    """
    Check that a group link points at a group record of the given account.

    Only a group's creator may add events to it, so an event's group must be
    at://<the event author's DID>/app.communitymap.group/<key>.

    :param group_uri: the event's group AT URI (untrusted, any type).
    :param author_did: the DID of the event's author.
    :returns: True when the group record belongs to author_did.
    """
    group_address = parse_at_uri(group_uri)
    return (
        group_address is not None
        and group_address.did == author_did
        and group_address.collection == GROUP_NSID
    )


def record_key_of(at_uri: str) -> str:
    """
    Return the last part of an AT URI, its record key.

    :param at_uri: e.g. "at://did:plc:acm/app.communitymap.group/acm".
    :returns: e.g. "acm" (the whole string when it has no "/").
    """
    return at_uri.rsplit(AT_URI_PATH_SEPARATOR, 1)[-1]
