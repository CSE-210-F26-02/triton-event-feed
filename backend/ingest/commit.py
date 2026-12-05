"""
The shape of one record change ("commit") and what consumes it.

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): every user keeps
their own data, as JSON "records", in their own account (a "repository").
Each time someone creates, edits or deletes a record, the network announces
that change, called a "commit". Jetstream (ingest/jetstream.py) delivers
each commit to us as one JSON message; parse_commit turns that untrusted
JSON into a Commit, and a MessageHandler (in production the
CommitProcessor in ingest/processor.py) decides what the change means.

This module has no dependencies on the rest of the backend, so both the
Jetstream client and the dev-only API route can depend on the
MessageHandler interface instead of on the concrete processor.
"""

from __future__ import annotations

from abc import abstractmethod
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Protocol

from atproto_ids import build_at_uri

COMMIT_MESSAGE_KIND = "commit"


class CommitOperation(StrEnum):
    """
    What a commit did to its record, as Jetstream names it.

    A StrEnum member equals its plain string ("create"), so it can be
    compared with, logged and serialised like the raw JSON value.
    """

    CREATE = "create"
    UPDATE = "update"
    DELETE = "delete"


class MessageHandler(Protocol):
    """
    Anything that can apply one Jetstream-shaped message to our index.
    """

    @abstractmethod
    async def handle(self, message: dict[str, Any]) -> None:
        """
        Apply one message; unusable messages must be ignored, not raised.

        :param message: one decoded Jetstream message (untrusted JSON).
        """
        pass


@dataclass(frozen=True)
class Commit:
    """
    One change to one record in one user's account.

    :ivar did: the permanent id of the account that made the change (the
        record's author), e.g. "did:plc:ab12cd".
    :ivar operation: what happened to the record: created, updated or
        deleted.
    :ivar collection: the record type (its NSID), e.g.
        "app.communitymap.event" for an event.
    :ivar rkey: the record key: the record's name within its collection,
        like a file name within a folder.
    :ivar cid: a fingerprint of this version of the record; it changes every
        time the record is edited. None for deletes.
    :ivar record: the record's JSON content, or None for deletes.
    """

    did: str
    operation: CommitOperation
    collection: str
    rkey: str
    cid: str | None
    record: dict[str, Any] | None

    @property
    def uri(self) -> str:
        """
        The record's AT URI: its unique address on the network.

        It has the form at://<author DID>/<record type>/<record key>, and is
        the id an event has everywhere in our index, API and notifications.

        :returns: the AT URI.
        """
        return build_at_uri(self.did, self.collection, self.rkey)


def parse_commit(message: dict[str, Any]) -> Commit | None:
    """
    Pull the record change out of one Jetstream message.

    Jetstream also sends messages that are not record changes (for example
    "an account changed its handle"); those have a "kind" other than "commit"
    and are ignored here, as are commits with an operation we do not know.

    :param message: one decoded Jetstream message (untrusted JSON).
    :returns: The commit, or None if message is not a usable commit.
    """
    body = message.get("commit")
    if message.get("kind") != COMMIT_MESSAGE_KIND or not isinstance(
        body, dict
    ):
        return None
    did = _non_empty_text(message.get("did"))
    operation = _commit_operation(body.get("operation"))
    collection = _non_empty_text(body.get("collection"))
    rkey = _non_empty_text(body.get("rkey"))
    if did is None or operation is None or collection is None or rkey is None:
        return None
    record = body.get("record")
    return Commit(
        did,
        operation,
        collection,
        rkey,
        _non_empty_text(body.get("cid")),
        record if isinstance(record, dict) else None,
    )


def _non_empty_text(value: object) -> str | None:
    """
    Return value when it is a non-empty string, else None.

    :param value: one field of an untrusted Jetstream message.
    :returns: the string, or None for anything else (missing, "", 42, ...).
    """
    return value if isinstance(value, str) and value else None


def _commit_operation(value: object) -> CommitOperation | None:
    """
    Read a commit's operation, accepting only the ones we know.

    :param value: the "operation" field of an untrusted Jetstream message.
    :returns: the operation, or None for anything else (missing, "", 42,
        an operation Jetstream may add in the future, ...).
    """
    if not isinstance(value, str):
        return None
    try:
        return CommitOperation(value)
    except ValueError:
        return None
