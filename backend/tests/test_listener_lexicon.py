"""
Tests for the listener record validator (lexicon/listener.py):
validate_listener and parse_listener.

Runs every shared fixture in fixtures/listener/ (repo root); the frontend's
tests run the same files, so both sides agree on what a valid hashtag is.
"""

import json
from pathlib import Path

import pytest

from atproto_ids import LISTENER_NSID
from lexicon import (
    InvalidListenerRecord,
    InvalidRecord,
    parse_listener,
    validate_listener,
)
from lexicon.common import load_lexicon
from lexicon.listener import MAX_HASHTAG_BYTES

# backend/tests/test_listener_lexicon.py -> parents[2] is the repo root.
REPO_ROOT = Path(__file__).resolve().parents[2]
FIXTURES_DIR = REPO_ROOT / "fixtures" / "listener"

EVENT_URI = (
    "at://did:plc:7iza6de2dwap2sbkpav7c6c6/app.communitymap.event/3lbxq7k2"
)


def load_fixtures(folder):
    """
    Return a pytest.param per .json file in fixtures/listener/<folder>/.

    :param folder: "valid" or "invalid".
    :returns: one param per fixture, named after its file.
    """
    files = sorted((FIXTURES_DIR / folder).glob("*.json"))
    return [
        pytest.param(
            json.loads(fixture_file.read_text(encoding="utf-8")),
            id=fixture_file.name,
        )
        for fixture_file in files
    ]


def make_record(**overrides):
    """
    Build a valid listener record, with fields replaced by overrides.

    :param overrides: field values to replace.
    :returns: the record.
    """
    record = {
        "$type": LISTENER_NSID,
        "subject": EVENT_URI,
        "hashtag": "taconight",
        "createdAt": "2026-11-26T18:00:00.000Z",
    }
    record.update(overrides)
    return record


VALID = load_fixtures("valid")
INVALID = load_fixtures("invalid")


def test_fixtures_were_found():
    """
    Guard against a wrong path silently running zero fixture tests.
    """
    assert VALID and INVALID


@pytest.mark.parametrize("fixture", VALID)
def test_valid_fixture(fixture):
    assert validate_listener(fixture["record"]) == []


@pytest.mark.parametrize("fixture", INVALID)
def test_invalid_fixture(fixture):
    errors = validate_listener(fixture["record"])
    expected = fixture["expectedErrorContains"]
    message = f"expected an error containing {expected!r}, got {errors}"
    assert any(expected in error for error in errors), message


def test_hashtag_limit_is_read_from_the_lexicon():
    lexicon = load_lexicon(LISTENER_NSID)
    properties = lexicon["defs"]["main"]["record"]["properties"]
    assert MAX_HASHTAG_BYTES == properties["hashtag"]["maxLength"]


def test_hashtag_limit_counts_bytes_not_characters():
    # 33 "é" are well under the limit in characters but over it in bytes:
    # the case the old character-based check let through.
    multibyte_hashtag = "é" * (MAX_HASHTAG_BYTES // 2 + 1)
    assert len(multibyte_hashtag) < MAX_HASHTAG_BYTES
    errors = validate_listener(make_record(hashtag=multibyte_hashtag))
    assert errors == [f"hashtag must be at most {MAX_HASHTAG_BYTES} bytes"]


def test_record_must_be_an_object():
    assert validate_listener(["not", "a", "dict"]) == [
        "record must be an object"
    ]


def test_wrong_type_is_reported():
    errors = validate_listener(make_record(**{"$type": "app.example.other"}))
    assert errors == [f'$type must be "{LISTENER_NSID}"']


def test_every_missing_field_is_reported():
    errors = validate_listener({"$type": LISTENER_NSID})
    assert errors == [
        "subject is required",
        "hashtag is required",
        "createdAt is required",
    ]


@pytest.mark.parametrize("hashtag", ["#", "  ", "##  "])
def test_hashtag_that_normalizes_to_nothing_is_refused(hashtag):
    errors = validate_listener(make_record(hashtag=hashtag))
    assert any("hashtag" in error for error in errors)


@pytest.mark.parametrize("subject", [None, 5, "", "https://example.com"])
def test_subject_must_be_a_record_address(subject):
    errors = validate_listener(make_record(subject=subject))
    assert errors == ['subject must be a string starting with "at://"']


@pytest.mark.parametrize(
    "subject",
    [
        "at://did:plc:abc/app.communitymap.event",
        "at://did:plc:abc/app.communitymap.group/3lbxq7k2",
    ],
)
def test_subject_must_be_an_event_record_address(subject):
    errors = validate_listener(make_record(subject=subject))
    assert errors == [
        "subject must be the AT URI of an app.communitymap.event record"
    ]


def test_parse_listener_returns_the_normalized_model():
    listener = parse_listener(make_record(hashtag=" #TacoNight"))
    assert listener.subject == EVENT_URI
    assert listener.hashtag == "taconight"


def test_parse_listener_raises_with_every_problem():
    with pytest.raises(InvalidListenerRecord) as refusal:
        parse_listener({"$type": LISTENER_NSID, "hashtag": "a" * 65})
    assert isinstance(refusal.value, InvalidRecord)
    assert "subject is required" in refusal.value.problems
    assert any("bytes" in problem for problem in refusal.value.problems)
