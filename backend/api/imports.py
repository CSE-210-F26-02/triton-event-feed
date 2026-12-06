"""
POST /api/import/ical: import events from an iCalendar feed on demand.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from typing import Annotated
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, field_validator

from api.deps import get_notifier, get_store
from ingest.ical import InvalidCalendarFeedError, import_feed
from notify.base import Notifier
from store.base import EventStore
from utils.netguard import UnsafeUrlError, UrlGuard, is_public_url

router = APIRouter(prefix="/api")

ALLOWED_URL_SCHEMES = ("http", "https")


class IcalImportRequest(BaseModel):
    """
    Body of POST /api/import/ical.
    """

    url: str

    @field_validator("url")
    @classmethod
    def _http_only(cls, url: str) -> str:
        """
        Accept only http(s) URLs that name a host.

        :param url: the requested feed URL (untrusted).
        :returns: the URL without surrounding whitespace.
        :raises ValueError: when it is not an http(s) URL with a host.
        """
        parts = urlsplit(url.strip())
        if parts.scheme not in ALLOWED_URL_SCHEMES or not parts.hostname:
            raise ValueError("url must be an http(s) URL")
        return url.strip()


class IcalImportResponse(BaseModel):
    """
    Response of POST /api/import/ical.
    """

    imported: int


async def get_http_client() -> AsyncIterator[httpx.AsyncClient]:
    """
    Open an HTTP client for one request, closing it afterwards.

    :yields: the client.
    """
    async with httpx.AsyncClient() as client:
        yield client


def get_url_guard() -> UrlGuard:
    """
    Return the check that refuses URLs pointing at private hosts.

    Tests override this dependency so they can import from a local server.

    :returns: a function that is True for URLs on public hosts.
    """
    return is_public_url


@router.post("/import/ical")
async def import_ical(
    body: IcalImportRequest,
    url_guard: Annotated[UrlGuard, Depends(get_url_guard)],
    store: Annotated[EventStore, Depends(get_store)],
    notifier: Annotated[Notifier, Depends(get_notifier)],
    client: Annotated[httpx.AsyncClient, Depends(get_http_client)],
) -> IcalImportResponse:
    """
    Fetch an iCal feed and index its current events.

    :param body: the JSON body, holding the feed's url.
    :param url_guard: refuses URLs that point at private hosts (SSRF guard);
        applied to the URL and to every redirect the feed answers with.
    :param store: the event index.
    :param notifier: tells subscribers about changed events.
    :param client: the HTTP client that downloads the feed.
    :returns: how many events were imported.
    :raises HTTPException: 422 when the URL or a redirect points at a
        private host, 502 when the feed cannot be fetched or is not an
        iCalendar file.
    """
    try:
        imported_count = await import_feed(
            body.url, store, notifier, client, url_guard=url_guard
        )
    except UnsafeUrlError as error:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "url must point to a public host",
        ) from error
    except httpx.HTTPError as error:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, f"could not fetch feed: {error}"
        ) from error
    except InvalidCalendarFeedError as error:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, "feed is not a valid iCalendar file"
        ) from error
    return IcalImportResponse(imported=imported_count)
