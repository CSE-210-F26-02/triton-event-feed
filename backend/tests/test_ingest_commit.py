"""
Tests for parsing one Jetstream message into a Commit (ingest/commit.py).
"""

from typing import Any

import pytest

from atproto_ids import EVENT_NSID
from ingest.commit import Commit, CommitOperation, parse_commit

AUTHOR_DID = "did:plc:host"
EVENT_RECORD = {"name": "Taco Night"}


def jetstream_message(**commit_overrides: Any) -> dict[str, Any]:
    """
    Build a valid Jetstream commit message, with optional field overrides.

    :param commit_overrides: fields of the "commit" body to replace.
    :returns: the message.
    """
    commit_body = {
        "operation": "create",
        "collection": EVENT_NSID,
        "rkey": "ev1",
        "cid": "bafy-cid",
        "record": EVENT_RECORD,
    }
    commit_body.update(commit_overrides)
    return {"did": AUTHOR_DID, "kind": "commit", "commit": commit_body}


def test_parses_a_complete_commit():
    commit = parse_commit(jetstream_message())
    assert commit == Commit(
        AUTHOR_DID,
        CommitOperation.CREATE,
        EVENT_NSID,
        "ev1",
        "bafy-cid",
        EVENT_RECORD,
    )
    assert commit is not None
    assert commit.uri == f"at://{AUTHOR_DID}/{EVENT_NSID}/ev1"


def test_delete_has_no_cid_or_record():
    commit = parse_commit(
        jetstream_message(operation="delete", cid=None, record=None)
    )
    assert commit is not None
    assert (commit.cid, commit.record) == (None, None)


@pytest.mark.parametrize("operation", list(CommitOperation))
def test_every_known_operation_is_parsed(operation: CommitOperation):
    commit = parse_commit(jetstream_message(operation=operation.value))
    assert commit is not None
    assert commit.operation is operation


def test_non_object_record_becomes_none():
    commit = parse_commit(jetstream_message(record=["not", "a", "dict"]))
    assert commit is not None and commit.record is None


@pytest.mark.parametrize(
    "message",
    [
        {"did": AUTHOR_DID, "kind": "identity", "commit": {}},
        {"did": AUTHOR_DID, "kind": "commit", "commit": "not an object"},
        {"did": AUTHOR_DID, "kind": "commit"},
        {**jetstream_message(), "did": ""},
        {**jetstream_message(), "did": 42},
        jetstream_message(operation=None),
        jetstream_message(operation=""),
        jetstream_message(operation=7),
        jetstream_message(operation="CREATE"),
        jetstream_message(operation="frobnicate"),
        jetstream_message(collection=""),
        jetstream_message(rkey=7),
    ],
)
def test_unusable_messages_are_ignored(message: dict[str, Any]):
    assert parse_commit(message) is None
