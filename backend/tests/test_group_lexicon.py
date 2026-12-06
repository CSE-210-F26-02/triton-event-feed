"""
Tests for the group record validator (lexicon/group.py): validate_group
and parse_group.

Runs every shared fixture in fixtures/group/ (repo root); the frontend's
tests run the same files, so both sides agree on what a valid group is.
"""

import json
from pathlib import Path

import pytest

from atproto_ids import GROUP_NSID
from lexicon import (
    InvalidGroupRecord,
    InvalidRecord,
    parse_group,
    validate_group,
)

# backend/tests/test_group_lexicon.py -> parents[2] is the repo root.
REPO_ROOT = Path(__file__).resolve().parents[2]
FIXTURES_DIR = REPO_ROOT / "fixtures" / "group"


def load_fixtures(folder):
    """
    Return a pytest.param per .json file in fixtures/group/<folder>/.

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
    Build a valid group record, with fields replaced by overrides.

    :param overrides: field values to replace.
    :returns: the record.
    """
    record = {
        "$type": GROUP_NSID,
        "name": "UCSD Hiking Club",
        "description": "Weekly hikes around San Diego.",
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
    assert validate_group(fixture["record"]) == []


@pytest.mark.parametrize("fixture", INVALID)
def test_invalid_fixture(fixture):
    errors = validate_group(fixture["record"])
    expected = fixture["expectedErrorContains"]
    message = f"expected an error containing {expected!r}, got {errors}"
    assert any(expected in error for error in errors), message


def test_record_must_be_an_object():
    assert validate_group("UCSD Hiking Club") == ["record must be an object"]


def test_wrong_type_is_reported():
    errors = validate_group(make_record(**{"$type": "app.example.other"}))
    assert errors == [f'$type must be "{GROUP_NSID}"']


def test_every_missing_field_is_reported():
    assert validate_group({"$type": GROUP_NSID}) == [
        "name is required",
        "createdAt is required",
    ]


@pytest.mark.parametrize("name", ["", " ", "\t\n "])
def test_a_blank_name_is_refused(name):
    errors = validate_group(make_record(name=name))
    assert any(error.startswith("name") for error in errors)


def test_name_length_counts_characters_not_bytes():
    # 100 "é" are 200 bytes, still within the name's 1000-byte maxLength:
    # only the 100-character maxGraphemes limit applies to them.
    assert validate_group(make_record(name="é" * 100)) == []
    errors = validate_group(make_record(name="é" * 101))
    assert any("name" in error for error in errors)


def test_parse_group_trims_the_name_and_description():
    group = parse_group(
        make_record(name="  UCSD Hiking Club ", description=" Hikes.\n")
    )
    assert group.name == "UCSD Hiking Club"
    assert group.description == "Hikes."


def test_parse_group_defaults_a_missing_description_to_empty():
    record = make_record()
    del record["description"]
    assert parse_group(record).description == ""


def test_parse_group_raises_with_every_problem():
    with pytest.raises(InvalidGroupRecord) as refusal:
        parse_group({"$type": GROUP_NSID, "name": "a" * 101})
    assert isinstance(refusal.value, InvalidRecord)
    assert "createdAt is required" in refusal.value.problems
    assert any(
        problem.startswith("name") for problem in refusal.value.problems
    )
