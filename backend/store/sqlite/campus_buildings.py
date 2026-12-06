"""
The CampusBuildingDirectory role on SQLite: campus buildings by the code the
campus writes before a room number ("WLH" in "WLH 2005"). The rows come
from the building lists in CAMPUS_BUILDINGS_DIR, one file per campus, loaded
when the app starts (places/campus_building_lists.py).
"""

from __future__ import annotations

import sqlite3
from collections.abc import Sequence

from models import BoundingBox, CampusBuilding
from store.sqlite.database import SqliteRole

DELETE_CAMPUS_BUILDINGS_SQL = "DELETE FROM campus_buildings"
INSERT_CAMPUS_BUILDING_SQL = (
    "INSERT INTO campus_buildings (campus, code, name, lat, lng)"
    " VALUES (?, ?, ?, ?, ?)"
)
# The buildings inside an area whose code was typed, then whose code starts
# with what was typed, then whose name contains it; ties in name order.
# ?1 is the typed code (upper case), ?2 the typed name (lower case), ?3 to
# ?6 the area's south, north, west and east edges, ?7 the limit. instr and
# substr, unlike LIKE, give no special meaning to "%" or "_" in what was
# typed. SQLite's lower() only lowers ASCII letters, as the names are.
FIND_CAMPUS_BUILDINGS_SQL = (
    "SELECT campus, code, name, lat, lng FROM campus_buildings"
    " WHERE (code = ?1 OR substr(code, 1, length(?1)) = ?1"
    " OR instr(lower(name), ?2) > 0)"
    " AND lat BETWEEN ?3 AND ?4 AND lng BETWEEN ?5 AND ?6"
    " ORDER BY code = ?1 DESC, substr(code, 1, length(?1)) = ?1 DESC,"
    " name, campus, code"
    " LIMIT ?7"
)


def row_to_campus_building(row: sqlite3.Row) -> CampusBuilding:
    """
    Build a CampusBuilding from a ``campus_buildings`` table row.

    :param row: one row of the campus_buildings table.
        Copied into a dict to read columns by name, as in
        event_rows.row_to_event.
    :returns: the building.
    """
    columns = dict(row)
    return CampusBuilding(
        campus=columns["campus"],
        code=columns["code"],
        name=columns["name"],
        lat=columns["lat"],
        lng=columns["lng"],
    )


def campus_building_row(building: CampusBuilding) -> tuple[str | float, ...]:
    """
    The column values of INSERT_CAMPUS_BUILDING_SQL for one building.

    :param building: the building to store.
    :returns: the values, in INSERT_CAMPUS_BUILDING_SQL's column order.
    """
    return (
        building.campus,
        building.code,
        building.name,
        building.lat,
        building.lng,
    )


class SqliteCampusBuildingDirectory(SqliteRole):
    """
    CampusBuildingDirectory (store/base.py) on a shared SqliteDatabase.
    """

    def replace_campus_buildings(
        self, buildings: Sequence[CampusBuilding]
    ) -> None:
        """
        Replace every stored building with these, in one transaction, so a
        search never sees half a list.

        :param buildings: the buildings, each (campus, code) once.
        :raises sqlite3.IntegrityError: when a campus lists a code twice
            (nothing is replaced).
        """
        rows = [campus_building_row(building) for building in buildings]
        with self.database.transaction() as connection:
            connection.execute(DELETE_CAMPUS_BUILDINGS_SQL)
            connection.executemany(INSERT_CAMPUS_BUILDING_SQL, rows)

    def find_campus_buildings(
        self, typed_text: str, bounds: BoundingBox, limit: int
    ) -> list[CampusBuilding]:
        """
        Find the buildings inside an area that a host may mean by what they
        typed: the building whose code it is, then those whose code starts
        with it, then those whose name contains it (letter case ignored).

        :param typed_text: what was typed, e.g. "wlh", "cent" or "center".
        :param bounds: the area the buildings must lie in (the deployment's
            PLACE_SEARCH_BOUNDS), so each site offers its own campus.
        :param limit: the most buildings to return.
        :returns: the buildings, best match first; empty when nothing was
            typed or the limit is not positive.
        """
        trimmed_text = typed_text.strip()
        if not trimmed_text or limit <= 0:
            return []
        rows = self.database.fetch_all(
            FIND_CAMPUS_BUILDINGS_SQL,
            (
                trimmed_text.upper(),
                trimmed_text.lower(),
                bounds.south,
                bounds.north,
                bounds.west,
                bounds.east,
                limit,
            ),
        )
        return [row_to_campus_building(row) for row in rows]
