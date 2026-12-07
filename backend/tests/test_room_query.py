"""
Tests for places/room_query.py: splitting a place search into the building
and the room number typed after it.
"""

import pytest

from places.room_query import (
    MAX_ROOM_NUMBER_LENGTH,
    RoomQuery,
    is_room_number,
    name_with_room,
    parse_room_query,
)


@pytest.mark.parametrize("word", ["2005", "101", "B210", "1202A", "b-210"])
def test_room_numbers_have_a_digit(word):
    assert is_room_number(word)


@pytest.mark.parametrize(
    "word",
    [
        "",
        "Hall",
        "AUD",
        "21/22",
        "２００５",
        "1" * (MAX_ROOM_NUMBER_LENGTH + 1),
    ],
)
def test_other_words_are_not_room_numbers(word):
    assert not is_room_number(word)


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("  wlh 2005 ", RoomQuery("wlh", "2005")),
        ("Center Hall 101", RoomQuery("Center Hall", "101")),
        ("pcynh b210", RoomQuery("pcynh", "B210")),
        ("Price   Center", RoomQuery("Price Center", None)),
        ("2005", RoomQuery("2005", None)),
        ("Sixth College", RoomQuery("Sixth College", None)),
        ("", RoomQuery("", None)),
    ],
)
def test_splits_the_room_typed_after_a_building(query, expected):
    assert parse_room_query(query) == expected


def test_puts_the_room_after_the_name():
    assert name_with_room("Warren Lecture Hall", "2005") == (
        "Warren Lecture Hall 2005"
    )
    assert name_with_room("Price Center", None) == "Price Center"
