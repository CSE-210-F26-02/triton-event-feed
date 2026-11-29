"""
Tests for reading signing keys from DID documents
(identity/did_documents.py), including the SSRF guard. The network is faked.
"""

import httpx
import pytest

from identity.did_documents import (
    MAX_DID_DOCUMENT_BYTES,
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
    resolver = SigningKeyResolver(is_public=no_host_is_public)
    with pytest.raises(ValueError, match="id"):
        resolver.register_document({})
    with pytest.raises(ValueError, match="#atproto"):
        resolver.register_document({"id": "did:plc:keyless"})
    account = make_test_account()
    assert resolver.register_document(account.did_document()) == account.did
