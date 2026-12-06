"""
GET /api/addresses?q=: street addresses anywhere matching what a host typed,
with their map position, for the compose form's "Address" suggestions
(picking one fills in the event's coordinates). The search itself is
places/address_search.py; it asks the same Photon instance as the place
search, with the same client (api/places.py's get_place_search_client).
"""

from __future__ import annotations

import logging
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, status

from api.deps import get_app_settings
from api.places import get_place_search_client
from config import Settings
from places.address_search import AddressSuggestion, search_addresses
from places.photon import PlaceSearchError

router = APIRouter(prefix="/api")

logger = logging.getLogger(__name__)

# Shortest and longest search accepted, in characters after trimming. Two
# characters match too much to be useful; an address fits in the longest
# (an event's address may have up to 300 characters, lexicons/).
MIN_ADDRESS_QUERY_LENGTH = 3
MAX_ADDRESS_QUERY_LENGTH = 300

ADDRESS_SEARCH_FAILED_DETAIL = "address search is unavailable"
ADDRESS_QUERY_TOO_SHORT_DETAIL = (
    f"q must have at least {MIN_ADDRESS_QUERY_LENGTH} characters"
    " besides spaces"
)


@router.get(
    "/addresses",
    responses={
        status.HTTP_502_BAD_GATEWAY: {
            "description": ADDRESS_SEARCH_FAILED_DETAIL
        },
    },
)
async def list_addresses(
    typed_query: Annotated[
        str,
        Query(
            alias="q",
            min_length=MIN_ADDRESS_QUERY_LENGTH,
            max_length=MAX_ADDRESS_QUERY_LENGTH,
            description="What the host typed, e.g. '3251 holiday ct'.",
        ),
    ],
    settings: Annotated[Settings, Depends(get_app_settings)],
    client: Annotated[httpx.AsyncClient, Depends(get_place_search_client)],
) -> list[AddressSuggestion]:
    """
    Suggest street addresses anywhere matching ?q=, those near the
    deployment's area (PLACE_SEARCH_BOUNDS, when set) first.

    :param typed_query: ?q=, what the host typed (untrusted).
    :param settings: the backend settings: where to search, and which area
        to prefer.
    :param client: the HTTP client that asks the place search service.
    :returns: the matching addresses, best match first (empty when none
        match).
    :raises HTTPException: 422 when q is too short once trimmed, 502 when
        the place search service fails.
    """
    query = typed_query.strip()
    if len(query) < MIN_ADDRESS_QUERY_LENGTH:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            ADDRESS_QUERY_TOO_SHORT_DETAIL,
        )
    try:
        return await search_addresses(
            client,
            settings.place_search_url,
            query,
            settings.place_search_bounds,
        )
    except (httpx.HTTPError, PlaceSearchError) as error:
        logger.warning(f"Address search failed: {error}")
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, ADDRESS_SEARCH_FAILED_DETAIL
        ) from error
