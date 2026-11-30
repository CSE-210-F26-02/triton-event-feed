"""
Run every shared fixture in fixtures/event/ through validate_event.

The frontend's Vitest suite runs the same files, so both validators must
agree on what a valid event is.
"""

import json
from pathlib import Path

import pytest

from atproto_ids import EVENT_NSID
from lexicon import InvalidEventRecord, parse_event, validate_event
from lexicon.common import count_graphemes, lexicon_path
from models import EventRecord

# backend/tests/test_event_lexicon.py -> parents[2] is the repo root.
FIXTURES_DIR = Path(__file__).resolve().parents[2] / "fixtures" / "event"


def load_fixtures(folder):
    """
    Return a pytest.param per .json file in fixtures/event/<folder>/.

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


VALID = load_fixtures("valid")
INVALID = load_fixtures("invalid")


def test_fixtures_were_found():
    """
    Guard against a wrong path silently running zero fixture tests.
    """
    assert VALID and INVALID


@pytest.mark.parametrize("fixture", VALID)
def test_valid_fixture(fixture):
    assert validate_event(fixture["record"]) == []


@pytest.mark.parametrize("fixture", INVALID)
def test_invalid_fixture(fixture):
    errors = validate_event(fixture["record"])
    expected = fixture["expectedErrorContains"]
    message = f"expected an error containing {expected!r}, got {errors}"
    assert any(expected in error for error in errors), message


def test_lexicon_path_exists():
    assert lexicon_path(EVENT_NSID).is_file()


def test_graphemes_count_emoji_as_one():
    # A family emoji is several code points but one visible character.
    assert count_graphemes("👨‍👩‍👧") == 1
    assert count_graphemes("café") == 4


def test_group_error_messages_name_the_strongref_fields():
    """
    The group messages tell the user which strongRef fields are wrong.
    """
    record = json.loads(
        (FIXTURES_DIR / "valid" / "full.json").read_text(encoding="utf-8")
    )["record"]
    assert validate_event({**record, "group": "Triton Eats"}) == [
        "group must be an object with uri and cid"
    ]
    bad_group = {"uri": "https://example.com", "cid": ""}
    assert validate_event({**record, "group": bad_group}) == [
        'group.uri must be a string starting with "at://"',
        "group.cid must be a non-empty string",
    ]


@pytest.mark.parametrize("fixture", VALID)
def test_parse_event_returns_the_typed_record(fixture):
    record = parse_event(fixture["record"])
    assert isinstance(record, EventRecord)
    assert record.name == fixture["record"]["name"]


@pytest.mark.parametrize("fixture", INVALID)
def test_parse_event_refuses_what_the_lexicon_refuses(fixture):
    with pytest.raises(InvalidEventRecord) as refusal:
        parse_event(fixture["record"])
    assert any(
        fixture["expectedErrorContains"] in problem
        for problem in refusal.value.problems
    )
