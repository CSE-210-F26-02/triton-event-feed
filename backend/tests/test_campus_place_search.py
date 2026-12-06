"""
Tests for places/campus_place_search.py: which places the compose form is
offered, from campus building codes and the map search, with room numbers.
"""

from collections.abc import Iterator

import httpx
import pytest

from models import BoundingBox, CampusBuilding
from places.campus_place_search import (
    building_suggestion,
    merge_suggestions,
    same_name_key,
    suggest_campus_places,
    with_room,
)
from places.photon import PlaceSearchError
from places.place_search import MAX_PLACE_SUGGESTIONS, PlaceSuggestion
from store.sqlite import SqliteStore

UCSD_BOUNDS = BoundingBox(
    west=-117.25, south=32.86, east=-117.215, north=32.895
)
WARREN_LECTURE_HALL = CampusBuilding(
    campus="ucsd",
    code="WLH",
    name="Warren Lecture Hall",
    lat=32.880526,
    lng=-117.23439,
)
HUMANITIES_BUILDING = CampusBuilding(
    campus="ucsd",
    code="HSS",
    name="Humanities and Social Sciences",
    lat=32.878248,
    lng=-117.241691,
)
# Map places, as places/place_search.py finds them.
CENTER_HALL_PLACE = PlaceSuggestion(
    name="Center Hall",
    address="Rupertus Lane",
    lat=32.8776707,
    lng=-117.2373006,
    kind="university",
)
HUMANITIES_PLACE = PlaceSuggestion(
    name="Humanities & Social Sciences", lat=32.878248, lng=-117.241691
)


@pytest.fixture
def directory() -> Iterator[SqliteStore]:
    """
    A store holding the two sample buildings.

    :yields: the store, closed after the test.
    """
    store = SqliteStore(":memory:")
    store.replace_campus_buildings([WARREN_LECTURE_HALL, HUMANITIES_BUILDING])
    yield store
    store.close()


class FakeMapSearch:
    """
    A map place search that answers with fixed places (or fails), and
    remembers what it was asked for.

    :ivar places: the places it answers with.
    :ivar error: what it raises instead, if anything.
    :ivar searched_texts: the texts it was asked for, in order.
    """

    def __init__(
        self,
        places: list[PlaceSuggestion],
        error: Exception | None = None,
    ) -> None:
        """
        Set the answer.

        :param places: the places to answer with.
        :param error: raised instead of answering, when given.
        """
        self.places = places
        self.error = error
        self.searched_texts: list[str] = []

    async def __call__(self, text: str) -> list[PlaceSuggestion]:
        """
        Answer one search.

        :param text: what to search for.
        :returns: the places.
        :raises Exception: the error, when one was given.
        """
        self.searched_texts.append(text)
        if self.error is not None:
            raise self.error
        return self.places


async def suggested_names(
    query: str, directory: SqliteStore, search_map: FakeMapSearch
) -> list[str]:
    """
    The names suggested for a query.

    :param query: what the host typed.
    :param directory: the campus buildings.
    :param search_map: the map search.
    :returns: the names, best match first.
    """
    places = await suggest_campus_places(
        query, UCSD_BOUNDS, directory, search_map
    )
    return [place.name for place in places]


async def test_a_code_and_room_name_one_classroom_without_the_map(directory):
    search_map = FakeMapSearch([CENTER_HALL_PLACE])
    places = await suggest_campus_places(
        "wlh 2005", UCSD_BOUNDS, directory, search_map
    )
    assert places == [
        PlaceSuggestion(
            name="Warren Lecture Hall 2005", lat=32.880526, lng=-117.23439
        )
    ]
    assert search_map.searched_texts == []


async def test_a_name_and_room_searches_the_map_for_the_building(directory):
    search_map = FakeMapSearch([CENTER_HALL_PLACE])
    names = await suggested_names("center hall 101", directory, search_map)
    assert names == ["Center Hall 101"]
    assert search_map.searched_texts == ["center hall"]


async def test_buildings_come_first_and_a_place_is_offered_once(directory):
    search_map = FakeMapSearch([HUMANITIES_PLACE, CENTER_HALL_PLACE])
    names = await suggested_names("humanities", directory, search_map)
    assert names == ["Humanities and Social Sciences", "Center Hall"]


async def test_searches_without_a_room_work_as_before(directory):
    search_map = FakeMapSearch([CENTER_HALL_PLACE])
    places = await suggest_campus_places(
        "center hall", UCSD_BOUNDS, directory, search_map
    )
    assert places == [CENTER_HALL_PLACE]


@pytest.mark.parametrize(
    "error",
    [
        httpx.ConnectError("unreachable"),
        PlaceSearchError("place search answered without features"),
    ],
)
async def test_a_failing_map_still_offers_matching_buildings(directory, error):
    names = await suggested_names(
        "warren", directory, FakeMapSearch([], error)
    )
    assert names == ["Warren Lecture Hall"]


async def test_a_failing_map_fails_the_search_when_no_building_matched(
    directory,
):
    with pytest.raises(httpx.ConnectError):
        await suggested_names(
            "rimac", directory, FakeMapSearch([], httpx.ConnectError("x"))
        )


def test_building_and_map_places_carry_the_room():
    assert building_suggestion(WARREN_LECTURE_HALL, None).name == (
        "Warren Lecture Hall"
    )
    roomed_place = with_room(CENTER_HALL_PLACE, "101")
    assert roomed_place.name == "Center Hall 101"
    assert roomed_place.address == CENTER_HALL_PLACE.address
    assert with_room(CENTER_HALL_PLACE, None) is CENTER_HALL_PLACE


def test_names_spelled_alike_are_the_same_place():
    assert same_name_key(" Humanities &  Social Sciences ") == same_name_key(
        "humanities and social sciences"
    )


def test_merging_keeps_the_first_of_each_name_up_to_the_limit():
    many_places = [
        PlaceSuggestion(name=f"Place {number}", lat=32.88, lng=-117.237)
        for number in range(MAX_PLACE_SUGGESTIONS + 2)
    ]
    merged = merge_suggestions([HUMANITIES_PLACE], many_places)
    assert len(merged) == MAX_PLACE_SUGGESTIONS
    assert merged[0] is HUMANITIES_PLACE
