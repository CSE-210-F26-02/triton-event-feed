"""
Tests for the AT Protocol identifier helpers (atproto_ids.py).
"""

import pytest

from atproto_ids import (
    EVENT_NSID,
    MAX_DID_LENGTH,
    AtUri,
    build_at_uri,
    is_valid_did,
    parse_at_uri,
    record_key_of,
)

EVENT_URI = f"at://did:plc:host/{EVENT_NSID}/3kevent"


@pytest.mark.parametrize(
    "did",
    ["did:plc:ab12cd", "did:web:example.com", "did:web:localhost%3A8000"],
)
def test_is_valid_did_accepts_well_formed_dids(did):
    assert is_valid_did(did)


@pytest.mark.parametrize(
    "value",
    [
        "",
        "plc:ab12cd",
        "did:PLC:ab12cd",
        "did:plc:",
        "did:plc:ends-with-colon:",
        None,
        42,
        ["did:plc:ab12cd"],
    ],
)
def test_is_valid_did_rejects_malformed_values(value):
    assert not is_valid_did(value)


def test_is_valid_did_enforces_the_spec_length_limit():
    prefix = "did:plc:"
    longest = prefix + "a" * (MAX_DID_LENGTH - len(prefix))
    assert is_valid_did(longest)
    assert not is_valid_did(longest + "a")


def test_build_at_uri_joins_the_three_parts():
    assert build_at_uri("did:plc:host", EVENT_NSID, "3kevent") == EVENT_URI


def test_parse_at_uri_splits_a_record_address():
    assert parse_at_uri(EVENT_URI) == AtUri(
        did="did:plc:host", collection=EVENT_NSID, record_key="3kevent"
    )


def test_parse_at_uri_round_trips_build_at_uri():
    parts = parse_at_uri(EVENT_URI)
    assert parts is not None
    assert build_at_uri(*parts) == EVENT_URI


@pytest.mark.parametrize(
    "value",
    [
        None,
        123,
        "",
        "https://did:plc:host/app.communitymap.event/3k",
        "at://did:plc:host",
        "at://did:plc:host/app.communitymap.event",
        "at://did:plc:host/app.communitymap.event/",
        "at://did:plc:host/app.communitymap.event/3k/extra",
        "at://did:plc:host/app.communitymap.event/3k?query",
        "at://did:plc:host/app.communitymap.event/3k#fragment",
    ],
)
def test_parse_at_uri_rejects_anything_but_a_record_address(value):
    assert parse_at_uri(value) is None


def test_record_key_of_returns_the_last_part():
    assert record_key_of(EVENT_URI) == "3kevent"


def test_record_key_of_a_string_without_separator_is_itself():
    assert record_key_of("acm") == "acm"
