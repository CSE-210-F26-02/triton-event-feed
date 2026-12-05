"""
Tests for the rules a lexicon cannot express (lexicon/extra_rules.py) and
for RecordValidator (lexicon/record_validator.py), which runs them only
after the lexicon's own rules passed.
"""

import pytest

from lexicon.common import InvalidRecord
from lexicon.extra_rules import (
    check_event_coordinates,
    check_event_ends_after_it_starts,
    check_group_name_is_not_blank,
    check_listener_hashtag_is_not_blank,
    check_listener_subject_is_an_event,
    check_subscription_subject_is_an_event,
)
from lexicon.record_validator import RecordValidator
from lexicon.schema_checker import UnsupportedLexiconError
from models import ListenerRecord

EVENT_URI = "at://did:plc:abc/app.communitymap.event/3lbxq7k2"
GROUP_URI = "at://did:plc:abc/app.communitymap.group/3lbxq7k2"
NOT_AN_EVENT = "subject must be the AT URI of an app.communitymap.event record"
EXAMPLE_LEXICON = {
    "lexicon": 1,
    "id": "app.example.note",
    "defs": {
        "main": {
            "type": "record",
            "record": {
                "type": "object",
                "required": ["text"],
                "properties": {"text": {"type": "string", "maxLength": 5}},
            },
        }
    },
}


def refuse_shouting(record):
    """
    An example extra rule: the note's text must not be "LOUD".

    :param record: a note that passed its lexicon.
    :returns: one message when the text is "LOUD".
    """
    return ["text must not shout"] if record["text"] == "LOUD" else []


def find_no_lexicon(nsid):
    """
    A lexicon finder that knows no lexicons.

    :param nsid: the lexicon wanted.
    :raises ValueError: always.
    """
    raise ValueError(f"no lexicon file for {nsid}")


NOTE_VALIDATOR = RecordValidator(
    EXAMPLE_LEXICON, (refuse_shouting,), find_no_lexicon
)


@pytest.mark.parametrize(
    ("starts_at", "ends_at", "is_valid"),
    [
        ("2026-12-01T18:00:00Z", "2026-12-01T19:00:00Z", True),
        ("2026-12-01T18:00:00Z", "2026-12-01T18:00:00Z", False),
        ("2026-12-01T18:00:00Z", "2026-12-01T10:00:00-08:00", False),
        ("2026-12-01T18:00:00Z", "2026-12-01T11:00:00-08:00", True),
    ],
)
def test_event_must_end_after_it_starts(starts_at, ends_at, is_valid):
    record = {"startsAt": starts_at, "endsAt": ends_at}
    expected = [] if is_valid else ["endsAt must be after startsAt"]
    assert check_event_ends_after_it_starts(record) == expected


@pytest.mark.parametrize(
    ("lat", "lng", "expected"),
    [
        ("32.8801", "-117.2375", []),
        ("-90", "180", []),
        ("90.0001", "0", ["location.lat must be between -90.0 and 90.0"]),
        ("0", "-180.5", ["location.lng must be between -180.0 and 180.0"]),
        (
            "1e2",
            "0",
            ['location.lat must be a decimal number, e.g. "32.8801"'],
        ),
        (
            "nan",
            "inf",
            [
                'location.lat must be a decimal number, e.g. "32.8801"',
                'location.lng must be a decimal number, e.g. "32.8801"',
            ],
        ),
        (1, None, []),
    ],
)
def test_event_coordinates_are_numbers_in_range(lat, lng, expected):
    record = {"location": {"lat": lat, "lng": lng}}
    assert check_event_coordinates(record) == expected


def test_event_coordinates_skip_a_missing_location():
    assert check_event_coordinates({"location": "here"}) == []


@pytest.mark.parametrize(
    ("subject", "expected"),
    [
        (EVENT_URI, []),
        (GROUP_URI, [NOT_AN_EVENT]),
        ("at://did:plc:abc/app.communitymap.event", [NOT_AN_EVENT]),
        (None, [NOT_AN_EVENT]),
    ],
)
def test_listener_subject_must_be_an_event(subject, expected):
    assert check_listener_subject_is_an_event({"subject": subject}) == expected


@pytest.mark.parametrize(
    ("hashtag", "is_valid"),
    [("#TacoNight", True), ("#", False), ("  ", False), (5, True)],
)
def test_listener_hashtag_must_not_be_blank(hashtag, is_valid):
    expected = (
        [] if is_valid else ["hashtag must contain more than '#' and spaces"]
    )
    assert (
        check_listener_hashtag_is_not_blank({"hashtag": hashtag}) == expected
    )


@pytest.mark.parametrize(
    ("subject", "is_valid"),
    [
        ({"uri": EVENT_URI, "cid": "bafy"}, True),
        ({"uri": GROUP_URI, "cid": "bafy"}, False),
        ("not a strongRef", False),
    ],
)
def test_subscription_subject_must_be_an_event(subject, is_valid):
    expected = (
        []
        if is_valid
        else [
            "subject.uri must be the AT URI of an "
            "app.communitymap.event record"
        ]
    )
    record = {"subject": subject}
    assert check_subscription_subject_is_an_event(record) == expected


def test_record_validator_checks_type_and_lexicon_first():
    assert NOTE_VALIDATOR.validate(["note"]) == ["record must be an object"]
    assert NOTE_VALIDATOR.validate({"text": "LOUD"}) == [
        '$type must be "app.example.note"'
    ]
    assert NOTE_VALIDATOR.validate({"$type": "app.example.note"}) == [
        "text is required"
    ]


def test_record_validator_runs_extra_rules_on_records_that_fit():
    note = {"$type": "app.example.note", "text": "LOUD"}
    assert NOTE_VALIDATOR.validate(note) == ["text must not shout"]
    assert NOTE_VALIDATOR.validate({**note, "text": "quiet"}) == []


def test_record_validator_refuses_an_unsupported_lexicon_at_startup():
    record = EXAMPLE_LEXICON["defs"]["main"]["record"]
    lexicon = {
        **EXAMPLE_LEXICON,
        "defs": {
            "main": {
                "type": "record",
                "record": {
                    **record,
                    "properties": {"count": {"type": "integer"}},
                },
            }
        },
    }
    with pytest.raises(UnsupportedLexiconError):
        RecordValidator(lexicon)


class InvalidNoteRecord(InvalidRecord):
    """
    The error the example note validator raises.

    :ivar problems: one readable message per broken rule.
    """


def test_record_validator_parse_raises_the_given_error_class():
    with pytest.raises(InvalidNoteRecord) as refusal:
        NOTE_VALIDATOR.parse({}, ListenerRecord, InvalidNoteRecord)
    assert "text is required" in refusal.value.problems


def test_record_validator_parse_wraps_model_errors():
    # The note fits its lexicon but is not a ListenerRecord at all, the
    # case of a model stricter than its lexicon.
    note = {"$type": "app.example.note", "text": "hi"}
    with pytest.raises(InvalidNoteRecord) as refusal:
        NOTE_VALIDATOR.parse(note, ListenerRecord, InvalidNoteRecord)
    assert len(refusal.value.problems) == 1


@pytest.mark.parametrize("name", ["", "   ", "\t\n"])
def test_a_blank_group_name_is_refused(name):
    assert check_group_name_is_not_blank({"name": name}) == [
        "name must contain more than spaces"
    ]


@pytest.mark.parametrize("name", ["ACM", "  ACM  ", None, 42])
def test_a_named_group_or_a_name_the_lexicon_already_refused_passes(name):
    # None and 42 are reported by the lexicon check, not by this rule.
    assert check_group_name_is_not_blank({"name": name}) == []
