"""
Campus building lists: each campus's buildings where classes meet, with the
code the campus writes before a room number ("WLH" in "WLH 2005"), so the
compose form can suggest "Warren Lecture Hall 2005" with its map position.

Every campus has one CSV file in the folder CAMPUS_BUILDINGS_DIR names
(config.py; by default places/campus_buildings/, which ships with the
backend). The file is named after the campus ("ucsd.csv" is campus "ucsd")
and has the columns code, name, lat and lng. Adding a campus is adding a
file: nothing here names a campus or a file. At startup every list is read,
checked, and loaded into the database (CampusBuildingDirectory), which the
place search reads.

ucsd.csv: the codes and names are UC San Diego Facilities' list of
buildings with general-assignment classrooms
(https://facilities.ucsd.edu/Classrooms/); the positions are the buildings'
in OpenStreetMap (ODbL), as Photon and Overpass answer.
"""

from __future__ import annotations

import csv
import logging
from pathlib import Path

from pydantic import ValidationError

from models import CampusBuilding
from store.base import CampusBuildingDirectory

logger = logging.getLogger(__name__)

# What a building list file is: a CSV file with these columns, in UTF-8.
BUILDING_LIST_SUFFIX = ".csv"
BUILDING_LIST_COLUMNS = ("code", "name", "lat", "lng")
BUILDING_LIST_ENCODING = "utf-8"
# Line 1 of a list is its header, so its first building is on line 2.
FIRST_BUILDING_LINE_NUMBER = 2


class CampusBuildingListError(ValueError):
    """
    A campus building list that cannot be used: a wrong header, a row that
    is not a valid building, or a code listed twice.
    """


def building_list_files(folder: Path) -> list[Path]:
    """
    The campus building lists in a folder, in name order.

    :param folder: the folder (CAMPUS_BUILDINGS_DIR).
    :returns: every CSV file directly in it; other files are ignored.
    :raises CampusBuildingListError: when the folder does not exist.
    """
    if not folder.is_dir():
        raise CampusBuildingListError(f"{folder} is not a folder")
    return sorted(
        path
        for path in folder.iterdir()
        if path.is_file() and path.suffix.lower() == BUILDING_LIST_SUFFIX
    )


def building_from_row(
    campus: str, row: dict[str | None, str | None], where: str
) -> CampusBuilding:
    """
    Read one building from a row of a campus's list.

    :param campus: the campus the list is for, e.g. "ucsd".
    :param row: the row, by column name (csv.DictReader; a missing value is
        None).
    :param where: the file and line, for the error message.
    :returns: the building.
    :raises CampusBuildingListError: when the row is not a valid building.
    """
    values = {column: row.get(column) for column in BUILDING_LIST_COLUMNS}
    try:
        return CampusBuilding.model_validate({"campus": campus, **values})
    except ValidationError as error:
        problems = "; ".join(
            f"{'.'.join(map(str, detail['loc']))}: {detail['msg']}"
            for detail in error.errors()
        )
        raise CampusBuildingListError(f"{where}: {problems}") from error


def read_building_list(list_file: Path) -> list[CampusBuilding]:
    """
    Read and check one campus's building list.

    :param list_file: the CSV file; its name (without .csv) is the campus.
    :returns: the buildings, in the file's order.
    :raises CampusBuildingListError: when the header is not
        BUILDING_LIST_COLUMNS, a row is not a valid building, or a code is
        listed twice.
    :raises OSError: when the file cannot be read.
    """
    campus = list_file.stem
    buildings: list[CampusBuilding] = []
    with list_file.open(newline="", encoding=BUILDING_LIST_ENCODING) as text:
        reader = csv.DictReader(text)
        if tuple(reader.fieldnames or ()) != BUILDING_LIST_COLUMNS:
            raise CampusBuildingListError(
                f"{list_file}: the header must be"
                f" {','.join(BUILDING_LIST_COLUMNS)}"
            )
        for line_number, row in enumerate(reader, FIRST_BUILDING_LINE_NUMBER):
            where = f"{list_file}:{line_number}"
            buildings.append(building_from_row(campus, row, where))
    codes = [building.code for building in buildings]
    if len(set(codes)) != len(codes):
        raise CampusBuildingListError(f"{list_file}: a code is listed twice")
    return buildings


def read_campus_buildings(folder: Path) -> list[CampusBuilding]:
    """
    Read every campus's building list in a folder. A list that cannot be
    used is left out (and logged), so one broken file does not hide the
    other campuses.

    :param folder: the folder of lists (CAMPUS_BUILDINGS_DIR).
    :returns: the buildings of every usable list.
    :raises CampusBuildingListError: when the folder does not exist.
    """
    buildings: list[CampusBuilding] = []
    for list_file in building_list_files(folder):
        try:
            buildings.extend(read_building_list(list_file))
        except (OSError, CampusBuildingListError) as error:
            logger.warning(f"Campus building list left out: {error}")
    return buildings


def load_campus_buildings(
    directory: CampusBuildingDirectory, folder: str
) -> int:
    """
    Replace the stored campus buildings with those of the lists in a
    folder. When the folder is missing, the stored buildings are kept (and
    the problem logged): building codes are a help, never needed to start.

    :param directory: where the buildings are stored (the SqliteStore).
    :param folder: the folder of lists (CAMPUS_BUILDINGS_DIR).
    :returns: how many buildings were loaded; 0 when none were.
    """
    try:
        buildings = read_campus_buildings(Path(folder))
    except CampusBuildingListError as error:
        logger.warning(f"Campus building lists not loaded: {error}")
        return 0
    directory.replace_campus_buildings(buildings)
    logger.info(f"Loaded {len(buildings)} campus buildings from {folder}")
    return len(buildings)
