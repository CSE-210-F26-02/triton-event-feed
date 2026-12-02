"""
Look up an account's username (handle) from its permanent id (DID).

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md):
    Every account on the AT Protocol network has

        * a DID, a permanent id such as "did:plc:ab12cd34" that never
            changes, and
        * a handle, a readable username such as "tritonfood.bsky.social"
            that the user can change at any time.

Event records only name their author by DID, but people want to see "by
@tritonfood.bsky.social", so we look the handle up. Each DID points to a
small JSON "DID document" (the account's contact card) whose "alsoKnownAs"
list holds the handle. Where that document lives depends on the DID's kind:

  * did:plc:... ids are listed in the public directory at plc.directory;
  * did:web:<domain> ids publish their document on that domain's website,
    at https://<domain>/.well-known/did.json.

Downloading the document (safely: a did:web host must be public, and within
a hard deadline) is done by identity/did_document_fetcher.py's
DidDocumentFetcher, which can be shared with the signing-key lookup so one
document is downloaded once for both.
"""

from __future__ import annotations

import logging
import time
from collections.abc import Callable

from cachetools import TTLCache

from identity.did_document_fetcher import DidDocumentFetcher
from identity.did_documents import handle_from_did_document

logger = logging.getLogger(__name__)

# Handles change rarely and are only shown, so they are kept for an hour
# (longer than the shared DID document cache, which serves signing keys).
CACHE_TTL_SECONDS = 3600
CACHE_MAX_SIZE = 10_000


class HandleResolver:
    """
    Look up account handles, remembering recent answers.

    Results are cached in memory for ttl_seconds, and the least recently
    used entries are dropped once max_size accounts are cached. The handle
    is not verified (a full check would also ask the handle's domain to
    confirm the DID); it is only used for display.

    Never raises: any lookup failure resolves to None.
    """

    def __init__(
        self,
        did_documents: DidDocumentFetcher | None = None,
        ttl_seconds: float = CACHE_TTL_SECONDS,
        max_size: int = CACHE_MAX_SIZE,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """
        Create a resolver.

        :param did_documents: downloads and caches DID documents (it can be
            shared with the signing-key lookup); None creates one.
        :param ttl_seconds: how long a lookup result is cached.
        :param max_size: most accounts kept in the cache.
        :param clock: returns monotonic seconds (injected for tests).
        """

        self.did_documents = did_documents or DidDocumentFetcher()
        self.ttl_seconds, self.max_size = ttl_seconds, max_size
        self.clock = clock
        # Expires entries after ttl_seconds and drops the least recently
        # used one when full (cachetools; the clock is injected for tests).
        self._cache: TTLCache[str, str | None] = TTLCache(
            maxsize=max_size, ttl=ttl_seconds, timer=clock
        )

    async def resolve(self, did: str) -> str | None:
        """
        Return an account's handle, from the cache when possible.

        :param did: the account's permanent id.
        :returns: the handle, or None if it cannot be found.
        """

        if did in self._cache:  # None is cached too: a failed lookup
            return self._cache[did]
        handle = await self._fetch(did)
        # Failures are cached too, so a missing account is not looked up
        # again on every event.
        self._cache[did] = handle
        return handle

    async def _fetch(self, did: str) -> str | None:
        """
        Get the account's DID document and read the handle from it.

        :param did: the account's permanent id.
        :returns: the handle, or None when the lookup fails.
        """

        document = await self.did_documents.document(did)
        return handle_from_did_document(document)

    async def aclose(self) -> None:
        """
        Close the DID document fetcher's HTTP client.
        """
        await self.did_documents.aclose()
