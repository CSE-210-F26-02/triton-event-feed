"""
Tests for what the record validators share (lexicon/common.py): reading
lexicon files, the AT Protocol datetime format, and string limits.
"""

import json
from datetime import UTC, datetime

import pytest

from atproto_ids import EVENT_NSID, LISTENER_NSID, SUBSCRIPTION_NSID
from lexicon.common import (
    LEXICONS_DIRECTORY,
    InvalidRecord,
    check_datetime,
    check_string,
    lexicon_path,
    load_lexicon,
    parse_datetime,
    utf8_length,
)


@pytest.mark.parametrize(
    "nsid", [EVENT_NSID, LISTENER_NSID, SUBSCRIPTION_NSID]
)
def test_every_record_type_has_its_lexicon_at_the_nested_path(nsid):
    path = lexicon_path(nsid)
    *folders, name = nsid.split(".")
    assert path == LEXICONS_DIRECTORY.joinpath(*folders, f"{name}.json")
    assert load_lexicon(nsid)["id"] == nsid


@pytest.mark.parametrize(
    "nsid", ["", "event", "../etc/passwd", "app/../../x", "app..event", None]
)
def test_lexicon_path_refuses_anything_but_an_nsid(nsid):
    with pytest.raises(ValueError):
        lexicon_path(nsid)


def test_load_lexicon_reads_another_folder(tmp_path):
    lexicon_file = tmp_path / "app" / "example" / "thing.json"
    lexicon_file.parent.mkdir(parents=True)
    lexicon_file.write_text(
        json.dumps({"lexicon": 1, "id": "app.example.thing"})
    )
    lexicon = load_lexicon("app.example.thing", tmp_path)
    assert lexicon["id"] == "app.example.thing"


def test_load_lexicon_refuses_a_misplaced_file(tmp_path):
    lexicon_file = tmp_path / "app" / "example" / "thing.json"
    lexicon_file.parent.mkdir(parents=True)
    lexicon_file.write_text(
        json.dumps({"lexicon": 1, "id": "app.example.other"})
    )
    with pytest.raises(ValueError, match="app.example.other"):
        load_lexicon("app.example.thing", tmp_path)


def test_invalid_record_keeps_every_problem():
    error = InvalidRecord(["a is required", "b must be a string"])
    assert error.problems == ["a is required", "b must be a string"]
    assert str(error) == "a is required; b must be a string"


def test_parse_datetime_accepts_long_fractions():
    assert parse_datetime("2026-12-01T18:00:00.1234567890Z") == datetime(
        2026, 12, 1, 18, 0, 0, 123456, tzinfo=UTC
    )


@pytest.mark.parametrize(
    "value",
    [
        None,
        5,
        "2026-12-01",
        "2026-12-01T18:00:00-00:00",
        "2026-02-30T00:00:00Z",
    ],
)
def test_parse_datetime_refuses_invalid_values(value):
    assert parse_datetime(value) is None


def test_check_datetime_names_the_field():
    assert check_datetime("tomorrow", "createdAt") == [
        "createdAt must be a datetime with a timezone, "
        'e.g. "2026-12-01T18:00:00.000Z"'
    ]
    assert check_datetime("2026-12-01T18:00:00Z", "createdAt") == []


def test_utf8_length_counts_bytes():
    assert utf8_length("abc") == 3
    assert utf8_length("é") == 2
    assert utf8_length("🌮") == 4


def test_check_string_measures_bytes_and_characters_separately():
    rules = {"maxLength": 4, "maxGraphemes": 3}
    assert check_string("abc", "name", rules) == []
    assert check_string("éé", "name", rules) == []
    assert check_string("ééé", "name", rules) == [
        "name must be at most 4 bytes"
    ]
    assert check_string("abcd", "name", {"maxGraphemes": 3}) == [
        "name must be at most 3 characters"
    ]
    assert check_string(7, "name", rules) == ["name must be a string"]
