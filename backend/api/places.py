"""
GET /api/places?q=: places in the deployment's area (the campus) whose name
matches what a host typed, with their map position, for the compose form's
"Location name" suggestions. Campus building codes and room numbers ("WLH
2005") are understood too. Which places are offered is decided in
places/campus_place_search.py; the map search is places/place_search.py.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncGenerator
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status

from api.deps import get_app_settings, get_campus_building_directory
from config import Settings
from places.campus_place_search import suggest_campus_places
from places.photon import PlaceSearchError, place_search_headers
from places.place_search import PlaceSuggestion, search_places
from store.base import CampusBuildingDirectory

router = APIRouter(prefix="/api")

logger = logging.getLogger(__name__)

# Shortest and longest search accepted, in characters after trimming. One
# letter matches too much to be useful; no place name comes near the
# longest.
MIN_PLACE_QUERY_LENGTH = 2
MAX_PLACE_QUERY_LENGTH = 100

PLACE_SEARCH_OFF_DETAIL = "place search is not configured"
PLACE_SEARCH_FAILED_DETAIL = "place search is unavailable"
PLACE_QUERY_TOO_SHORT_DETAIL = (
    f"q must have at least {MIN_PLACE_QUERY_LENGTH} characters besides spaces"
)


async def get_place_search_client(
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> AsyncGenerator[httpx.AsyncClient]:
    """
    Open an HTTP client for one place search, closing it afterwards. It
    names this app in its User-Agent, which Photon requires. Tests override
    this dependency with a client whose network is faked.

    :param settings: the backend settings (for the site's public address).
    :yields: the client.
    """
    headers = place_search_headers(settings.public_site_url)
    async with httpx.AsyncClient(headers=headers) as client:
        yield client


@router.get(
    "/places",
    responses={
        status.HTTP_502_BAD_GATEWAY: {
            "description": PLACE_SEARCH_FAILED_DETAIL
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": PLACE_SEARCH_OFF_DETAIL
        },
    },
)
async def list_places(
    typed_query: Annotated[
        str,
        Query(
            alias="q",
            min_length=MIN_PLACE_QUERY_LENGTH,
            max_length=MAX_PLACE_QUERY_LENGTH,
            description="What the host typed, e.g. 'price center'.",
        ),
    ],
    settings: Annotated[Settings, Depends(get_app_settings)],
    client: Annotated[httpx.AsyncClient, Depends(get_place_search_client)],
    directory: Annotated[
        CampusBuildingDirectory, Depends(get_campus_building_directory)
    ],
) -> list[PlaceSuggestion]:
    """
    Suggest places in the deployment's area whose name matches ?q=, and
    classrooms written as a building code and a room ("WLH 2005").

    :param typed_query: ?q=, what the host typed (untrusted).
    :param settings: the backend settings: where to search, and in which
        area.
    :param client: the HTTP client that asks the place search service.
    :param directory: the campus buildings, by code and name.
    :returns: the matching places, best match first (empty when none match).
    :raises HTTPException: 422 when q is too short once trimmed, 503 when
        place search is off (PLACE_SEARCH_BOUNDS unset), 502 when the place
        search service fails.
    """
    query = typed_query.strip()
    if len(query) < MIN_PLACE_QUERY_LENGTH:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, PLACE_QUERY_TOO_SHORT_DETAIL
        )
    bounds = settings.place_search_bounds
    if bounds is None:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, PLACE_SEARCH_OFF_DETAIL
        )
    try:
        return await suggest_campus_places(
            query,
            bounds,
            directory,
            lambda text: search_places(
                client, settings.place_search_url, bounds, text
            ),
        )
    except (httpx.HTTPError, PlaceSearchError) as error:
        logger.warning(f"Place search failed: {error}")
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, PLACE_SEARCH_FAILED_DETAIL
        ) from error
