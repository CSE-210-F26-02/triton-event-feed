"""
The record rules a lexicon file cannot express.

Background for newcomers: a lexicon can say "endsAt is a datetime" but not
"endsAt is after startsAt", and "lat is a string of at most 16 bytes" but
not "lat is a number between -90 and 90". Those rules live here, one
function per rule. Each takes a record and returns its problems.

RecordValidator (record_validator.py) runs these only on records that
already passed every lexicon rule, so a rule may rely on the lexicon's
shape (required fields present, strings being strings). Each one still
checks types before using a value, so it never crashes on odd input.
"""

import re
from typing import Any

from atproto_ids import EVENT_NSID, parse_at_uri
from models import (
    MAX_LATITUDE,
    MAX_LONGITUDE,
    MIN_LATITUDE,
    MIN_LONGITUDE,
    normalize_tag,
)

from .common import parse_datetime

# A plain decimal number such as "32.8801" or "-117.2375". Stricter than
# float(), which would also accept " 1", "1e2", "nan" or "inf".
_DECIMAL_PATTERN = re.compile(r"^-?\d+(\.\d+)?$")
DECIMAL_EXAMPLE = "32.8801"

# Each coordinate field of an event's location, with its allowed range in
# decimal degrees (defined once, in models.py).
_COORDINATE_RANGES = {
    "lat": (MIN_LATITUDE, MAX_LATITUDE),
    "lng": (MIN_LONGITUDE, MAX_LONGITUDE),
}
LOCATION_FIELD = "location"


def check_event_ends_after_it_starts(record: dict[str, Any]) -> list[str]:
    """
    Check that an event ends after it starts.

    :param record: an event record that passed its lexicon.
    :returns: one message when endsAt is not after startsAt.
    """
    starts_at = parse_datetime(record.get("startsAt"))
    ends_at = parse_datetime(record.get("endsAt"))
    if starts_at and ends_at and ends_at <= starts_at:
        return ["endsAt must be after startsAt"]
    return []


def _check_coordinate(
    coordinate: Any, field_path: str, minimum: float, maximum: float
) -> list[str]:
    """
    Check one coordinate: a decimal-number string within its range.

    :param coordinate: the coordinate's value.
    :param field_path: e.g. "location.lat", used in the message.
    :param minimum: the smallest allowed value, in degrees.
    :param maximum: the largest allowed value, in degrees.
    :returns: one message when it is not a number in range.
    """
    if not isinstance(coordinate, str):
        return []  # the lexicon check already reported it
    if not _DECIMAL_PATTERN.match(coordinate):
        return [
            f'{field_path} must be a decimal number, e.g. "{DECIMAL_EXAMPLE}"'
        ]
    if not minimum <= float(coordinate) <= maximum:
        return [f"{field_path} must be between {minimum} and {maximum}"]
    return []


def check_event_coordinates(record: dict[str, Any]) -> list[str]:
    """
    Check that an event's lat and lng are numbers within range. The
    lexicon stores them as strings, so it cannot say this itself.

    :param record: an event record that passed its lexicon.
    :returns: one message per bad coordinate.
    """
    location = record.get(LOCATION_FIELD)
    if not isinstance(location, dict):
        return []
    problems = []
    for field_name, (minimum, maximum) in _COORDINATE_RANGES.items():
        field_path = f"{LOCATION_FIELD}.{field_name}"
        problems += _check_coordinate(
            location.get(field_name), field_path, minimum, maximum
        )
    return problems


def _check_points_at_an_event(at_uri: Any, field_path: str) -> list[str]:
    """
    Check that an AT URI is the address of an app.communitymap.event
    record (did, collection and record key; the lexicon's at-uri format
    only checks the "at://" scheme).

    :param at_uri: the URI's value.
    :param field_path: e.g. "subject", used in the message.
    :returns: one message when it is not an event record's address.
    """
    record_address = parse_at_uri(at_uri)
    if record_address is None or record_address.collection != EVENT_NSID:
        return [f"{field_path} must be the AT URI of an {EVENT_NSID} record"]
    return []


def check_listener_subject_is_an_event(record: dict[str, Any]) -> list[str]:
    """
    Check that a listener's subject is an event record's address. Who owns
    that event is checked by the indexer, which knows the record's author.

    :param record: a listener record that passed its lexicon.
    :returns: one message when the subject is not an event.
    """
    return _check_points_at_an_event(record.get("subject"), "subject")


def check_listener_hashtag_is_not_blank(record: dict[str, Any]) -> list[str]:
    """
    Check that a listener's hashtag is still a tag once normalized, so "#"
    or spaces alone are refused.

    :param record: a listener record that passed its lexicon.
    :returns: one message when the hashtag normalizes to nothing.
    """
    hashtag = record.get("hashtag")
    if isinstance(hashtag, str) and not normalize_tag(hashtag):
        return ["hashtag must contain more than '#' and spaces"]
    return []


def check_group_name_is_not_blank(record: dict[str, Any]) -> list[str]:
    """
    Check that a group's name has text once trimmed, so a name of only
    spaces (which no list or page could show) is refused.

    :param record: a group record that passed its lexicon.
    :returns: one message when the name is only whitespace.
    """
    name = record.get("name")
    if isinstance(name, str) and not name.strip():
        return ["name must contain more than spaces"]
    return []


def check_subscription_subject_is_an_event(
    record: dict[str, Any],
) -> list[str]:
    """
    Check that a subscription's strongRef points at an event record.

    :param record: a subscription record that passed its lexicon.
    :returns: one message when subject.uri is not an event.
    """
    subject = record.get("subject")
    subject_uri = subject.get("uri") if isinstance(subject, dict) else None
    return _check_points_at_an_event(subject_uri, "subject.uri")
