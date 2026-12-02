"""
Tests for reading signing keys from DID documents
(identity/did_documents.py), including the SSRF guard. The network is faked.
"""

import httpx
import pytest

from identity.did_documents import (
    MAX_DID_DOCUMENT_BYTES,
    DevSigningKeyResolver,
    SigningKeyResolver,
    SigningKeyUnavailable,
    signing_key_from_did_document,
)
from tests.service_auth_fakes import make_test_account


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
    return SigningKeyResolver(client, is_public=is_public), requested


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
    resolver = DevSigningKeyResolver(is_public=no_host_is_public)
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
    resolver = DevSigningKeyResolver(is_public=no_host_is_public)
    resolver.register_document(account.did_document())
    key = await resolver.signing_key(account.did, force_refresh=True)
    assert key == f"did:key:{account.public_multikey}"
    with pytest.raises(SigningKeyUnavailable):
        await resolver.signing_key("did:plc:unregistered", force_refresh=True)


def test_registering_a_non_object_is_refused():
    resolver = DevSigningKeyResolver(is_public=no_host_is_public)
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
        httpx.AsyncClient(transport=httpx.MockTransport(answer)),
        is_public=every_host_is_public,
        ttl_seconds=60,
        clock=lambda: current_seconds[0],
    )
    await resolver.signing_key(account.did, force_refresh=False)
    current_seconds[0] = 59
    await resolver.signing_key(account.did, force_refresh=False)
    assert len(requested) == 1
    current_seconds[0] = 61
    await resolver.signing_key(account.did, force_refresh=False)
    assert len(requested) == 2
