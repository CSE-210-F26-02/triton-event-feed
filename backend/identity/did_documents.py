"""
Read an account's signing key (and handle) out of its DID document.

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): every account has
a permanent id, its DID, which points to a small JSON "DID document". The
document names the account's handle, its account server (PDS) and its
signing key ("#atproto"), the key that signs everything the account
publishes, including service auth tokens (service_auth.py).

Downloading documents (safely, within a deadline, with a short cache shared
with the handle lookup) is done by did_document_fetcher.py. This module
reads keys and handles out of them:

  * SigningKeyResolver: the production lookup; it only ever reads
    documents from the network.
  * DevSigningKeyResolver (dev mode only): wraps a SigningKeyResolver and
    first checks a DevDidDocumentRegistry of documents handed to it through
    POST /api/dev/did-documents. main.py builds it only when DEV_MODE is on,
    so a production server has no way to accept a document it did not fetch.
"""

from __future__ import annotations

import logging
from abc import abstractmethod
from typing import Any, Protocol

from atproto_core.did_doc import DidDocument

from identity.did_document_fetcher import DidDocumentFetcher

logger = logging.getLogger(__name__)

DID_DOCUMENT_ID_FIELD = "id"

# What the SDK raises for a document it cannot read: pydantic's
# ValidationError (a ValueError) for wrong shapes, TypeError for a document
# that is not a dict, and ValueError from get_did_key for unknown key types.
_MALFORMED_DOCUMENT_ERRORS = (ValueError, TypeError)


class SigningKeyUnavailable(Exception):
    """
    The account's signing key could not be found (no document, or no key).
    """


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


class DevDidDocumentRegistry:
    """
    DID documents handed to a dev server directly (dev mode only), used
    instead of the network. The e2e tests register test accounts through
    POST /api/dev/did-documents, like the dev route that simulates
    Jetstream.
    """

    def __init__(self) -> None:
        """
        Create a registry with no documents yet.
        """
        self._documents_by_did: dict[str, dict[str, Any]] = {}

    def register_document(self, document: dict[str, Any]) -> str:
        """
        Use this DID document instead of the network.

        :param document: a DID document; its "id" is the DID it describes.
        :returns: the DID it was registered for.
        :raises ValueError: when the document has no "id" or no signing key.
        """
        did = (
            document.get(DID_DOCUMENT_ID_FIELD)
            if isinstance(document, dict)
            else None
        )
        if not isinstance(did, str) or not did:
            raise ValueError("the DID document needs an id")
        if signing_key_from_did_document(document, did) is None:
            raise ValueError("the DID document needs an #atproto key")
        self._documents_by_did[did] = document
        return did

    def document_for(self, did: str) -> dict[str, Any] | None:
        """
        Return the document registered for an account, if any.

        :param did: the account's permanent id.
        :returns: the registered document, or None.
        """
        return self._documents_by_did.get(did)


class SigningKeyProvider(Protocol):
    """
    What the app needs from a signing key lookup: the key itself, whether
    documents may be handed to it (dev mode only), and shutting it down.
    main.py is the only module that knows the concrete classes.
    """

    @abstractmethod
    async def signing_key(self, did: str, force_refresh: bool) -> str:
        """
        Return an account's signing key as a did:key string.

        :param did: the account's permanent id.
        :param force_refresh: True skips any cache.
        :returns: the key.
        :raises SigningKeyUnavailable: when no key can be found.
        """
        pass

    @property
    @abstractmethod
    def dev_document_registry(self) -> DevDidDocumentRegistry | None:
        """
        The registry DID documents can be handed to, in dev mode only.

        :returns: the registry, or None when documents only come from the
            network (always so in production).
        """
        pass

    @abstractmethod
    async def aclose(self) -> None:
        """
        Release the network resources.
        """
        pass


class SigningKeyResolver(SigningKeyProvider):
    """
    Look up accounts' signing keys from DID documents on the network.

    Documents are cached briefly by the shared DidDocumentFetcher (keys
    rotate, so for minutes, not hours); force_refresh downloads again.
    """

    def __init__(
        self, did_documents: DidDocumentFetcher | None = None
    ) -> None:
        """
        Create a resolver.

        :param did_documents: downloads and caches DID documents (shared
            with the handle lookup); None creates one.
        """
        self.did_documents = did_documents or DidDocumentFetcher()

    @property
    def dev_document_registry(self) -> DevDidDocumentRegistry | None:
        """
        The production resolver never accepts documents directly.

        :returns: None.
        """
        return None

    async def signing_key(self, did: str, force_refresh: bool) -> str:
        """
        Return an account's signing key, from the cache unless refreshing.

        :param did: the account's permanent id.
        :param force_refresh: True skips the cache (the key may have been
            rotated since it was cached).
        :returns: the key as a did:key string.
        :raises SigningKeyUnavailable: when no key can be found.
        """
        document = await self.did_documents.document(did, force_refresh)
        key = signing_key_from_did_document(document or {}, did)
        if key is None:
            # A document without a usable key is not kept: the next lookup
            # downloads it again, as failures are never cached.
            self.did_documents.forget(did)
            raise SigningKeyUnavailable(f"no signing key found for {did}")
        return key

    def forget(self, did: str) -> None:
        """
        Drop a cached document, so the next lookup reads it again.

        :param did: the account's permanent id.
        """
        self.did_documents.forget(did)

    async def aclose(self) -> None:
        """
        Close the DID document fetcher's HTTP client.
        """
        await self.did_documents.aclose()


class DevSigningKeyResolver(SigningKeyProvider):
    """
    A signing key lookup for dev mode only: wraps a SigningKeyResolver and
    answers from a DevDidDocumentRegistry first, so test accounts' tokens
    can be checked offline. Any other DID is still looked up by the wrapped
    resolver on the network.
    """

    def __init__(
        self,
        network_resolver: SigningKeyResolver | None = None,
        registry: DevDidDocumentRegistry | None = None,
    ) -> None:
        """
        Create a dev resolver.

        :param network_resolver: looks up unregistered accounts; None
            creates one.
        :param registry: the registered documents; None creates an empty
            one.
        """
        self.network_resolver = network_resolver or SigningKeyResolver()
        self.registry = registry or DevDidDocumentRegistry()

    @property
    def dev_document_registry(self) -> DevDidDocumentRegistry | None:
        """
        The registry POST /api/dev/did-documents adds documents to.

        :returns: the registry.
        """
        return self.registry

    def register_document(self, document: dict[str, Any]) -> str:
        """
        Use this DID document instead of the network.

        :param document: a DID document; its "id" is the DID it describes.
        :returns: the DID it was registered for.
        :raises ValueError: when the document has no "id" or no signing key.
        """
        return self.registry.register_document(document)

    async def signing_key(self, did: str, force_refresh: bool) -> str:
        """
        Return an account's signing key: a registered one, else the
        network's.

        :param did: the account's permanent id.
        :param force_refresh: True skips the network cache.
        :returns: the key as a did:key string.
        :raises SigningKeyUnavailable: when no key can be found.
        """
        registered_document = self.registry.document_for(did)
        if registered_document is None:
            return await self.network_resolver.signing_key(did, force_refresh)
        key = signing_key_from_did_document(registered_document, did)
        if key is None:  # registration checks this; kept to be safe
            raise SigningKeyUnavailable(f"no signing key found for {did}")
        return key

    async def aclose(self) -> None:
        """
        Close the wrapped resolver.
        """
        await self.network_resolver.aclose()
