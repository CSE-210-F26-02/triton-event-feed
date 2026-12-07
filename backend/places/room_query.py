"""
Room numbers in a place search: what a host types for a classroom is a
building and a room ("WLH 2005", "Center Hall 101", "pcynh b210"). This
splits the two, so the building can be searched for and the room put back
on each suggestion ("Warren Lecture Hall 2005").

Pure functions over text; the search itself is places/campus_place_search.py.
"""

from __future__ import annotations

from dataclasses import dataclass

# The longest room number taken as one (UCSD's have up to 5 characters,
# e.g. "1202A"); a longer last word is part of a place's name.
MAX_ROOM_NUMBER_LENGTH = 8
# Characters a room number may have besides letters and digits ("B-210").
ROOM_NUMBER_SEPARATORS = frozenset("-")
# Between the words of a search, and between a building's name and its room.
WORD_SEPARATOR = " "
# A room is typed after a building, so a search with a room has two words
# or more ("WLH 2005"); a lone "2005" is a place name.
MIN_WORDS_WITH_ROOM = 2


@dataclass(frozen=True)
class RoomQuery:
    """
    A place search split into the building and the room typed after it.

    :ivar building_text: what names the building, e.g. "WLH" or
        "Center Hall"; the whole search when no room was typed.
    :ivar room_number: the room, upper case, e.g. "2005" or "B210"; None
        when none was typed.
    """

    building_text: str
    room_number: str | None


def is_room_number(word: str) -> bool:
    """
    Whether a word reads as a room number: short, with a digit, and only
    letters, digits and "-" (e.g. "2005", "B210", "1202A"; not "Hall").

    :param word: one word of the search.
    :returns: True when it is a room number.
    """
    return (
        0 < len(word) <= MAX_ROOM_NUMBER_LENGTH
        and word.isascii()
        and any(character.isdigit() for character in word)
        and all(
            character.isalnum() or character in ROOM_NUMBER_SEPARATORS
            for character in word
        )
    )


def parse_room_query(query: str) -> RoomQuery:
    """
    Split a place search into its building and its room: the last word is
    the room when it reads as a room number and comes after a building.

    :param query: what the host typed, e.g. "  wlh 2005 ".
    :returns: e.g. RoomQuery("wlh", "2005"); for "Price Center",
        RoomQuery("Price Center", None).
    """
    words = query.split()
    if len(words) < MIN_WORDS_WITH_ROOM or not is_room_number(words[-1]):
        return RoomQuery(
            building_text=WORD_SEPARATOR.join(words), room_number=None
        )
    return RoomQuery(
        building_text=WORD_SEPARATOR.join(words[:-1]),
        room_number=words[-1].upper(),
    )


def name_with_room(name: str, room_number: str | None) -> str:
    """
    A place's name with the room typed after it.

    :param name: the place's name, e.g. "Warren Lecture Hall".
    :param room_number: the room, or None.
    :returns: e.g. "Warren Lecture Hall 2005"; the name alone without a room.
    """
    if room_number is None:
        return name
    return f"{name}{WORD_SEPARATOR}{room_number}"
