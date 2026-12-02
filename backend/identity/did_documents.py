"""
Download an account's DID document, and read its signing key.

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): every account has
a permanent id, its DID, which points to a small JSON "DID document". The
document names the account's handle, its account server (PDS) and its
signing key ("#atproto"), the key that signs everything the account
publishes, including service auth tokens (service_auth.py). Where the
document lives depends on the DID's kind:

  * did:plc:... ids are listed in the public directory at plc.directory;
  * did:web:<domain> ids publish their document on that domain's website,
    at https://<domain>/.well-known/did.json.

A did:web id names any host its author likes, so before downloading from
one we check that the host is on the public internet (utils/netguard.py):
otherwise anyone could make this server fetch internal addresses (SSRF).
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any
from urllib.parse import unquote

import httpx
from atproto_core.did_doc import DidDocument
from cachetools import TTLCache

from utils.netguard import is_public_url

logger = logging.getLogger(__name__)

DEFAULT_PLC_URL = "https://plc.directory"
DID_PLC_PREFIX = "did:plc:"
DID_WEB_PREFIX = "did:web:"
REQUEST_TIMEOUT_SECONDS = 3.0
# DID documents are a few hundred bytes; anything far larger is refused.
MAX_DID_DOCUMENT_BYTES = 64 * 1024
# Signing keys can be rotated, so they are cached for minutes, not hours.
SIGNING_KEY_CACHE_TTL_SECONDS = 300
SIGNING_KEY_CACHE_MAX_SIZE = 10_000

# Checks that a URL is safe to fetch; async so DNS lookups do not block.
PublicUrlCheck = Callable[[str], Awaitable[bool]]


# What the SDK raises for a document it cannot read: pydantic's
# ValidationError (a ValueError) for wrong shapes, TypeError for a document
# that is not a dict, and ValueError from get_did_key for unknown key types.
_MALFORMED_DOCUMENT_ERRORS = (ValueError, TypeError)


class SigningKeyUnavailable(Exception):
    """
    The account's signing key could not be found (no document, or no key).
    """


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


async def fetch_did_document(
    client: httpx.AsyncClient,
    did: str,
    plc_url: str = DEFAULT_PLC_URL,
    is_public: PublicUrlCheck = is_public_url_async,
) -> dict[str, Any] | None:
    """
    Download one account's DID document.

    :param client: the HTTP client to use (it must not follow redirects).
    :param did: the account's permanent id.
    :param plc_url: the PLC directory, trusted (it comes from our config).
    :param is_public: checks a did:web host is on the public internet.
    :returns: the decoded document, or None when it cannot be fetched, is
        too large, is not JSON, or its host is not public.
    """
    url = did_document_url(did, plc_url)
    if url is None:
        return None
    if did.startswith(DID_WEB_PREFIX) and not await is_public(url):
        logger.warning("refusing to fetch %s: host is not public", did)
        return None
    try:
        response = await client.get(url, timeout=REQUEST_TIMEOUT_SECONDS)
        response.raise_for_status()
        if len(response.content) > MAX_DID_DOCUMENT_BYTES:
            logger.info("DID document of %s is too large", did)
            return None
        document = response.json()
    except (httpx.HTTPError, ValueError) as error:
        logger.info("DID document lookup failed for %s: %r", did, error)
        return None
    return document if isinstance(document, dict) else None


def signing_key_from_did_document(
    document: dict[str, Any], did: str
) -> str | None:
    """
    Read the account's "#atproto" signing key out of its DID document.

    :param document: the decoded DID document (untrusted).
    :param did: the DID it was fetched for; a document about another DID
        is not trusted.
    :returns: the key as a did:key string (what atproto_crypto verifies
        with), or None when the document has no usable key.
    """
    try:
        parsed = DidDocument.from_dict(document)
        if parsed.id != did:
            logger.info("DID document for %s names %s instead", did, parsed.id)
            return None
        # Raises ValueError for key types the SDK cannot turn into did:key.
        return parsed.get_did_key()
    except _MALFORMED_DOCUMENT_ERRORS as error:
        logger.info("malformed DID document for %s: %r", did, error)
        return None


def handle_from_did_document(document: Any) -> str | None:
    """
    Read the account's handle out of its DID document, with the SDK's
    DidDocument.get_handle (the first "alsoKnownAs" entry starting with
    "at://", e.g. "at://tritonfood.bsky.social" gives
    "tritonfood.bsky.social").

    :param document: the decoded DID document (untrusted; may be malformed).
    :returns: the handle, or None when the document is malformed or names
        no handle.
    """
    try:
        handle = DidDocument.from_dict(document).get_handle()
    except _MALFORMED_DOCUMENT_ERRORS:
        return None
    return handle or None


class SigningKeyResolver:
    """
    Look up accounts' signing keys, remembering recent answers briefly.

    This production resolver only ever reads DID documents from the
    network. DevSigningKeyResolver (dev mode only) can also be handed
    documents directly.
    """

    def __init__(
        self,
        client: httpx.AsyncClient | None = None,
        plc_url: str = DEFAULT_PLC_URL,
        is_public: PublicUrlCheck = is_public_url_async,
        ttl_seconds: float = SIGNING_KEY_CACHE_TTL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """
        Create a resolver.

        :param client: HTTP client to use; None creates one that never
            follows redirects (a redirect could point anywhere).
        :param plc_url: the PLC directory.
        :param is_public: checks a did:web host is on the public internet.
        :param ttl_seconds: how long a found key is cached.
        :param clock: returns monotonic seconds (injected for tests).
        """
        self.client = client or httpx.AsyncClient(
            timeout=REQUEST_TIMEOUT_SECONDS, follow_redirects=False
        )
        self.plc_url, self.is_public = plc_url, is_public
        self.ttl_seconds, self.clock = ttl_seconds, clock
        # Expires keys after ttl_seconds (keys rotate) and drops the least
        # recently used one when full (cachetools; clock injected for tests).
        self._cache: TTLCache[str, str] = TTLCache(
            maxsize=SIGNING_KEY_CACHE_MAX_SIZE, ttl=ttl_seconds, timer=clock
        )

    async def signing_key(self, did: str, force_refresh: bool) -> str:
        """
        Return an account's signing key, from the cache unless refreshing.

        :param did: the account's permanent id.
        :param force_refresh: True skips the cache (the key may have been
            rotated since it was cached).
        :returns: the key as a did:key string.
        :raises SigningKeyUnavailable: when no key can be found.
        """
        cached_key = None if force_refresh else self._cache.get(did)
        if cached_key is not None:
            return cached_key
        document = await self._document_for(did)
        key = signing_key_from_did_document(document or {}, did)
        if key is None:
            raise SigningKeyUnavailable(f"no signing key found for {did}")
        self._cache[did] = key  # failures are never cached
        return key

    async def _document_for(self, did: str) -> dict[str, Any] | None:
        """
        Find an account's DID document.

        :param did: the account's permanent id.
        :returns: the document from the network, or None when not found.
        """
        return await fetch_did_document(
            self.client, did, self.plc_url, self.is_public
        )

    def forget(self, did: str) -> None:
        """
        Drop a cached key, so the next lookup reads the document again.

        :param did: the account's permanent id.
        """
        self._cache.pop(did, None)

    async def aclose(self) -> None:
        """
        Close the HTTP client.
        """
        await self.client.aclose()


class DevSigningKeyResolver(SigningKeyResolver):
    """
    A SigningKeyResolver that can also be handed DID documents directly,
    for dev mode only: main.py builds it only when DEV_MODE is on, so a
    production server has no way to accept a document it did not fetch.

    The e2e tests register test accounts through POST
    /api/dev/did-documents, like the dev route that simulates Jetstream;
    any other DID is still looked up on the network.
    """

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        """
        Create a resolver with no registered documents yet.

        :param args: passed to SigningKeyResolver.
        :param kwargs: passed to SigningKeyResolver.
        """
        super().__init__(*args, **kwargs)
        self._registered: dict[str, dict[str, Any]] = {}

    def register_document(self, document: dict[str, Any]) -> str:
        """
        Use this DID document instead of the network.

        :param document: a DID document; its "id" is the DID it describes.
        :returns: the DID it was registered for.
        :raises ValueError: when the document has no "id" or no signing key.
        """
        did = document.get("id") if isinstance(document, dict) else None
        if not isinstance(did, str) or not did:
            raise ValueError("the DID document needs an id")
        if signing_key_from_did_document(document, did) is None:
            raise ValueError("the DID document needs an #atproto key")
        self._registered[did] = document
        self.forget(did)
        return did

    async def _document_for(self, did: str) -> dict[str, Any] | None:
        """
        Find an account's DID document: a registered one, else the network.

        :param did: the account's permanent id.
        :returns: the document, or None when not found.
        """
        registered = self._registered.get(did)
        if registered is not None:
            return registered
        return await super()._document_for(did)
