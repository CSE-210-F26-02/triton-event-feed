"""
Tests for places/photon.py: what the place and address searches share when
they ask Photon and read its GeoJSON answer.
"""

import httpx
import pytest

from places.photon import (
    PlaceSearchError,
    feature_parts,
    features_of,
    fetch_photon_answer,
    point_position,
    text_property,
)

SEARCH_URL = "https://photon.test/api/"


def point(longitude: object, latitude: object) -> dict[str, object]:
    """
    A GeoJSON Point geometry.

    :param longitude: its first coordinate.
    :param latitude: its second coordinate.
    :returns: the geometry.
    """
    return {"type": "Point", "coordinates": [longitude, latitude]}


def test_text_properties_are_trimmed_and_blank_ones_missing():
    properties = {"street": "  Gilman Drive ", "city": "  ", "postcode": 92093}
    assert text_property(properties, "street") == "Gilman Drive"
    assert text_property(properties, "city") is None
    assert text_property(properties, "postcode") is None
    assert text_property(properties, "country") is None


def test_reads_a_point_as_latitude_then_longitude():
    assert point_position(point(-117.23, 32.88)) == (32.88, -117.23)


@pytest.mark.parametrize(
    "geometry",
    [
        None,
        "Point",
        {"type": "LineString", "coordinates": [-117.23, 32.88]},
        {"type": "Point", "coordinates": [-117.23]},
        point(True, 32.88),
        point("-117.23", 32.88),
        point(float("nan"), 32.88),
        point(-117.23, 91),
        point(-181, 32.88),
    ],
)
def test_refuses_anything_but_a_valid_point(geometry):
    assert point_position(geometry) is None


def test_feature_parts_need_properties_and_a_point():
    feature = {"geometry": point(-117.23, 32.88), "properties": {"name": "x"}}
    assert feature_parts(feature) == ({"name": "x"}, (32.88, -117.23))
    assert feature_parts({**feature, "properties": None}) is None
    assert feature_parts({**feature, "geometry": None}) is None
    assert feature_parts(["not", "a", "feature"]) is None


def test_features_of_needs_a_feature_list():
    assert features_of({"features": [1, 2]}) == [1, 2]
    for answer in [None, [], {"features": "none"}, {"error": "busy"}]:
        with pytest.raises(PlaceSearchError):
            features_of(answer)


async def test_fetches_the_answer_with_the_parameters():
    sent_parameters = []

    def handle(request: httpx.Request) -> httpx.Response:
        """
        Record the query string; answer with no features.

        :param request: the request sent to Photon.
        :returns: an empty FeatureCollection.
        """
        sent_parameters.append(list(request.url.params.multi_items()))
        return httpx.Response(200, json={"features": []})

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(handle)
    ) as client:
        answer = await fetch_photon_answer(
            client, SEARCH_URL, {"q": "gilman", "layer": ["house", "street"]}
        )
    assert answer == {"features": []}
    assert sent_parameters == [
        [("q", "gilman"), ("layer", "house"), ("layer", "street")]
    ]


@pytest.mark.parametrize(
    ("response", "error"),
    [
        (httpx.Response(503), httpx.HTTPStatusError),
        (httpx.Response(200, text="not json"), PlaceSearchError),
    ],
)
async def test_a_failing_answer_raises(response, error):
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda request: response)
    ) as client:
        with pytest.raises(error):
            await fetch_photon_answer(client, SEARCH_URL, {"q": "gilman"})
