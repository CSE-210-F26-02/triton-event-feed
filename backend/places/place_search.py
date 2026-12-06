"""
Place search for the compose form's "Location name" box: turn what a host
types ("price center") into named places in the deployment's area (the
campus), each with its map position, so they need not look up coordinates.

The places come from Photon (https://github.com/komoot/photon), a search
service over OpenStreetMap data built for search-as-you-type. No place list
is kept here: OpenStreetMap already maps the campus, and anyone can correct
it there. The area is PLACE_SEARCH_BOUNDS and the endpoint PLACE_SEARCH_URL
(config.py).

Photon answers with GeoJSON: a FeatureCollection whose features each have a
Point geometry ([longitude, latitude]) and OpenStreetMap properties (name,
street, housenumber, osm_value such as "university" or "library"). Its
answer is untrusted: a feature that is not a named point inside the area is
skipped.
"""

from __future__ import annotations

import math
from typing import Any

import httpx
from pydantic import BaseModel

from models import (
    MAX_LATITUDE,
    MAX_LONGITUDE,
    MIN_LATITUDE,
    MIN_LONGITUDE,
    BoundingBox,
)

# Most suggestions one search returns (Photon's "limit"). Photon is asked
# for a few more, since duplicates and features outside the area are
# dropped.
MAX_PLACE_SUGGESTIONS = 8
PHOTON_REQUESTED_RESULTS = 12
# Language of the place names Photon answers with.
PHOTON_LANGUAGE = "en"
# OpenStreetMap keys left out: roads and bus stops share names with the
# buildings they serve ("Geisel Library" is also a road), but are not
# where an event takes place. Photon's osm_tag=!key excludes a key.
EXCLUDED_OSM_KEYS = ("highway",)
PHOTON_EXCLUDE_PREFIX = "!"
# Seconds to wait for Photon before the search counts as failed.
PHOTON_TIMEOUT_SECONDS = 5.0
# How this app names itself to Photon. Photon's public instance, like other
# OpenStreetMap services, refuses requests that do not say which app sends
# them: httpx's default User-Agent ("python-httpx/...") gets 403 Forbidden.
PLACE_SEARCH_APP_NAME = "TritonEventFeed"
USER_AGENT_HEADER = "User-Agent"

# The parts of Photon's GeoJSON answer that are read.
FEATURES_KEY = "features"
GEOMETRY_KEY = "geometry"
PROPERTIES_KEY = "properties"
COORDINATES_KEY = "coordinates"
POINT_GEOMETRY_TYPE = "Point"
GEOMETRY_TYPE_KEY = "type"
NAME_PROPERTY = "name"
HOUSE_NUMBER_PROPERTY = "housenumber"
STREET_PROPERTY = "street"
KIND_PROPERTY = "osm_value"
# A Point's coordinates are [longitude, latitude].
POINT_COORDINATE_COUNT = 2
ADDRESS_PART_SEPARATOR = " "


def place_search_user_agent(public_site_url: str | None) -> str:
    """
    The User-Agent sent to Photon: the app's name, and the site's address
    when it has one, so Photon's operators know who sends the searches and
    where to reach them (OpenStreetMap's usage policies ask for both).

    :param public_site_url: the site's public address (PRODUCTION_SITE_URL),
        or None (local development).
    :returns: e.g. "TritonEventFeed (+https://events.example.edu)".
    """
    if not public_site_url:
        return PLACE_SEARCH_APP_NAME
    return f"{PLACE_SEARCH_APP_NAME} (+{public_site_url})"


def place_search_headers(public_site_url: str | None) -> dict[str, str]:
    """
    The headers of every request to Photon.

    :param public_site_url: the site's public address, or None.
    :returns: the headers by name (the User-Agent).
    """
    return {USER_AGENT_HEADER: place_search_user_agent(public_site_url)}


class PlaceSearchError(Exception):
    """
    Photon answered with something that is not a GeoJSON FeatureCollection.
    """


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


def _text_property(properties: dict[str, Any], key: str) -> str | None:
    """
    One text property of a feature, trimmed.

    :param properties: the feature's properties.
    :param key: the property's name, e.g. "street".
    :returns: the text, or None when it is missing, not text or blank.
    """
    value = properties.get(key)
    if not isinstance(value, str) or not value.strip():
        return None
    return value.strip()


def _street_address(properties: dict[str, Any]) -> str | None:
    """
    A feature's street address: its house number and street, or the street
    alone.

    :param properties: the feature's properties.
    :returns: e.g. "9500 Gilman Drive", or None without a street.
    """
    street = _text_property(properties, STREET_PROPERTY)
    if street is None:
        return None
    house_number = _text_property(properties, HOUSE_NUMBER_PROPERTY)
    address_parts = [part for part in (house_number, street) if part]
    return ADDRESS_PART_SEPARATOR.join(address_parts)


def _point_position(geometry: object) -> tuple[float, float] | None:
    """
    The latitude and longitude of a GeoJSON Point.

    :param geometry: the feature's geometry (untrusted).
    :returns: (latitude, longitude), or None when it is not a Point with two
        finite, in-range numbers.
    """
    if not isinstance(geometry, dict):
        return None
    coordinates = geometry.get(COORDINATES_KEY)
    if (
        geometry.get(GEOMETRY_TYPE_KEY) != POINT_GEOMETRY_TYPE
        or not isinstance(coordinates, list)
        or len(coordinates) != POINT_COORDINATE_COUNT
    ):
        return None
    longitude, latitude = coordinates
    numbers = (longitude, latitude)
    if not all(
        isinstance(number, int | float) and not isinstance(number, bool)
        for number in numbers
    ) or not all(math.isfinite(number) for number in numbers):
        return None
    if not (
        MIN_LATITUDE <= latitude <= MAX_LATITUDE
        and MIN_LONGITUDE <= longitude <= MAX_LONGITUDE
    ):
        return None
    return float(latitude), float(longitude)


def place_from_feature(feature: object) -> PlaceSuggestion | None:
    """
    Read one place from a feature of Photon's answer.

    :param feature: one GeoJSON feature (untrusted).
    :returns: the place, or None when the feature has no name or is not a
        valid point.
    """
    if not isinstance(feature, dict):
        return None
    properties = feature.get(PROPERTIES_KEY)
    if not isinstance(properties, dict):
        return None
    name = _text_property(properties, NAME_PROPERTY)
    position = _point_position(feature.get(GEOMETRY_KEY))
    if name is None or position is None:
        return None
    latitude, longitude = position
    return PlaceSuggestion(
        name=name,
        address=_street_address(properties),
        lat=latitude,
        lng=longitude,
        kind=_text_property(properties, KIND_PROPERTY),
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
    features = answer.get(FEATURES_KEY) if isinstance(answer, dict) else None
    if not isinstance(features, list):
        raise PlaceSearchError("place search answered without features")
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
    response = await client.get(
        search_url,
        params=photon_query_parameters(query, bounds),
        timeout=PHOTON_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    try:
        answer = response.json()
    except ValueError as error:
        raise PlaceSearchError("place search answered with no JSON") from error
    return suggestions_from_answer(answer, bounds)
