"""
Tests for places/place_search.py: reading Photon's GeoJSON answer into the
compose form's place suggestions, and the search request it sends.
"""

import json
from pathlib import Path
from urllib.parse import parse_qsl

import httpx
import pytest

from models import BoundingBox
from places.photon import (
    PLACE_SEARCH_APP_NAME,
    USER_AGENT_HEADER,
    PlaceSearchError,
    place_search_headers,
    place_search_user_agent,
)
from places.place_search import (
    MAX_PLACE_SUGGESTIONS,
    PHOTON_REQUESTED_RESULTS,
    PlaceSuggestion,
    is_inside,
    photon_query_parameters,
    place_from_feature,
    search_places,
    suggestions_from_answer,
)

# A sample Photon answer for "price center", with features that must be
# skipped (a duplicate name, one outside the campus, malformed ones).
PHOTON_ANSWER_PATH = (
    Path(__file__).resolve().parents[2]
    / "fixtures"
    / "place-search"
    / "photon-answer.json"
)
CAMPUS_BOUNDS = BoundingBox(
    west=-117.25, south=32.86, east=-117.215, north=32.895
)
SEARCH_URL = "https://photon.test/api/"


def photon_answer() -> dict:
    """
    The sample Photon answer.

    :returns: its parsed JSON.
    """
    return json.loads(PHOTON_ANSWER_PATH.read_text(encoding="utf-8"))


def point_feature(name: object, longitude: object, latitude: object) -> dict:
    """
    A Photon feature: a named point.

    :param name: the name property.
    :param longitude: the first coordinate.
    :param latitude: the second coordinate.
    :returns: the feature.
    """
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [longitude, latitude]},
        "properties": {"name": name},
    }


def fake_photon(handle) -> httpx.AsyncClient:
    """
    An HTTP client whose every request is answered by handle.

    :param handle: takes the httpx.Request, returns the httpx.Response.
    :returns: the client.
    """
    return httpx.AsyncClient(transport=httpx.MockTransport(handle))


def test_reads_the_named_campus_places_once_each_in_photons_order():
    suggestions = suggestions_from_answer(photon_answer(), CAMPUS_BOUNDS)
    assert suggestions == [
        PlaceSuggestion(
            name="Price Center",
            address="Lyman Lane",
            lat=32.8796593,
            lng=-117.2361707,
            kind="university",
        ),
        PlaceSuggestion(
            name="Price Center Fountain",
            address=None,
            lat=32.8795545,
            lng=-117.2373033,
            kind="water",
        ),
        PlaceSuggestion(
            name="Price Center Theater",
            address="9500 Gilman Drive",
            lat=32.8799093,
            lng=-117.2371159,
            kind="cinema",
        ),
    ]


def test_keeps_at_most_the_suggestion_limit():
    features = [
        point_feature(f"Hall {number}", -117.23, 32.88)
        for number in range(MAX_PLACE_SUGGESTIONS + 3)
    ]
    suggestions = suggestions_from_answer(
        {"features": features}, CAMPUS_BOUNDS
    )
    assert len(suggestions) == MAX_PLACE_SUGGESTIONS
    assert suggestions[0].name == "Hall 0"


@pytest.mark.parametrize(
    "answer", [None, [], {"type": "FeatureCollection"}, {"features": "x"}]
)
def test_an_answer_without_a_feature_list_is_an_error(answer):
    with pytest.raises(PlaceSearchError):
        suggestions_from_answer(answer, CAMPUS_BOUNDS)


@pytest.mark.parametrize(
    "feature",
    [
        point_feature("Center Hall", True, 32.88),
        point_feature("Center Hall", -117.23, float("inf")),
        point_feature("Center Hall", -200, 32.88),
        point_feature("Center Hall", -117.23, 95),
        point_feature(42, -117.23, 32.88),
        {"geometry": "point", "properties": {"name": "Center Hall"}},
        {
            "geometry": {"type": "Point", "coordinates": [-117.23]},
            "properties": {"name": "Center Hall"},
        },
    ],
)
def test_a_feature_that_is_not_a_named_point_is_skipped(feature):
    assert place_from_feature(feature) is None


def test_whole_number_coordinates_are_read_as_degrees():
    place = place_from_feature(point_feature("Spot", -117, 33))
    assert place is not None
    assert (place.lat, place.lng) == (33.0, -117.0)


def test_the_area_includes_its_edges():
    on_the_edge = PlaceSuggestion(name="Edge", lat=32.86, lng=-117.25)
    outside = PlaceSuggestion(name="Far", lat=32.7, lng=-117.16)
    assert is_inside(on_the_edge, CAMPUS_BOUNDS)
    assert not is_inside(outside, CAMPUS_BOUNDS)


def test_the_query_asks_for_the_area_in_english_without_roads():
    parameters = photon_query_parameters("price center", CAMPUS_BOUNDS)
    assert parameters == {
        "q": "price center",
        "bbox": "-117.25,32.86,-117.215,32.895",
        "limit": str(PHOTON_REQUESTED_RESULTS),
        "lang": "en",
        "osm_tag": ["!highway"],
    }


async def test_search_places_asks_photon_and_reads_its_answer():
    sent_requests: list[httpx.Request] = []

    def handle(request: httpx.Request) -> httpx.Response:
        """
        Record the request; answer with the sample Photon answer.

        :param request: the request sent to Photon.
        :returns: the sample answer.
        """
        sent_requests.append(request)
        return httpx.Response(200, json=photon_answer())

    async with fake_photon(handle) as client:
        suggestions = await search_places(
            client, SEARCH_URL, CAMPUS_BOUNDS, "price center"
        )
    assert [place.name for place in suggestions][0] == "Price Center"
    (sent_request,) = sent_requests
    assert str(sent_request.url).startswith(SEARCH_URL)
    assert ("q", "price center") in parse_qsl(sent_request.url.query.decode())


async def test_search_places_raises_on_an_error_status():
    async with fake_photon(lambda request: httpx.Response(500)) as client:
        with pytest.raises(httpx.HTTPStatusError):
            await search_places(client, SEARCH_URL, CAMPUS_BOUNDS, "rimac")


async def test_search_places_raises_on_an_answer_that_is_not_json():
    async with fake_photon(
        lambda request: httpx.Response(200, text="<html>busy</html>")
    ) as client:
        with pytest.raises(PlaceSearchError):
            await search_places(client, SEARCH_URL, CAMPUS_BOUNDS, "rimac")


@pytest.mark.parametrize("public_site_url", [None, ""])
def test_user_agent_names_the_app_without_a_public_site(public_site_url):
    assert place_search_user_agent(public_site_url) == PLACE_SEARCH_APP_NAME


def test_user_agent_names_the_app_and_its_site():
    assert (
        place_search_user_agent("https://events.example.edu")
        == "TritonEventFeed (+https://events.example.edu)"
    )


def test_headers_carry_the_user_agent():
    headers = place_search_headers("https://events.example.edu")
    assert headers == {
        USER_AGENT_HEADER: "TritonEventFeed (+https://events.example.edu)"
    }
