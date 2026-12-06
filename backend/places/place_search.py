"""
Place search for the compose form's "Location name" box: turn what a host
types ("price center") into named places in the deployment's area (the
campus), each with its map position, so they need not look up coordinates.

The places come from Photon (places/photon.py), a search over OpenStreetMap
data. No place list is kept here: OpenStreetMap already maps the campus,
and anyone can correct it there. The area is PLACE_SEARCH_BOUNDS and the
endpoint PLACE_SEARCH_URL (config.py). A feature that is not a named point
inside the area is skipped.
"""

from __future__ import annotations

import httpx
from pydantic import BaseModel

from models import BoundingBox
from places.photon import (
    PHOTON_LANGUAGE,
    FeatureProperties,
    feature_parts,
    features_of,
    fetch_photon_answer,
    text_property,
)

# Most suggestions one search returns (Photon's "limit"). Photon is asked
# for a few more, since duplicates and features outside the area are
# dropped.
MAX_PLACE_SUGGESTIONS = 8
PHOTON_REQUESTED_RESULTS = 12
# OpenStreetMap keys left out: roads and bus stops share names with the
# buildings they serve ("Geisel Library" is also a road), but are not
# where an event takes place. Photon's osm_tag=!key excludes a key.
EXCLUDED_OSM_KEYS = ("highway",)
PHOTON_EXCLUDE_PREFIX = "!"

# The properties of a Photon feature that a place is read from.
NAME_PROPERTY = "name"
HOUSE_NUMBER_PROPERTY = "housenumber"
STREET_PROPERTY = "street"
KIND_PROPERTY = "osm_value"
ADDRESS_PART_SEPARATOR = " "


class PlaceSuggestion(BaseModel):
    """
    One place offered for an event's location.

    :ivar name: the place's name, e.g. "Price Center".
    :ivar address: its street address, e.g. "9500 Gilman Drive", when
        OpenStreetMap has one; otherwise None.
    :ivar lat: latitude in degrees.
    :ivar lng: longitude in degrees.
    :ivar kind: what the place is in OpenStreetMap, e.g. "university"
        (a university building) or "library"; None when unknown.
    """

    name: str
    address: str | None = None
    lat: float
    lng: float
    kind: str | None = None


def photon_query_parameters(
    query: str, bounds: BoundingBox
) -> dict[str, str | list[str]]:
    """
    The query string of a Photon search for places inside an area.

    :param query: what the host typed, trimmed, e.g. "price center".
    :param bounds: the area to search, e.g. the campus.
    :returns: the parameters by name; osm_tag is a list (it repeats, once
        per excluded key).
    """
    bounding_box = f"{bounds.west},{bounds.south},{bounds.east},{bounds.north}"
    return {
        "q": query,
        "bbox": bounding_box,
        "limit": str(PHOTON_REQUESTED_RESULTS),
        "lang": PHOTON_LANGUAGE,
        "osm_tag": [
            f"{PHOTON_EXCLUDE_PREFIX}{osm_key}"
            for osm_key in EXCLUDED_OSM_KEYS
        ],
    }


def _street_address(properties: FeatureProperties) -> str | None:
    """
    A feature's street address: its house number and street, or the street
    alone.

    :param properties: the feature's properties.
    :returns: e.g. "9500 Gilman Drive", or None without a street.
    """
    street = text_property(properties, STREET_PROPERTY)
    if street is None:
        return None
    house_number = text_property(properties, HOUSE_NUMBER_PROPERTY)
    address_parts = [part for part in (house_number, street) if part]
    return ADDRESS_PART_SEPARATOR.join(address_parts)


def place_from_feature(feature: object) -> PlaceSuggestion | None:
    """
    Read one place from a feature of Photon's answer.

    :param feature: one GeoJSON feature (untrusted).
    :returns: the place, or None when the feature has no name or is not a
        valid point.
    """
    parts = feature_parts(feature)
    if parts is None:
        return None
    properties, position = parts
    name = text_property(properties, NAME_PROPERTY)
    if name is None:
        return None
    latitude, longitude = position
    return PlaceSuggestion(
        name=name,
        address=_street_address(properties),
        lat=latitude,
        lng=longitude,
        kind=text_property(properties, KIND_PROPERTY),
    )


def is_inside(place: PlaceSuggestion, bounds: BoundingBox) -> bool:
    """
    Whether a place lies inside an area (edges included).

    :param place: the place.
    :param bounds: the area.
    :returns: True when its position is within all four edges.
    """
    return (
        bounds.south <= place.lat <= bounds.north
        and bounds.west <= place.lng <= bounds.east
    )


def suggestions_from_answer(
    answer: object, bounds: BoundingBox
) -> list[PlaceSuggestion]:
    """
    The places of Photon's answer that lie inside the area, in Photon's
    order (best match first), one per name, at most MAX_PLACE_SUGGESTIONS.

    One name is offered once: OpenStreetMap often maps a place twice (the
    fountain as water and as an amenity), and the host picks by name.

    :param answer: Photon's parsed JSON answer (untrusted).
    :param bounds: the area the places must lie in.
    :returns: the suggestions.
    :raises PlaceSearchError: when the answer has no list of features.
    """
    features = features_of(answer)
    suggestions_by_name: dict[str, PlaceSuggestion] = {}
    for feature in features:
        place = place_from_feature(feature)
        if place is None or not is_inside(place, bounds):
            continue
        suggestions_by_name.setdefault(place.name.casefold(), place)
    return list(suggestions_by_name.values())[:MAX_PLACE_SUGGESTIONS]


async def search_places(
    client: httpx.AsyncClient,
    search_url: str,
    bounds: BoundingBox,
    query: str,
) -> list[PlaceSuggestion]:
    """
    Search Photon for places in an area whose name matches the query.

    :param client: the HTTP client that asks Photon.
    :param search_url: Photon's search endpoint (PLACE_SEARCH_URL).
    :param bounds: the area to search (PLACE_SEARCH_BOUNDS).
    :param query: what the host typed, trimmed.
    :returns: the matching places, best match first.
    :raises httpx.HTTPError: when Photon cannot be reached or answers with
        an error status.
    :raises PlaceSearchError: when Photon's answer is not GeoJSON.
    """
    answer = await fetch_photon_answer(
        client, search_url, photon_query_parameters(query, bounds)
    )
    return suggestions_from_answer(answer, bounds)
