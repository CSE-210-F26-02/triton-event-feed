"""
Photon (https://github.com/komoot/photon): a search service over
OpenStreetMap data built for search-as-you-type. Both of the compose form's
searches ask it: places on campus (places/place_search.py) and street
addresses anywhere (places/address_search.py). This module is what they
share: how this app names itself to Photon, how a search is sent, and how
its answer is read.

Photon answers with GeoJSON: a FeatureCollection whose features each have a
Point geometry ([longitude, latitude]) and OpenStreetMap properties (name,
housenumber, street, city, ...). Its answer is untrusted: anything that is
not a valid point with text properties is skipped.
"""

from __future__ import annotations

import math
from typing import Any

import httpx

from models import MAX_LATITUDE, MAX_LONGITUDE, MIN_LATITUDE, MIN_LONGITUDE

# Language of the names Photon answers with.
PHOTON_LANGUAGE = "en"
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
# A Point's coordinates are [longitude, latitude].
POINT_COORDINATE_COUNT = 2

type FeatureProperties = dict[str, Any]


class PlaceSearchError(Exception):
    """
    Photon answered with something that is not a GeoJSON FeatureCollection.
    """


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


def text_property(properties: FeatureProperties, key: str) -> str | None:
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


def _is_finite_number(value: object) -> bool:
    """
    Whether a JSON value is a finite number (not a bool, which Python
    counts as an int).

    :param value: the value (untrusted).
    :returns: True for a finite int or float.
    """
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def point_position(geometry: object) -> tuple[float, float] | None:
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
        or not all(_is_finite_number(number) for number in coordinates)
    ):
        return None
    longitude, latitude = coordinates
    if not (
        MIN_LATITUDE <= latitude <= MAX_LATITUDE
        and MIN_LONGITUDE <= longitude <= MAX_LONGITUDE
    ):
        return None
    return float(latitude), float(longitude)


def feature_parts(
    feature: object,
) -> tuple[FeatureProperties, tuple[float, float]] | None:
    """
    The properties and position of one feature of Photon's answer.

    :param feature: one GeoJSON feature (untrusted).
    :returns: (properties, (latitude, longitude)), or None when the feature
        has no properties or is not a valid point.
    """
    if not isinstance(feature, dict):
        return None
    properties = feature.get(PROPERTIES_KEY)
    position = point_position(feature.get(GEOMETRY_KEY))
    if not isinstance(properties, dict) or position is None:
        return None
    return properties, position


def features_of(answer: object) -> list[object]:
    """
    The features of Photon's answer.

    :param answer: Photon's parsed JSON answer (untrusted).
    :returns: its features, each still untrusted.
    :raises PlaceSearchError: when the answer has no list of features.
    """
    features = answer.get(FEATURES_KEY) if isinstance(answer, dict) else None
    if not isinstance(features, list):
        raise PlaceSearchError("place search answered without features")
    return features


async def fetch_photon_answer(
    client: httpx.AsyncClient,
    search_url: str,
    parameters: dict[str, str | list[str]],
) -> object:
    """
    Send one search to Photon and read its JSON answer.

    :param client: the HTTP client that asks Photon.
    :param search_url: Photon's search endpoint (PLACE_SEARCH_URL).
    :param parameters: the query string, by name.
    :returns: the parsed answer (untrusted).
    :raises httpx.HTTPError: when Photon cannot be reached or answers with
        an error status.
    :raises PlaceSearchError: when the answer is not JSON.
    """
    response = await client.get(
        search_url, params=parameters, timeout=PHOTON_TIMEOUT_SECONDS
    )
    response.raise_for_status()
    try:
        return response.json()
    except ValueError as error:
        raise PlaceSearchError("place search answered with no JSON") from error
