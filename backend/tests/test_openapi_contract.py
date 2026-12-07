"""
The OpenAPI reference (/openapi.json, shown at /docs) is the HTTP contract
(docs CONTRACTS.md): check that it names the schema of every main payload.
"""

import pytest

from main import create_app
from tests.settings_factory import make_test_settings

JSON_MEDIA_TYPE = "application/json"
SCHEMA_REFERENCE_PREFIX = "#/components/schemas/"


@pytest.fixture
def openapi_document(tmp_path) -> dict:
    """
    The OpenAPI document of the fully wired app.

    :param tmp_path: a folder for the app's database.
    :returns: the document, as /openapi.json serves it.
    """
    settings = make_test_settings(database_path=str(tmp_path / "t.db"))
    return create_app(settings, background=False).openapi()


def success_schema(openapi_document: dict, path: str, method: str) -> dict:
    """
    The schema of a route's 200 (JSON) response.

    :param openapi_document: the OpenAPI document.
    :param path: the route's path, e.g. "/api/events".
    :param method: the HTTP method, lower case.
    :returns: the response's schema object.
    """
    responses = openapi_document["paths"][path][method]["responses"]
    return responses["200"]["content"][JSON_MEDIA_TYPE]["schema"]


@pytest.mark.parametrize(
    ("path", "method", "expected_schema"),
    [
        ("/api/events", "get", {"$ref": "#/components/schemas/EventPage"}),
        (
            "/api/event",
            "get",
            {"$ref": "#/components/schemas/EventDetailView"},
        ),
        (
            "/api/tags",
            "get",
            {"items": {"$ref": "#/components/schemas/Count"}},
        ),
        (
            "/api/groups",
            "get",
            {"items": {"$ref": "#/components/schemas/Count"}},
        ),
        (
            "/api/groups/records",
            "get",
            {"items": {"$ref": "#/components/schemas/GroupView"}},
        ),
        ("/api/group", "get", {"$ref": "#/components/schemas/GroupView"}),
        (
            "/api/places",
            "get",
            {"items": {"$ref": "#/components/schemas/PlaceSuggestion"}},
        ),
        (
            "/api/addresses",
            "get",
            {"items": {"$ref": "#/components/schemas/AddressSuggestion"}},
        ),
        (
            "/api/notifications",
            "get",
            {"items": {"$ref": "#/components/schemas/Notification"}},
        ),
        (
            "/api/notifications/stream-ticket",
            "post",
            {"$ref": "#/components/schemas/StreamTicketResponse"},
        ),
    ],
)
def test_every_main_route_names_its_response_schema(
    openapi_document, path, method, expected_schema
):
    schema = success_schema(openapi_document, path, method)
    assert expected_schema.items() <= schema.items()


def test_the_event_schemas_list_the_flat_wire_keys(openapi_document):
    schemas = openapi_document["components"]["schemas"]
    event_keys = set(schemas["EventView"]["properties"])
    assert {
        "uri", "cid", "authorDid", "authorHandle", "source", "sourceUrl",
        "indexedAt", "updatedAt", "name", "description", "startsAt",
        "endsAt", "location", "tags", "group", "createdAt", "status",
        "groupName",
    } == event_keys  # fmt: skip
    assert schemas["EventView"]["properties"]["status"]["enum"] == [
        "upcoming", "live", "ending_soon", "ended",
    ]  # fmt: skip
    assert "updates" in schemas["EventDetailView"]["properties"]
    assert set(schemas["EventPage"]["properties"]) == {"events", "cursor"}
    assert set(schemas["EventUpdateView"]["properties"]) == {
        "text", "sourceUri", "createdAt",
    }  # fmt: skip


def test_the_notification_schema_keeps_the_subscriber_id_key(
    openapi_document,
):
    schemas = openapi_document["components"]["schemas"]
    notification_keys = set(schemas["Notification"]["properties"])
    assert "subscriberId" in notification_keys
    assert "subscriberDid" not in notification_keys
    assert set(schemas["StreamTicketResponse"]["properties"]) == {
        "ticket", "expiresInSeconds",
    }  # fmt: skip


def test_cached_routes_document_their_304_answer(openapi_document):
    for path in ("/api/events", "/api/event", "/api/tags", "/api/groups"):
        responses = openapi_document["paths"][path]["get"]["responses"]
        assert "304" in responses, path


def test_the_event_uri_parameter_is_bounded(openapi_document):
    [uri_parameter] = openapi_document["paths"]["/api/event"]["get"][
        "parameters"
    ]
    assert uri_parameter["name"] == "uri"
    assert uri_parameter["schema"]["maxLength"] == 1000
