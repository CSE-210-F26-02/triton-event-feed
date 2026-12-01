"""
GET /oauth-client-metadata.json: the app's OAuth client metadata document.

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): "Log in with
Bluesky" uses AT Protocol OAuth. Our app is identified to the user's account
server (their PDS) by a URL, its "client id", and the PDS downloads that URL to
learn who we are: our name, where it may send the user back after they approve
(redirect URIs) and which permissions (scopes) we may ask for. This route
serves that document.

The fields come from shared/oauth-client-metadata.json at the repo root, the
one place they are defined (the frontend reads the same file for the scope).
Its "{SITE_URL}" placeholders are replaced by the site's public address,
Settings.public_site_url (from PRODUCTION_SITE_URL). Without one (local
development) the route answers 404:
locally the frontend uses a "loopback" client id instead, which carries the
same information itself because a PDS cannot download a document from a
developer's machine.
"""

from __future__ import annotations

import json
from functools import cache
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import JSONResponse

from api.deps import get_app_settings
from config import Settings

router = APIRouter()

# The URL path the frontend builds its production client id from
# (OAUTH_CLIENT_METADATA_PATH in frontend/src/login/oauthClientAdapter.js).
CLIENT_METADATA_PATH = "/oauth-client-metadata.json"

# backend/api/oauth.py -> parents[2] is the repo root (/srv in the Docker
# image, which copies shared/ to the same relative place). shared/ holds the
# files both the frontend and the backend read, like lexicons/.
CLIENT_METADATA_TEMPLATE_PATH = (
    Path(__file__).resolve().parents[2]
    / "shared"
    / "oauth-client-metadata.json"
)

# Stands for the site's public address in the template.
SITE_URL_PLACEHOLDER = "{SITE_URL}"


# PDSes may re-download the document; an hour keeps that cheap but lets a
# changed deployment take effect the same day.
CACHE_CONTROL = "public, max-age=3600"

NO_PUBLIC_SITE_MESSAGE = (
    "OAuth client metadata is only published in production, where "
    "PRODUCTION_SITE_URL is set; local development uses a loopback client id"
)


@cache
def load_client_metadata_template(
    path: Path = CLIENT_METADATA_TEMPLATE_PATH,
) -> dict[str, Any]:
    """
    Read the client metadata template (once per path; it never changes
    while the server runs). Callers must not modify the result:
    build_client_metadata returns a filled-in copy instead.

    :param path: the template file.
    :returns: the template, with its "{SITE_URL}" placeholders still in it.
    :raises OSError: when the file is missing.
    :raises ValueError: when it is not a JSON object.
    """
    with path.open(encoding="utf-8") as template_file:
        template = json.load(template_file)
    if not isinstance(template, dict):
        raise ValueError(f"{path} must contain a JSON object")
    return template


def fill_in_site_url(value: Any, site_url: str) -> Any:
    """
    Replace every "{SITE_URL}" placeholder in a JSON value, at any depth.

    :param value: a template value (dict, list, string, number, ...).
    :param site_url: the site's public address, without a trailing "/".
    :returns: a copy of value with the placeholders filled in.
    """
    if isinstance(value, str):
        return value.replace(SITE_URL_PLACEHOLDER, site_url)
    if isinstance(value, list):
        return [fill_in_site_url(item, site_url) for item in value]
    if isinstance(value, dict):
        return {
            key: fill_in_site_url(item, site_url)
            for key, item in value.items()
        }
    return value


def build_client_metadata(
    template: dict[str, Any], site_url: str
) -> dict[str, Any]:
    """
    The client metadata document for one deployment.

    :param template: the template from load_client_metadata_template().
    :param site_url: the site's public address, without a trailing "/".
    :returns: the document, whose client_id is its own public URL.
    """
    return fill_in_site_url(template, site_url)


@router.get(CLIENT_METADATA_PATH)
def client_metadata(
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> JSONResponse:
    """
    Serve the OAuth client metadata document.

    :param settings: the validated backend settings.
    :returns: the document, cacheable for an hour.
    :raises HTTPException: 404 when the site has no public address (local
        development).
    """
    site_url = settings.public_site_url
    if site_url is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, NO_PUBLIC_SITE_MESSAGE)
    document = build_client_metadata(load_client_metadata_template(), site_url)
    return JSONResponse(document, headers={"Cache-Control": CACHE_CONTROL})
