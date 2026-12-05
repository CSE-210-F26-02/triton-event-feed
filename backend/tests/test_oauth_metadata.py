"""
Tests for GET /oauth-client-metadata.json (api/oauth.py), the document that
identifies our app to a user's PDS during "Log in with Bluesky" (OAuth).
"""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import oauth
from api.oauth import (
    CLIENT_METADATA_PATH,
    SITE_URL_PLACEHOLDER,
    build_client_metadata,
    fill_in_site_url,
    load_client_metadata_template,
)
from tests.settings_factory import make_test_settings

SITE_URL = "https://events.example.edu"
PRODUCTION = make_test_settings(
    is_prod=True, cors_allowed_origins=[SITE_URL], public_site_url=SITE_URL
)

# Permissions the app needs: log in, write its own four record types, and get
# service auth tokens that prove who is reading notifications.
EXPECTED_SCOPES = {
    "atproto",
    "repo:app.communitymap.event",
    "repo:app.communitymap.group",
    "repo:app.communitymap.listener",
    "repo:app.communitymap.subscription",
    "rpc:app.communitymap.getNotifications?aud=*",
}


def client_for(settings):
    """
    An HTTP test client for an app with only the OAuth metadata route.

    :param settings: the settings the route sees.
    :returns: the client.
    """
    app = FastAPI()
    app.include_router(oauth.router)
    app.state.settings = settings
    return TestClient(app)


def test_template_describes_a_browser_oauth_client():
    template = load_client_metadata_template()
    assert set(template["scope"].split()) == EXPECTED_SCOPES
    assert template["application_type"] == "web"
    # A browser cannot keep a secret, so it is a public client ("none") whose
    # tokens are bound to a key in the browser (DPoP).
    assert template["token_endpoint_auth_method"] == "none"
    assert template["dpop_bound_access_tokens"] is True
    assert set(template["grant_types"]) == {
        "authorization_code",
        "refresh_token",
    }
    assert template["response_types"] == ["code"]
    assert template["client_id"].startswith(SITE_URL_PLACEHOLDER)


def test_template_is_read_once_and_shared_with_the_frontend():
    assert load_client_metadata_template() is load_client_metadata_template()
    assert oauth.CLIENT_METADATA_TEMPLATE_PATH.parent.name == "shared"


def test_build_client_metadata_does_not_modify_the_cached_template():
    template = load_client_metadata_template()
    build_client_metadata(template, SITE_URL)
    assert template["client_id"].startswith(SITE_URL_PLACEHOLDER)


def test_fill_in_site_url_replaces_placeholders_at_any_depth():
    template = {
        "client_id": "{SITE_URL}/x.json",
        "redirect_uris": ["{SITE_URL}/"],
        "nested": {"keep": 1, "uri": "{SITE_URL}"},
        "flag": True,
    }
    assert fill_in_site_url(template, SITE_URL) == {
        "client_id": f"{SITE_URL}/x.json",
        "redirect_uris": [f"{SITE_URL}/"],
        "nested": {"keep": 1, "uri": SITE_URL},
        "flag": True,
    }


def test_build_client_metadata_leaves_no_placeholder():
    document = build_client_metadata(load_client_metadata_template(), SITE_URL)
    assert SITE_URL_PLACEHOLDER not in str(document)


def test_route_serves_the_document_in_production():
    response = client_for(PRODUCTION).get(CLIENT_METADATA_PATH)
    assert response.status_code == 200
    document = response.json()
    # The client id is the URL the document is served at.
    assert document["client_id"] == f"{SITE_URL}{CLIENT_METADATA_PATH}"
    assert document["client_uri"] == SITE_URL
    assert document["redirect_uris"] == [f"{SITE_URL}/"]
    assert set(document["scope"].split()) == EXPECTED_SCOPES
    assert response.headers["cache-control"].startswith("public")


@pytest.mark.parametrize(
    "settings",
    [
        make_test_settings(),
        make_test_settings(is_prod=True, cors_allowed_origins=[]),
    ],
)
def test_route_is_404_without_a_public_site(settings):
    response = client_for(settings).get(CLIENT_METADATA_PATH)
    assert response.status_code == 404
    assert "loopback" in response.json()["detail"]
