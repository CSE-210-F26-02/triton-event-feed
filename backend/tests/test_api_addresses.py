"""
Tests for GET /api/addresses (api/addresses.py): street address suggestions
for the compose form, answered from a faked place search service.
"""

from collections.abc import AsyncIterator, Callable

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import addresses, places
from api.addresses import (
    ADDRESS_QUERY_TOO_SHORT_DETAIL,
    ADDRESS_SEARCH_FAILED_DETAIL,
    MAX_ADDRESS_QUERY_LENGTH,
)
from models import BoundingBox
from tests.settings_factory import make_test_settings

ADDRESSES_PATH = "/api/addresses"
CAMPUS_BOUNDS = BoundingBox(
    west=-117.25, south=32.86, east=-117.215, north=32.895
)
# One address, as the place search service answers.
HOLIDAY_COURT_ANSWER = {
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "geometry": {
                "type": "Point",
                "coordinates": [-117.2329385, 32.8698155],
            },
            "properties": {
                "housenumber": "3251",
                "street": "Holiday Court",
                "city": "San Diego",
                "state": "California",
                "postcode": "92037",
                "country": "United States",
            },
        }
    ],
}

type Handler = Callable[[httpx.Request], httpx.Response]


def addresses_client(
    handle: Handler, bounds: BoundingBox | None = CAMPUS_BOUNDS
) -> TestClient:
    """
    A test client for an app serving only the addresses route, whose place
    search service is answered by handle.

    :param handle: answers each request sent to the place search service.
    :param bounds: PLACE_SEARCH_BOUNDS (the area preferred), or None.
    :returns: the client.
    """
    app = FastAPI()
    app.include_router(addresses.router)
    app.state.settings = make_test_settings(place_search_bounds=bounds)

    async def fake_place_search_client() -> AsyncIterator[httpx.AsyncClient]:
        """
        Open a client whose network is handle.

        :yields: the client.
        """
        async with httpx.AsyncClient(
            transport=httpx.MockTransport(handle)
        ) as client:
            yield client

    app.dependency_overrides[places.get_place_search_client] = (
        fake_place_search_client
    )
    return TestClient(app)


@pytest.mark.parametrize("bounds", [CAMPUS_BOUNDS, None])
def test_suggests_addresses_with_their_position_anywhere(bounds):
    sent_parameters: list[httpx.QueryParams] = []

    def handle(request: httpx.Request) -> httpx.Response:
        """
        Record the query string; answer with Holiday Court.

        :param request: the request sent to the place search service.
        :returns: HOLIDAY_COURT_ANSWER.
        """
        sent_parameters.append(request.url.params)
        return httpx.Response(200, json=HOLIDAY_COURT_ANSWER)

    client = addresses_client(handle, bounds)
    response = client.get(ADDRESSES_PATH, params={"q": " 3251 holiday "})
    assert response.status_code == 200
    assert response.json() == [
        {
            "address": (
                "3251 Holiday Court, San Diego, California 92037,"
                " United States"
            ),
            "lat": 32.8698155,
            "lng": -117.2329385,
        }
    ]
    (parameters,) = sent_parameters
    assert parameters["q"] == "3251 holiday"
    assert "bbox" not in parameters
    assert ("lat" in parameters) is (bounds is not None)


@pytest.mark.parametrize("query", ["", "ab", "  c  "])
def test_refuses_a_query_too_short_to_be_useful(query):
    client = addresses_client(
        lambda request: httpx.Response(200, json=HOLIDAY_COURT_ANSWER)
    )
    response = client.get(ADDRESSES_PATH, params={"q": query})
    assert response.status_code == 422


def test_reports_a_query_of_spaces_around_short_text():
    client = addresses_client(
        lambda request: httpx.Response(200, json=HOLIDAY_COURT_ANSWER)
    )
    response = client.get(ADDRESSES_PATH, params={"q": "   ab   "})
    assert response.json()["detail"] == ADDRESS_QUERY_TOO_SHORT_DETAIL


def test_refuses_an_overlong_query():
    client = addresses_client(
        lambda request: httpx.Response(200, json=HOLIDAY_COURT_ANSWER)
    )
    overlong_query = "x" * (MAX_ADDRESS_QUERY_LENGTH + 1)
    response = client.get(ADDRESSES_PATH, params={"q": overlong_query})
    assert response.status_code == 422


def raise_connect_error(request: httpx.Request) -> httpx.Response:
    """
    A place search service that cannot be reached.

    :param request: the request sent to it.
    :returns: never returns.
    :raises httpx.ConnectError: always.
    """
    raise httpx.ConnectError("unreachable", request=request)


@pytest.mark.parametrize(
    "handle",
    [
        raise_connect_error,
        lambda request: httpx.Response(503),
        lambda request: httpx.Response(200, json={"error": "busy"}),
    ],
)
def test_reports_a_failing_search_service_as_a_bad_gateway(handle):
    response = addresses_client(handle).get(
        ADDRESSES_PATH, params={"q": "3251 holiday"}
    )
    assert response.status_code == 502
    assert response.json()["detail"] == ADDRESS_SEARCH_FAILED_DETAIL
