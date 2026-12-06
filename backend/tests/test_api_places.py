"""
Tests for GET /api/places (api/places.py): place suggestions for the
compose form, answered from a faked place search service.
"""

from collections.abc import AsyncIterator, Callable

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import places
from api.places import (
    MAX_PLACE_QUERY_LENGTH,
    PLACE_QUERY_TOO_SHORT_DETAIL,
    PLACE_SEARCH_FAILED_DETAIL,
    PLACE_SEARCH_OFF_DETAIL,
)
from models import BoundingBox
from tests.settings_factory import make_test_settings

CAMPUS_BOUNDS = BoundingBox(
    west=-117.25, south=32.86, east=-117.215, north=32.895
)
PLACES_PATH = "/api/places"

# One campus place, as the place search service answers.
CENTER_HALL_ANSWER = {
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "geometry": {
                "type": "Point",
                "coordinates": [-117.2373006, 32.8776707],
            },
            "properties": {
                "name": "Center Hall",
                "street": "Rupertus Lane",
                "osm_value": "university",
            },
        }
    ],
}

type Handler = Callable[[httpx.Request], httpx.Response]


def places_client(
    handle: Handler, bounds: BoundingBox | None = CAMPUS_BOUNDS
) -> TestClient:
    """
    A test client for an app serving only the places route, whose place
    search service is answered by handle.

    :param handle: answers each request sent to the place search service.
    :param bounds: PLACE_SEARCH_BOUNDS; None turns place search off.
    :returns: the client.
    """
    app = FastAPI()
    app.include_router(places.router)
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


def answer_with(payload: object) -> Handler:
    """
    A place search service that always answers with payload.

    :param payload: the JSON answer.
    :returns: the handler.
    """
    return lambda request: httpx.Response(200, json=payload)


def test_suggests_the_matching_campus_places():
    client = places_client(answer_with(CENTER_HALL_ANSWER))
    response = client.get(PLACES_PATH, params={"q": "  center hall "})
    assert response.status_code == 200
    assert response.json() == [
        {
            "name": "Center Hall",
            "address": "Rupertus Lane",
            "lat": 32.8776707,
            "lng": -117.2373006,
            "kind": "university",
        }
    ]


def test_sends_the_trimmed_query():
    sent_queries: list[str | None] = []

    def handle(request: httpx.Request) -> httpx.Response:
        """
        Record the query sent to the place search service; find nothing.

        :param request: the request sent to it.
        :returns: an answer without places.
        """
        sent_queries.append(request.url.params.get("q"))
        return httpx.Response(200, json={"features": []})

    response = places_client(handle).get(PLACES_PATH, params={"q": " rimac "})
    assert response.json() == []
    assert sent_queries == ["rimac"]


@pytest.mark.parametrize("query", ["", "a", "  b  "])
def test_refuses_a_query_too_short_to_be_useful(query):
    client = places_client(answer_with(CENTER_HALL_ANSWER))
    response = client.get(PLACES_PATH, params={"q": query})
    assert response.status_code == 422


def test_reports_a_query_of_spaces_around_one_letter():
    client = places_client(answer_with(CENTER_HALL_ANSWER))
    response = client.get(PLACES_PATH, params={"q": "  b  "})
    assert response.json()["detail"] == PLACE_QUERY_TOO_SHORT_DETAIL


def test_refuses_a_missing_or_overlong_query():
    client = places_client(answer_with(CENTER_HALL_ANSWER))
    assert client.get(PLACES_PATH).status_code == 422
    overlong_query = "x" * (MAX_PLACE_QUERY_LENGTH + 1)
    response = client.get(PLACES_PATH, params={"q": overlong_query})
    assert response.status_code == 422


def test_is_unavailable_when_no_area_is_configured():
    client = places_client(answer_with(CENTER_HALL_ANSWER), bounds=None)
    response = client.get(PLACES_PATH, params={"q": "center hall"})
    assert response.status_code == 503
    assert response.json()["detail"] == PLACE_SEARCH_OFF_DETAIL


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
        answer_with({"error": "busy"}),
    ],
)
def test_reports_a_failing_place_search_service_as_a_bad_gateway(handle):
    response = places_client(handle).get(PLACES_PATH, params={"q": "rimac"})
    assert response.status_code == 502
    assert response.json()["detail"] == PLACE_SEARCH_FAILED_DETAIL


@pytest.mark.parametrize(
    ("public_site_url", "expected_user_agent"),
    [
        (None, "TritonEventFeed"),
        (
            "https://events.example.edu",
            "TritonEventFeed (+https://events.example.edu)",
        ),
    ],
)
async def test_the_real_client_names_the_app_and_closes(
    public_site_url, expected_user_agent
):
    # Photon answers 403 Forbidden to httpx's default User-Agent, so the
    # real client (not the faked one above) must name the app.
    settings = make_test_settings(public_site_url=public_site_url)
    client_dependency = places.get_place_search_client(settings)
    client = await anext(client_dependency)
    assert isinstance(client, httpx.AsyncClient)
    assert client.headers["User-Agent"] == expected_user_agent
    await client_dependency.aclose()
    assert client.is_closed
