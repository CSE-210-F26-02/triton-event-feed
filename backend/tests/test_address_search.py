"""
Tests for places/address_search.py: street addresses anywhere, read from
Photon's answer, for the compose form's "Address" suggestions.
"""

import httpx
import pytest

from models import BoundingBox
from places.address_search import (
    ADDRESS_LAYERS,
    MAX_ADDRESS_SUGGESTIONS,
    PHOTON_ADDRESS_REQUESTED_RESULTS,
    AddressSuggestion,
    address_from_feature,
    address_text,
    addresses_from_answer,
    area_center,
    photon_address_parameters,
    search_addresses,
    street_line,
)
from places.photon import PlaceSearchError

CAMPUS_BOUNDS = BoundingBox(
    west=-117.25, south=32.86, east=-117.215, north=32.895
)
SEARCH_URL = "https://photon.test/api/"
HOLIDAY_COURT_PROPERTIES = {
    "housenumber": "3251",
    "street": "Holiday Court",
    "city": "San Diego",
    "state": "California",
    "postcode": "92037",
    "country": "United States",
}
HOLIDAY_COURT_ADDRESS = (
    "3251 Holiday Court, San Diego, California 92037, United States"
)


def feature(properties: dict, longitude: float, latitude: float) -> dict:
    """
    A Photon feature at a point.

    :param properties: its properties.
    :param longitude: its longitude.
    :param latitude: its latitude.
    :returns: the GeoJSON feature.
    """
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [longitude, latitude]},
        "properties": properties,
    }


HOLIDAY_COURT = feature(HOLIDAY_COURT_PROPERTIES, -117.2329385, 32.8698155)
# A shop in the same building: the same address, a little apart.
HOLIDAY_COURT_SHOP = feature(
    {**HOLIDAY_COURT_PROPERTIES, "name": "Liquors & Deli"},
    -117.2327646,
    32.8699762,
)
DOWNING_STREET = feature(
    {
        "housenumber": "10",
        "street": "Downing Street",
        "city": "London",
        "postcode": "SW1A 2AA",
        "country": "United Kingdom",
    },
    -0.1276965,
    51.5034878,
)


def test_prefers_addresses_near_the_area_without_leaving_others_out():
    parameters = photon_address_parameters("holiday ct", CAMPUS_BOUNDS)
    assert parameters["q"] == "holiday ct"
    assert parameters["layer"] == list(ADDRESS_LAYERS)
    assert parameters["limit"] == str(PHOTON_ADDRESS_REQUESTED_RESULTS)
    center_latitude, center_longitude = area_center(CAMPUS_BOUNDS)
    assert parameters["lat"] == str(center_latitude)
    assert parameters["lon"] == str(center_longitude)
    assert "bbox" not in parameters
    unbiased = photon_address_parameters("holiday ct", None)
    assert "lat" not in unbiased
    assert "lon" not in unbiased


def test_the_area_center_is_halfway_between_its_edges():
    assert area_center(CAMPUS_BOUNDS) == pytest.approx((32.8775, -117.2325))


def test_the_street_line_is_the_house_number_and_street():
    assert street_line(HOLIDAY_COURT_PROPERTIES) == "3251 Holiday Court"
    assert street_line({"street": "Gilman Drive"}) == "Gilman Drive"
    # A street itself is named, with no street property.
    assert street_line({"name": "Gilman Drive"}) == "Gilman Drive"
    assert street_line({"city": "San Diego"}) is None


def test_the_address_leaves_out_parts_openstreetmap_lacks():
    assert address_text(HOLIDAY_COURT_PROPERTIES) == HOLIDAY_COURT_ADDRESS
    assert address_text({"street": "Gilman Drive", "postcode": "92093"}) == (
        "Gilman Drive, 92093"
    )
    assert address_text({"country": "United States"}) is None


def test_reads_an_address_and_its_position():
    assert address_from_feature(HOLIDAY_COURT) == AddressSuggestion(
        address=HOLIDAY_COURT_ADDRESS, lat=32.8698155, lng=-117.2329385
    )
    no_street = feature({"name": "Somewhere"}, -117.23, 32.87)
    assert address_from_feature({**no_street, "properties": {}}) is None
    assert address_from_feature({**HOLIDAY_COURT, "geometry": None}) is None


def test_offers_each_address_once_from_anywhere():
    answer = {"features": [HOLIDAY_COURT, HOLIDAY_COURT_SHOP, DOWNING_STREET]}
    addresses = [
        suggestion.address for suggestion in addresses_from_answer(answer)
    ]
    assert addresses == [
        HOLIDAY_COURT_ADDRESS,
        "10 Downing Street, London, SW1A 2AA, United Kingdom",
    ]


def test_offers_at_most_the_limit():
    many_streets = [
        feature({"street": f"Street {number}"}, -117.23, 32.87)
        for number in range(MAX_ADDRESS_SUGGESTIONS + 3)
    ]
    answer = {"features": many_streets}
    assert len(addresses_from_answer(answer)) == MAX_ADDRESS_SUGGESTIONS


def test_an_answer_without_features_is_an_error():
    with pytest.raises(PlaceSearchError):
        addresses_from_answer({"error": "busy"})


async def test_searches_photon_for_the_addresses():
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200, json={"features": [HOLIDAY_COURT]}
            )
        )
    ) as client:
        addresses = await search_addresses(
            client, SEARCH_URL, "3251 holiday", CAMPUS_BOUNDS
        )
    assert [suggestion.address for suggestion in addresses] == [
        HOLIDAY_COURT_ADDRESS
    ]
