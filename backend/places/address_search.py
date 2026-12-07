"""
Address search for the compose form's "Address" box: turn what a host types
("3251 holiday ct") into street addresses, each with its map position, so
picking one fills in the event's coordinates too.

Unlike the place search (places/place_search.py), addresses are not limited
to the campus: an event can be anywhere. Results near the campus come first
when the deployment has an area (PLACE_SEARCH_BOUNDS): Photon is asked to
prefer places near the area's center, without leaving the rest out.

The addresses come from Photon (places/photon.py), limited to its "house"
and "street" layers (addresses and streets, not cities or countries).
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

# Most addresses one search returns. Photon is asked for a few more, since
# several features often share one address (the shops of one building).
MAX_ADDRESS_SUGGESTIONS = 6
PHOTON_ADDRESS_REQUESTED_RESULTS = 12
# Photon's layers that hold addresses: buildings with a house number, and
# streets.
ADDRESS_LAYERS = ("house", "street")

# The properties of a Photon feature that an address is built from.
NAME_PROPERTY = "name"
HOUSE_NUMBER_PROPERTY = "housenumber"
STREET_PROPERTY = "street"
CITY_PROPERTY = "city"
STATE_PROPERTY = "state"
POSTCODE_PROPERTY = "postcode"
COUNTRY_PROPERTY = "country"
# "9500 Gilman Drive" + ", " + "San Diego" + ", " + "California 92093" ...
ADDRESS_WORD_SEPARATOR = " "
ADDRESS_PART_SEPARATOR = ", "
# The center of an area is halfway between its edges.
HALF = 2


class AddressSuggestion(BaseModel):
    """
    One street address offered for an event's location.

    :ivar address: the whole address, e.g. "9500 Gilman Drive, San Diego,
        California 92093, United States".
    :ivar lat: latitude in degrees.
    :ivar lng: longitude in degrees.
    """

    address: str
    lat: float
    lng: float


def area_center(bounds: BoundingBox) -> tuple[float, float]:
    """
    The center of an area, where address results are preferred.

    :param bounds: the area (PLACE_SEARCH_BOUNDS).
    :returns: (latitude, longitude).
    """
    return (
        (bounds.south + bounds.north) / HALF,
        (bounds.west + bounds.east) / HALF,
    )


def photon_address_parameters(
    query: str, preferred_area: BoundingBox | None
) -> dict[str, str | list[str]]:
    """
    The query string of a Photon search for addresses anywhere.

    :param query: what the host typed, trimmed, e.g. "3251 holiday ct".
    :param preferred_area: the area whose addresses come first, or None.
    :returns: the parameters by name; layer is a list (it repeats).
    """
    parameters: dict[str, str | list[str]] = {
        "q": query,
        "limit": str(PHOTON_ADDRESS_REQUESTED_RESULTS),
        "lang": PHOTON_LANGUAGE,
        "layer": list(ADDRESS_LAYERS),
    }
    if preferred_area is not None:
        latitude, longitude = area_center(preferred_area)
        parameters["lat"] = str(latitude)
        parameters["lon"] = str(longitude)
    return parameters


def street_line(properties: FeatureProperties) -> str | None:
    """
    The first line of a feature's address: its house number and street, or
    for a street itself, the street's name.

    :param properties: the feature's properties.
    :returns: e.g. "9500 Gilman Drive", or None without a street.
    """
    street = text_property(properties, STREET_PROPERTY)
    if street is None:
        return text_property(properties, NAME_PROPERTY)
    house_number = text_property(properties, HOUSE_NUMBER_PROPERTY)
    return ADDRESS_WORD_SEPARATOR.join(
        part for part in (house_number, street) if part
    )


def address_text(properties: FeatureProperties) -> str | None:
    """
    A feature's whole address: street line, city, state and postcode, and
    country, leaving out the parts OpenStreetMap does not have.

    :param properties: the feature's properties.
    :returns: e.g. "3251 Holiday Court, San Diego, California 92037, United
        States", or None without a street.
    """
    first_line = street_line(properties)
    if first_line is None:
        return None
    state_and_postcode = ADDRESS_WORD_SEPARATOR.join(
        part
        for part in (
            text_property(properties, STATE_PROPERTY),
            text_property(properties, POSTCODE_PROPERTY),
        )
        if part
    )
    parts = (
        first_line,
        text_property(properties, CITY_PROPERTY),
        state_and_postcode,
        text_property(properties, COUNTRY_PROPERTY),
    )
    return ADDRESS_PART_SEPARATOR.join(part for part in parts if part)


def address_from_feature(feature: object) -> AddressSuggestion | None:
    """
    Read one address from a feature of Photon's answer.

    :param feature: one GeoJSON feature (untrusted).
    :returns: the address, or None when the feature has no street or is not
        a valid point.
    """
    parts = feature_parts(feature)
    if parts is None:
        return None
    properties, (latitude, longitude) = parts
    address = address_text(properties)
    if address is None:
        return None
    return AddressSuggestion(address=address, lat=latitude, lng=longitude)


def addresses_from_answer(answer: object) -> list[AddressSuggestion]:
    """
    The addresses of Photon's answer, in its order (best match first), each
    address once (the shops of one building share it), at most
    MAX_ADDRESS_SUGGESTIONS.

    :param answer: Photon's parsed JSON answer (untrusted).
    :returns: the suggestions.
    :raises PlaceSearchError: when the answer has no list of features.
    """
    suggestions_by_address: dict[str, AddressSuggestion] = {}
    for feature in features_of(answer):
        suggestion = address_from_feature(feature)
        if suggestion is not None:
            suggestions_by_address.setdefault(
                suggestion.address.casefold(), suggestion
            )
    return list(suggestions_by_address.values())[:MAX_ADDRESS_SUGGESTIONS]


async def search_addresses(
    client: httpx.AsyncClient,
    search_url: str,
    query: str,
    preferred_area: BoundingBox | None,
) -> list[AddressSuggestion]:
    """
    Search Photon for street addresses anywhere matching the query.

    :param client: the HTTP client that asks Photon.
    :param search_url: Photon's search endpoint (PLACE_SEARCH_URL).
    :param query: what the host typed, trimmed.
    :param preferred_area: the area whose addresses come first
        (PLACE_SEARCH_BOUNDS), or None.
    :returns: the matching addresses, best match first.
    :raises httpx.HTTPError: when Photon cannot be reached or answers with
        an error status.
    :raises PlaceSearchError: when Photon's answer is not GeoJSON.
    """
    answer = await fetch_photon_answer(
        client, search_url, photon_address_parameters(query, preferred_area)
    )
    return addresses_from_answer(answer)
