"""
Tests for store/sqlite/campus_buildings.py: storing campus buildings and
finding them by code or name inside a deployment's area.
"""

import sqlite3
from collections.abc import Iterator

import pytest

from models import BoundingBox, CampusBuilding
from store.sqlite.campus_buildings import SqliteCampusBuildingDirectory
from store.sqlite.store import open_upgraded_database

UCSD_BOUNDS = BoundingBox(
    west=-117.25, south=32.86, east=-117.215, north=32.895
)
FIND_LIMIT = 10


def ucsd_building(code: str, name: str) -> CampusBuilding:
    """
    A building on the UC San Diego campus (inside UCSD_BOUNDS).

    :param code: its code, e.g. "WLH".
    :param name: its name, e.g. "Warren Lecture Hall".
    :returns: the building.
    """
    return CampusBuilding(
        campus="ucsd", code=code, name=name, lat=32.88, lng=-117.237
    )


CENTER_HALL = ucsd_building("CENTR", "Center Hall")
MANDEVILLE_CENTER = ucsd_building("MANDE", "Mandeville Center")
PRICE_CENTER_WEST = ucsd_building("PRICE", "Price Center West")
WARREN_LECTURE_HALL = ucsd_building("WLH", "Warren Lecture Hall")
# A building of another campus, outside UCSD_BOUNDS, with a code UCSD
# also could use.
UCI_CENTER = CampusBuilding(
    campus="uci", code="CENTR", name="Student Center", lat=33.65, lng=-117.84
)


@pytest.fixture
def directory() -> Iterator[SqliteCampusBuildingDirectory]:
    """
    The role on its own, holding the sample buildings.

    :yields: the directory, closed after the test.
    """
    database = open_upgraded_database(":memory:")
    role = SqliteCampusBuildingDirectory(database)
    role.replace_campus_buildings(
        [
            CENTER_HALL,
            MANDEVILLE_CENTER,
            PRICE_CENTER_WEST,
            WARREN_LECTURE_HALL,
            UCI_CENTER,
        ]
    )
    yield role
    database.close()


def find_names(
    directory: SqliteCampusBuildingDirectory,
    typed_text: str,
    limit: int = FIND_LIMIT,
) -> list[str]:
    """
    The names of the UCSD buildings found for what was typed.

    :param directory: the directory.
    :param typed_text: what was typed.
    :param limit: the most buildings to find.
    :returns: the names, best match first.
    """
    return [
        building.name
        for building in directory.find_campus_buildings(
            typed_text, UCSD_BOUNDS, limit
        )
    ]


def test_finds_a_building_by_its_code_in_any_case(directory):
    assert directory.find_campus_buildings(" wlh ", UCSD_BOUNDS, 1) == [
        WARREN_LECTURE_HALL
    ]


def test_puts_the_exact_code_first_then_code_prefixes_then_names(directory):
    assert find_names(directory, "price") == ["Price Center West"]
    assert find_names(directory, "cent") == [
        "Center Hall",
        "Mandeville Center",
        "Price Center West",
    ]


def test_finds_nothing_for_blank_text_or_a_limit_below_one(directory):
    assert find_names(directory, "   ") == []
    assert find_names(directory, "center", limit=0) == []
    assert find_names(directory, "center", limit=1) == ["Center Hall"]


def test_treats_like_wildcards_as_plain_text(directory):
    assert find_names(directory, "%") == []
    assert find_names(directory, "_") == []


def test_offers_only_buildings_inside_the_area(directory):
    assert "Student Center" not in find_names(directory, "center")


def test_replacing_drops_the_old_buildings(directory):
    directory.replace_campus_buildings([CENTER_HALL])
    assert find_names(directory, "wlh") == []
    assert find_names(directory, "centr") == ["Center Hall"]


def test_a_code_listed_twice_by_one_campus_replaces_nothing(directory):
    with pytest.raises(sqlite3.IntegrityError):
        directory.replace_campus_buildings([CENTER_HALL, CENTER_HALL])
    assert find_names(directory, "wlh") == ["Warren Lecture Hall"]
