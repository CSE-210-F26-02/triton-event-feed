"""
Tests for places/campus_building_lists.py: reading each campus's building
list from the folder CAMPUS_BUILDINGS_DIR names, and loading them into the
store at startup.
"""

import logging
from pathlib import Path

import pytest

from config import DEFAULT_CAMPUS_BUILDINGS_DIR
from models import BoundingBox, CampusBuilding
from places.campus_building_lists import (
    BUILDING_LIST_COLUMNS,
    CampusBuildingListError,
    building_list_files,
    load_campus_buildings,
    read_building_list,
    read_campus_buildings,
)
from store.sqlite import SqliteStore

HEADER = ",".join(BUILDING_LIST_COLUMNS)
WLH_ROW = "WLH,Warren Lecture Hall,32.880526,-117.234390"
CENTR_ROW = "CENTR,Center Hall,32.877671,-117.237301"
# The area PLACE_SEARCH_BOUNDS gives in production (fly.toml).
UCSD_BOUNDS = BoundingBox(
    west=-117.25, south=32.86, east=-117.215, north=32.895
)


def write_list(folder: Path, file_name: str, *lines: str) -> Path:
    """
    Write a building list file.

    :param folder: the folder to write it in.
    :param file_name: e.g. "ucsd.csv".
    :param lines: its lines, header included.
    :returns: the file.
    """
    list_file = folder / file_name
    list_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return list_file


def test_the_shipped_ucsd_list_is_valid_and_inside_the_campus():
    buildings = read_building_list(
        Path(DEFAULT_CAMPUS_BUILDINGS_DIR) / "ucsd.csv"
    )
    assert {building.campus for building in buildings} == {"ucsd"}
    codes = {building.code for building in buildings}
    assert {"WLH", "CENTR", "PCYNH", "PETER", "YORK"} <= codes
    for building in buildings:
        assert UCSD_BOUNDS.south <= building.lat <= UCSD_BOUNDS.north
        assert UCSD_BOUNDS.west <= building.lng <= UCSD_BOUNDS.east


def test_reads_a_list_named_after_its_campus(tmp_path):
    list_file = write_list(tmp_path, "ucsd.csv", HEADER, WLH_ROW, CENTR_ROW)
    assert read_building_list(list_file) == [
        CampusBuilding(
            campus="ucsd",
            code="WLH",
            name="Warren Lecture Hall",
            lat=32.880526,
            lng=-117.23439,
        ),
        CampusBuilding(
            campus="ucsd",
            code="CENTR",
            name="Center Hall",
            lat=32.877671,
            lng=-117.237301,
        ),
    ]


@pytest.mark.parametrize(
    ("file_name", "lines", "problem"),
    [
        ("ucsd.csv", ["code,name,lat", WLH_ROW], "the header must be"),
        ("ucsd.csv", [HEADER, "WLH,Warren Lecture Hall,north,-117"], ":2:"),
        ("ucsd.csv", [HEADER, "WLH,Warren Lecture Hall,91,-117"], "lat"),
        ("ucsd.csv", [HEADER, "wlh,Warren Lecture Hall,32.88,-117"], "code"),
        ("ucsd.csv", [HEADER, "WLH,,32.88,-117.23"], "name"),
        ("ucsd.csv", [HEADER, "WLH,Warren Lecture Hall"], "lat"),
        ("ucsd.csv", [HEADER, WLH_ROW, WLH_ROW], "listed twice"),
        ("UC San Diego.csv", [HEADER, WLH_ROW], "campus"),
    ],
)
def test_refuses_a_list_that_cannot_be_used(
    tmp_path, file_name, lines, problem
):
    list_file = write_list(tmp_path, file_name, *lines)
    with pytest.raises(CampusBuildingListError, match=problem):
        read_building_list(list_file)


def test_finds_every_csv_list_in_the_folder(tmp_path):
    write_list(tmp_path, "uci.csv", HEADER)
    write_list(tmp_path, "ucsd.CSV", HEADER)
    write_list(tmp_path, "notes.txt", "not a list")
    (tmp_path / "old.csv").mkdir()
    assert [path.name for path in building_list_files(tmp_path)] == [
        "uci.csv",
        "ucsd.CSV",
    ]
    with pytest.raises(CampusBuildingListError, match="not a folder"):
        building_list_files(tmp_path / "missing")


def test_reads_every_campus_and_leaves_out_a_broken_list(tmp_path, caplog):
    write_list(tmp_path, "ucsd.csv", HEADER, WLH_ROW)
    write_list(
        tmp_path, "uci.csv", HEADER, "SSL,Social Science Lab,33.6,-117.8"
    )
    write_list(tmp_path, "broken.csv", "code", "WLH")
    with caplog.at_level(logging.WARNING):
        buildings = read_campus_buildings(tmp_path)
    assert [(building.campus, building.code) for building in buildings] == [
        ("uci", "SSL"),
        ("ucsd", "WLH"),
    ]
    assert "broken.csv" in caplog.text


def test_loads_the_lists_into_the_store(tmp_path):
    write_list(tmp_path, "ucsd.csv", HEADER, WLH_ROW, CENTR_ROW)
    store = SqliteStore(":memory:")
    assert load_campus_buildings(store, str(tmp_path)) == 2
    found = store.find_campus_buildings("wlh", UCSD_BOUNDS, 5)
    assert [building.name for building in found] == ["Warren Lecture Hall"]
    store.close()


def test_keeps_the_stored_buildings_when_the_folder_is_missing(
    tmp_path, caplog
):
    write_list(tmp_path, "ucsd.csv", HEADER, WLH_ROW)
    store = SqliteStore(":memory:")
    load_campus_buildings(store, str(tmp_path))
    with caplog.at_level(logging.WARNING):
        assert load_campus_buildings(store, str(tmp_path / "missing")) == 0
    assert "not loaded" in caplog.text
    assert store.find_campus_buildings("wlh", UCSD_BOUNDS, 5)
    store.close()
