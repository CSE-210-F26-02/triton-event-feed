"""
The compose form's place suggestions: campus buildings known by their code
(the CampusBuildingDirectory), then places from the map search
(places/place_search.py), with any room number the host typed put back on
each name. "WLH 2005" suggests "Warren Lecture Hall 2005"; "center hall 101"
suggests "Center Hall 101" and other matching places with room 101; "price
center" works as before.

The map search is passed in as a function, so this module decides only
which places to offer, not how they are fetched.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable

import httpx

from models import BoundingBox, CampusBuilding
from places.photon import PlaceSearchError
from places.place_search import MAX_PLACE_SUGGESTIONS, PlaceSuggestion
from places.room_query import RoomQuery, name_with_room, parse_room_query
from store.base import CampusBuildingDirectory

logger = logging.getLogger(__name__)

# Most buildings offered by code or name, so map places still have room.
MAX_CAMPUS_BUILDING_SUGGESTIONS = 4
# Spellings that name the same place: OpenStreetMap writes "&" where the
# campus writes "and" ("Humanities & Social Sciences").
SAME_NAME_SPELLINGS = (("&", " and "),)
NAME_WORD_SEPARATOR = " "

# Searches the map for places matching some text (search_places, with its
# client, endpoint and area already chosen).
type MapPlaceSearch = Callable[[str], Awaitable[list[PlaceSuggestion]]]


def building_suggestion(
    building: CampusBuilding, room_number: str | None
) -> PlaceSuggestion:
    """
    Offer a campus building, with the room typed after its code or name.

    :param building: the building.
    :param room_number: the room, or None.
    :returns: e.g. "Warren Lecture Hall 2005" at the building's position.
    """
    return PlaceSuggestion(
        name=name_with_room(building.name, room_number),
        lat=building.lat,
        lng=building.lng,
    )


def with_room(
    place: PlaceSuggestion, room_number: str | None
) -> PlaceSuggestion:
    """
    A map place with the room typed after its name.

    :param place: the place, as the map search found it.
    :param room_number: the room, or None (the place is kept as it is).
    :returns: the place, renamed e.g. "Center Hall 101".
    """
    if room_number is None:
        return place
    return place.model_copy(
        update={"name": name_with_room(place.name, room_number)}
    )


def same_name_key(name: str) -> str:
    """
    A name as compared when dropping a place offered twice: letter case,
    spacing and "&" versus "and" do not count.

    :param name: a place's name, e.g. "Humanities & Social Sciences".
    :returns: e.g. "humanities and social sciences".
    """
    for spelling, same_as in SAME_NAME_SPELLINGS:
        name = name.replace(spelling, same_as)
    return NAME_WORD_SEPARATOR.join(name.casefold().split())


def merge_suggestions(
    *suggestion_groups: list[PlaceSuggestion],
) -> list[PlaceSuggestion]:
    """
    The suggestions of several groups in order, each name once (the first
    one is kept), at most MAX_PLACE_SUGGESTIONS.

    :param suggestion_groups: the groups, best first.
    :returns: the suggestions to offer.
    """
    suggestions_by_name: dict[str, PlaceSuggestion] = {}
    for suggestions in suggestion_groups:
        for suggestion in suggestions:
            suggestions_by_name.setdefault(
                same_name_key(suggestion.name), suggestion
            )
    return list(suggestions_by_name.values())[:MAX_PLACE_SUGGESTIONS]


def names_one_classroom(
    room_query: RoomQuery, buildings: list[CampusBuilding]
) -> bool:
    """
    Whether the search is a building code and a room ("WLH 2005"): then it
    names one classroom, and the map is not searched (the map does not know
    codes, and "WLH" would match unrelated walkways).

    :param room_query: the search, split into building and room.
    :param buildings: the buildings found for it, best match first.
    :returns: True when a room was typed after a building's exact code.
    """
    return (
        room_query.room_number is not None
        and bool(buildings)
        and buildings[0].code == room_query.building_text.upper()
    )


async def search_map_or_none(
    search_map: MapPlaceSearch, text: str
) -> list[PlaceSuggestion] | None:
    """
    Search the map, turning a failure into None (logged) for a caller that
    has other suggestions to offer.

    :param search_map: the map place search.
    :param text: what to search for.
    :returns: the places found, or None when the map search failed.
    """
    try:
        return await search_map(text)
    except (httpx.HTTPError, PlaceSearchError) as error:
        logger.warning(f"Map place search failed: {error}")
        return None


async def suggest_campus_places(
    query: str,
    bounds: BoundingBox,
    directory: CampusBuildingDirectory,
    search_map: MapPlaceSearch,
) -> list[PlaceSuggestion]:
    """
    Suggest places for what a host typed: matching campus buildings first,
    then places from the map search, each with the room typed after it.

    :param query: what the host typed, trimmed, e.g. "WLH 2005".
    :param bounds: the deployment's area (PLACE_SEARCH_BOUNDS).
    :param directory: the campus buildings, by code and name.
    :param search_map: searches the map for places in the area.
    :returns: the suggestions, best match first.
    :raises httpx.HTTPError: when the map search fails and no building
        matched (so there is nothing to offer).
    :raises PlaceSearchError: likewise, when the map search's answer is not
        GeoJSON.
    """
    room_query = parse_room_query(query)
    buildings = directory.find_campus_buildings(
        room_query.building_text, bounds, MAX_CAMPUS_BUILDING_SUGGESTIONS
    )
    building_places = [
        building_suggestion(building, room_query.room_number)
        for building in buildings
    ]
    if names_one_classroom(room_query, buildings):
        return building_places[:1]
    if not building_places:
        map_places = await search_map(room_query.building_text)
    else:
        map_places = await search_map_or_none(
            search_map, room_query.building_text
        )
    map_places_with_room = [
        with_room(place, room_query.room_number) for place in map_places or []
    ]
    return merge_suggestions(building_places, map_places_with_room)
