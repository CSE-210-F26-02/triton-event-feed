"""
Download accounts' DID documents, safely and within a hard deadline, and
remember recent ones so one document is not downloaded twice.

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): every account has
a permanent id, its DID, which points to a small JSON "DID document" (the
account's contact card: handle, account server and signing key). Where the
document lives depends on the DID's kind:

  * did:plc:... ids are listed in the public directory at plc.directory;
  * did:web:<domain> ids publish their document on that domain's website,
    at https://<domain>/.well-known/did.json.

A did:web id names any host its author likes, so before downloading from
one we check that the host is on the public internet (utils/netguard.py):
otherwise anyone could make this server fetch internal addresses (SSRF).

Two things read DID documents: the handle lookup (ingest/handles.py, to show
"by @tritonfood.bsky.social") and the signing-key lookup (did_documents.py,
to check service auth tokens). They share one DidDocumentFetcher, so its
cache serves both.

Why every lookup has a hard deadline: httpx's timeout is per phase (connect,
each read, each write), so a server that trickles a byte every second, or a
DNS lookup in the public-host check that never returns, could hold a lookup
(and the request waiting on it) open for many minutes. Each whole lookup,
DNS check included, is therefore cancelled after
DID_DOCUMENT_LOOKUP_DEADLINE_SECONDS and treated like any other failure.

Why not atproto_identity's resolvers (already installed with the SDK): its
AsyncDidPlcResolver and AsyncDidWebResolver each create their own
httpx.AsyncClient, so the injected client (the tests' fake network, and the
no-redirects client) cannot be used; they read the whole body with no size
cap; and they have no hook for the public-host check before a did:web
download. Honouring those guards would mean replacing their private
_client attribute, which is more fragile than the few lines below.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import unquote

import httpx
from cachetools import TTLCache

from utils.netguard import is_public_url

logger = logging.getLogger(__name__)

DEFAULT_PLC_URL = "https://plc.directory"
DID_PLC_PREFIX = "did:plc:"
DID_WEB_PREFIX = "did:web:"
# httpx's limit for each phase (connect, each read, each write).
REQUEST_TIMEOUT_SECONDS = 3.0
# The limit for a whole lookup, DNS check and body included (see above).
DID_DOCUMENT_LOOKUP_DEADLINE_SECONDS = 5.0
# DID documents are a few hundred bytes; anything far larger is refused.
MAX_DID_DOCUMENT_BYTES = 64 * 1024
# Signing keys can be rotated, so documents are cached for minutes, not
# hours (the handle lookup keeps its own longer cache of handles).
DID_DOCUMENT_CACHE_TTL_SECONDS = 300
DID_DOCUMENT_CACHE_MAX_SIZE = 10_000
HTTP_GET_METHOD = "GET"

# Checks that a URL is safe to fetch; async so DNS lookups do not block.
PublicUrlCheck = Callable[[str], Awaitable[bool]]


def did_document_url(did: str, plc_url: str = DEFAULT_PLC_URL) -> str | None:
    """
    Where to download an account's DID document (its contact card).

    :param did: the account id, either "did:plc:..." or "did:web:...".
    :param plc_url: the PLC directory (the public lookup service for
        did:plc ids).
    :returns: The document URL, or None.
    """
    if did.startswith(DID_PLC_PREFIX):
        return f"{plc_url}/{did}"
    if did.startswith(DID_WEB_PREFIX):
        host, *path = did.removeprefix(DID_WEB_PREFIX).split(":")
        host = unquote(host)
        if not host:
            return None
        if path:
            return f"https://{host}/{'/'.join(path)}/did.json"
        return f"https://{host}/.well-known/did.json"
    return None


async def is_public_url_async(url: str) -> bool:
    """
    is_public_url, run in a thread so its DNS lookup does not block.

    :param url: the URL about to be fetched.
    :returns: True when every address of its host is public.
    """
    return await asyncio.to_thread(is_public_url, url)


async def _read_capped_body(
    response: httpx.Response, max_bytes: int
) -> bytes | None:
    """
    Read a streamed response body, giving up as soon as it is too large.

    :param response: a response opened with client.stream.
    :param max_bytes: the largest body accepted.
    :returns: the body, or None when it is longer than max_bytes.
    """
    body = bytearray()
    async for chunk in response.aiter_bytes():
        body.extend(chunk)
        if len(body) > max_bytes:
            return None
    return bytes(body)


async def _download_did_document(
    client: httpx.AsyncClient, did: str, url: str
) -> dict[str, Any] | None:
    """
    GET a DID document URL (already checked) and decode it.

    :param client: the HTTP client to use (it must not follow redirects).
    :param did: the account's permanent id (for log messages).
    :param url: where the document lives.
    :returns: the decoded document, or None when it is too large or not a
        JSON object.
    :raises httpx.HTTPError: when the request fails or is not 2xx.
    :raises ValueError: when the body is not JSON.
    """
    async with client.stream(
        HTTP_GET_METHOD, url, timeout=REQUEST_TIMEOUT_SECONDS
    ) as response:
        response.raise_for_status()
        body = await _read_capped_body(response, MAX_DID_DOCUMENT_BYTES)
    if body is None:
        logger.info("DID document of %s is too large", did)
        return None
    document = json.loads(body)
    return document if isinstance(document, dict) else None


async def _fetch_did_document_unbounded(
    client: httpx.AsyncClient,
    did: str,
    plc_url: str,
    is_public: PublicUrlCheck,
) -> dict[str, Any] | None:
    """
    Check where an account's DID document lives, then download it, with no
    overall time limit (fetch_did_document adds one).

    :param client: the HTTP client to use (it must not follow redirects).
    :param did: the account's permanent id.
    :param plc_url: the PLC directory, trusted (it comes from our config).
    :param is_public: checks a did:web host is on the public internet.
    :returns: the decoded document, or None when it cannot be fetched.
    """
    url = did_document_url(did, plc_url)
    if url is None:
        return None
    if did.startswith(DID_WEB_PREFIX) and not await is_public(url):
        logger.warning("refusing to fetch %s: host is not public", did)
        return None
    try:
        return await _download_did_document(client, did, url)
    except (httpx.HTTPError, ValueError) as error:
        logger.info("DID document lookup failed for %s: %r", did, error)
        return None


async def fetch_did_document(
    client: httpx.AsyncClient,
    did: str,
    plc_url: str = DEFAULT_PLC_URL,
    is_public: PublicUrlCheck = is_public_url_async,
    deadline_seconds: float = DID_DOCUMENT_LOOKUP_DEADLINE_SECONDS,
) -> dict[str, Any] | None:
    """
    Download one account's DID document, giving up after deadline_seconds.

    :param client: the HTTP client to use (it must not follow redirects).
    :param did: the account's permanent id.
    :param plc_url: the PLC directory, trusted (it comes from our config).
    :param is_public: checks a did:web host is on the public internet.
    :param deadline_seconds: the most time the whole lookup may take,
        including the public-host check.
    :returns: the decoded document, or None when it cannot be fetched in
        time, is too large, is not JSON, or its host is not public.
    """
    try:
        async with asyncio.timeout(deadline_seconds):
            return await _fetch_did_document_unbounded(
                client, did, plc_url, is_public
            )
    except TimeoutError:
        logger.info(
            "DID document lookup for %s took over %s seconds",
            did,
            deadline_seconds,
        )
        return None


class DidDocumentFetcher:
    """
    Download DID documents, remembering recent ones briefly.

    One fetcher is shared by the handle lookup and the signing-key lookup,
    so a document is downloaded once for both. Only documents that were
    found are cached: a failed lookup is tried again next time.
    """

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        plc_url: str = DEFAULT_PLC_URL,
        is_public: PublicUrlCheck = is_public_url_async,
        ttl_seconds: float = DID_DOCUMENT_CACHE_TTL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
        deadline_seconds: float = DID_DOCUMENT_LOOKUP_DEADLINE_SECONDS,
    ) -> None:
        """
        Create a fetcher.

        :param client: HTTP client to use; None creates one that never
            follows redirects (a redirect could point anywhere).
        :param plc_url: the PLC directory.
        :param is_public: checks a did:web host is on the public internet.
        :param ttl_seconds: how long a found document is cached.
        :param clock: returns monotonic seconds (injected for tests).
        :param deadline_seconds: the most time one lookup may take.
        """
        self.client = client or httpx.AsyncClient(
            timeout=REQUEST_TIMEOUT_SECONDS, follow_redirects=False
        )
        self.plc_url, self.is_public = plc_url, is_public
        self.deadline_seconds = deadline_seconds
        # Expires documents after ttl_seconds (keys rotate) and drops the
        # least recently used one when full (cachetools; clock injected).
        self._cache: TTLCache[str, dict[str, Any]] = TTLCache(
            maxsize=DID_DOCUMENT_CACHE_MAX_SIZE, ttl=ttl_seconds, timer=clock
        )

    async def document(
        self, did: str, force_refresh: bool = False
    ) -> dict[str, Any] | None:
        """
        Return an account's DID document, from the cache unless refreshing.

        :param did: the account's permanent id.
        :param force_refresh: True skips the cache (the document may have
            changed since it was cached, e.g. a rotated key).
        :returns: the decoded document, or None when it cannot be found.
        """
        cached_document = None if force_refresh else self._cache.get(did)
        if cached_document is not None:
            return cached_document
        document = await fetch_did_document(
            self.client,
            did,
            self.plc_url,
            self.is_public,
            self.deadline_seconds,
        )
        if document is not None:
            self._cache[did] = document  # failures are never cached
        return document

    def forget(self, did: str) -> None:
        """
        Drop a cached document, so the next lookup downloads it again.

        :param did: the account's permanent id.
        """
        self._cache.pop(did, None)

    async def aclose(self) -> None:
        """
        Close the HTTP client (safe to call more than once).
        """
        await self.client.aclose()
