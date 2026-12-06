"""
Tests for reading signing keys from DID documents
(identity/did_documents.py), including the SSRF guard. The network is faked.
"""

import asyncio
from typing import Any

import httpx
import pytest

from identity.did_document_fetcher import (
    MAX_DID_DOCUMENT_BYTES,
    DidDocumentFetcher,
)
from identity.did_documents import (
    DevDidDocumentRegistry,
    DevSigningKeyResolver,
    SigningKeyResolver,
    SigningKeyUnavailable,
    signing_key_from_did_document,
)
from ingest.handles import HandleResolver
from tests.service_auth_fakes import make_test_account

# Short, so a test of the deadline takes a few milliseconds.
TEST_DEADLINE_SECONDS = 0.01


async def every_host_is_public(url: str) -> bool:
    """
    Treat every host as public (the fake network has no DNS).

    :param url: the URL about to be fetched.
    :returns: True.
    """
    return True


async def no_host_is_public(url: str) -> bool:
    """
    Treat every host as internal.

    :param url: the URL about to be fetched.
    :returns: False.
    """
    return False


def not_found(request: httpx.Request) -> httpx.Response:
    """
    Answer every request of the fake network with 404.

    :param request: the request the resolver sent.
    :returns: an empty 404 response.
    """
    return httpx.Response(404)


def offline_dev_resolver() -> DevSigningKeyResolver:
    """
    A dev resolver whose fake network knows no account (every request gets
    404, and no did:web host is public).

    :returns: the dev resolver, with an empty registry.
    """
    fetcher = DidDocumentFetcher(
        httpx.AsyncClient(transport=httpx.MockTransport(not_found)),
        is_public=no_host_is_public,
    )
    return DevSigningKeyResolver(SigningKeyResolver(fetcher))


def resolver_serving(documents_by_host, is_public=every_host_is_public):
    """
    A resolver whose fake network serves one document per host.

    :param documents_by_host: host -> the JSON body (or a Response) to serve.
    :param is_public: the SSRF check to use.
    :returns: (the resolver, the list of URLs it requested).
    """
    requested: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        """
        Serve the host's document and note the request.

        :param request: the request the resolver sent.
        :returns: the document, or 404.
        """
        requested.append(str(request.url))
        body = documents_by_host.get(request.url.host)
        if isinstance(body, httpx.Response):
            return body
        return httpx.Response(200, json=body) if body else httpx.Response(404)

    client = httpx.AsyncClient(transport=httpx.MockTransport(answer))
    fetcher = DidDocumentFetcher(client, is_public=is_public)
    return SigningKeyResolver(fetcher), requested


def test_signing_key_is_read_from_the_atproto_verification_method():
    account = make_test_account()
    key = signing_key_from_did_document(account.did_document(), account.did)
    assert key == f"did:key:{account.public_multikey}"


def test_a_document_about_another_did_or_without_a_key_is_not_trusted():
    account = make_test_account("did:plc:real")
    assert (
        signing_key_from_did_document(account.did_document(), "did:plc:other")
        is None
    )
    assert (
        signing_key_from_did_document({"id": "did:plc:x"}, "did:plc:x") is None
    )
    assert signing_key_from_did_document({"nonsense": 1}, "did:plc:x") is None


async def test_keys_come_from_plc_and_are_cached():
    account = make_test_account("did:plc:cached")
    resolver, requested = resolver_serving(
        {"plc.directory": account.did_document()}
    )
    first = await resolver.signing_key(account.did, force_refresh=False)
    second = await resolver.signing_key(account.did, force_refresh=False)
    assert first == second and len(requested) == 1
    await resolver.signing_key(account.did, force_refresh=True)
    assert len(requested) == 2


async def test_did_web_on_a_private_host_is_never_fetched():
    account = make_test_account("did:web:localhost%3A8080")
    resolver, requested = resolver_serving(
        {"localhost": account.did_document()}, is_public=no_host_is_public
    )
    with pytest.raises(SigningKeyUnavailable):
        await resolver.signing_key(account.did, force_refresh=False)
    assert requested == []


async def test_oversized_or_missing_documents_give_no_key():
    huge = httpx.Response(
        200, content=b"{" + b" " * MAX_DID_DOCUMENT_BYTES + b"}"
    )
    resolver, _requested = resolver_serving({"plc.directory": huge})
    with pytest.raises(SigningKeyUnavailable):
        await resolver.signing_key("did:plc:huge", force_refresh=False)
    resolver, _requested = resolver_serving({})
    with pytest.raises(SigningKeyUnavailable):
        await resolver.signing_key("did:plc:missing", force_refresh=False)


def test_registered_documents_need_an_id_and_a_key():
    resolver = offline_dev_resolver()
    with pytest.raises(ValueError, match="id"):
        resolver.register_document({})
    with pytest.raises(ValueError, match="#atproto"):
        resolver.register_document({"id": "did:plc:keyless"})
    account = make_test_account()
    assert resolver.register_document(account.did_document()) == account.did


def test_a_document_with_a_key_type_the_sdk_cannot_read_gives_no_key():
    # Older documents use EcdsaSecp256k1VerificationKey2019, for which the
    # SDK's get_did_key raises ValueError; that must mean "no key", not a
    # crash of the request that asked.
    document = {
        "id": "did:plc:legacy",
        "verificationMethod": [
            {
                "id": "did:plc:legacy#atproto",
                "type": "EcdsaSecp256k1VerificationKey2019",
                "controller": "did:plc:legacy",
                "publicKeyMultibase": "zQ3sh",
            }
        ],
    }
    assert signing_key_from_did_document(document, "did:plc:legacy") is None


def test_a_document_that_is_not_an_object_gives_no_key():
    assert signing_key_from_did_document([], "did:plc:x") is None  # type: ignore[arg-type]


def test_the_production_resolver_cannot_be_handed_documents():
    assert not hasattr(SigningKeyResolver(), "register_document")


async def test_the_dev_resolver_prefers_registered_documents():
    account = make_test_account()
    resolver = offline_dev_resolver()
    resolver.register_document(account.did_document())
    key = await resolver.signing_key(account.did, force_refresh=True)
    assert key == f"did:key:{account.public_multikey}"
    with pytest.raises(SigningKeyUnavailable):
        await resolver.signing_key("did:plc:unregistered", force_refresh=True)


def test_registering_a_non_object_is_refused():
    resolver = offline_dev_resolver()
    with pytest.raises(ValueError, match="id"):
        resolver.register_document("not a document")  # type: ignore[arg-type]


async def test_a_cached_key_expires_after_its_time_to_live():
    account = make_test_account("did:plc:expiring")
    requested: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        """
        Serve the account's DID document and note the request.

        :param request: the request the resolver sent.
        :returns: the document.
        """
        requested.append(str(request.url))
        return httpx.Response(200, json=account.did_document())

    current_seconds = [0.0]
    resolver = SigningKeyResolver(
        DidDocumentFetcher(
            httpx.AsyncClient(transport=httpx.MockTransport(answer)),
            is_public=every_host_is_public,
            ttl_seconds=60,
            clock=lambda: current_seconds[0],
        )
    )
    await resolver.signing_key(account.did, force_refresh=False)
    current_seconds[0] = 59
    await resolver.signing_key(account.did, force_refresh=False)
    assert len(requested) == 1
    current_seconds[0] = 61
    await resolver.signing_key(account.did, force_refresh=False)
    assert len(requested) == 2


def test_only_the_dev_resolver_has_a_document_registry():
    assert SigningKeyResolver().dev_document_registry is None
    registry = DevDidDocumentRegistry()
    dev_resolver = DevSigningKeyResolver(registry=registry)
    assert dev_resolver.dev_document_registry is registry


async def test_the_dev_resolver_answers_from_a_registry_filled_elsewhere():
    # POST /api/dev/did-documents adds to the registry, not the resolver.
    account = make_test_account("did:plc:viaregistry")
    resolver = offline_dev_resolver()
    registry = resolver.dev_document_registry
    assert registry is not None
    registry.register_document(account.did_document())
    key = await resolver.signing_key(account.did, force_refresh=False)
    assert key == f"did:key:{account.public_multikey}"


async def test_the_dev_resolver_asks_the_wrapped_resolver_for_others():
    account = make_test_account("did:plc:onthenetwork")
    network_resolver, requested = resolver_serving(
        {"plc.directory": account.did_document()}
    )
    resolver = DevSigningKeyResolver(network_resolver)
    key = await resolver.signing_key(account.did, force_refresh=False)
    assert key == f"did:key:{account.public_multikey}"
    assert len(requested) == 1


async def test_closing_the_dev_resolver_closes_the_wrapped_client():
    network_resolver, _requested = resolver_serving({})
    await DevSigningKeyResolver(network_resolver).aclose()
    assert network_resolver.did_documents.client.is_closed


async def test_a_document_without_a_key_is_downloaded_again_next_time():
    resolver, requested = resolver_serving(
        {"plc.directory": {"id": "did:plc:keyless"}}
    )
    for _attempt in range(2):
        with pytest.raises(SigningKeyUnavailable):
            await resolver.signing_key("did:plc:keyless", force_refresh=False)
    assert len(requested) == 2


async def test_forgetting_a_did_downloads_its_document_again():
    account = make_test_account("did:plc:forgotten")
    resolver, requested = resolver_serving(
        {"plc.directory": account.did_document()}
    )
    await resolver.signing_key(account.did, force_refresh=False)
    resolver.forget(account.did)
    await resolver.signing_key(account.did, force_refresh=False)
    assert len(requested) == 2


async def test_handles_and_keys_share_one_document_download():
    account = make_test_account("did:plc:sharedlookup")
    document = {**account.did_document(), "alsoKnownAs": ["at://a.test"]}
    signing_keys, requested = resolver_serving({"plc.directory": document})
    handles = HandleResolver(signing_keys.did_documents)
    assert await handles.resolve(account.did) == "a.test"
    await signing_keys.signing_key(account.did, force_refresh=False)
    assert len(requested) == 1
    await handles.aclose()
    await signing_keys.aclose()  # closing a shared client twice is safe


class KeylessRegistry(DevDidDocumentRegistry):
    """
    A registry that hands out a document without a key, as if one had been
    stored without registration's checks.
    """

    def document_for(self, did: str) -> dict[str, Any] | None:
        """
        Return a document naming the DID but holding no key.

        :param did: the account's permanent id.
        :returns: the keyless document.
        """
        return {"id": did}


async def test_a_registered_document_without_a_key_gives_no_key():
    resolver = DevSigningKeyResolver(
        offline_dev_resolver().network_resolver, KeylessRegistry()
    )
    with pytest.raises(SigningKeyUnavailable):
        await resolver.signing_key("did:plc:keyless", force_refresh=False)


async def test_a_lookup_past_its_deadline_gives_no_key():
    never_answered = asyncio.Event()

    async def never_answer(request: httpx.Request) -> httpx.Response:
        """
        Hold the request open forever, like a stalled server.

        :param request: the request the resolver sent.
        :returns: never.
        """
        await never_answered.wait()
        return httpx.Response(500)  # pragma: no cover

    fetcher = DidDocumentFetcher(
        httpx.AsyncClient(transport=httpx.MockTransport(never_answer)),
        deadline_seconds=TEST_DEADLINE_SECONDS,
    )
    with pytest.raises(SigningKeyUnavailable):
        await SigningKeyResolver(fetcher).signing_key(
            "did:plc:stalled", force_refresh=False
        )
