"""
Tests for downloading DID documents (identity/did_document_fetcher.py): the
hard deadline on a whole lookup, the size cap while the body streams in,
and the shared cache. The network is faked; nothing sleeps for long.
"""

import asyncio
from collections.abc import AsyncIterator

import httpx

from identity.did_document_fetcher import (
    MAX_DID_DOCUMENT_BYTES,
    DidDocumentFetcher,
    fetch_did_document,
    is_public_url_async,
)
from ingest.handles import HandleResolver

# Short, so a test of the deadline takes a few milliseconds.
TEST_DEADLINE_SECONDS = 0.01
# Far longer than any test here takes, for tests that must finish in time.
GENEROUS_DEADLINE_SECONDS = 30.0
STREAM_CHUNK_BYTES = 1024


class NeverEndingStream(httpx.AsyncByteStream):
    """
    A response body that sends one byte and then never another, like a
    server that trickles its answer (httpx's per-read timeout alone would
    wait between bytes forever).
    """

    def __init__(self, stalled: asyncio.Event) -> None:
        """
        Create the stream.

        :param stalled: never set; the stream waits on it after one byte.
        """
        self.stalled = stalled

    async def __aiter__(self) -> AsyncIterator[bytes]:
        """
        Yield one byte, then wait forever.

        :yields: the body's chunks.
        """
        yield b"{"
        await self.stalled.wait()


class EndlessStream(httpx.AsyncByteStream):
    """
    A response body that keeps sending data as fast as it is read.
    """

    async def __aiter__(self) -> AsyncIterator[bytes]:
        """
        Yield chunks of spaces without end.

        :yields: the body's chunks.
        """
        while True:
            yield b" " * STREAM_CHUNK_BYTES


async def every_host_is_public(url: str) -> bool:
    """
    Treat every host as public (the fake network has no DNS).

    :param url: the URL about to be fetched.
    :returns: True.
    """
    return True


def client_answering(answer) -> tuple[httpx.AsyncClient, list[str]]:
    """
    An HTTP client whose fake network answers with a function.

    :param answer: builds the response for each request.
    :returns: (the client, the list of URLs it requested).
    """
    requested: list[str] = []

    async def note_and_answer(request: httpx.Request) -> httpx.Response:
        """
        Note the request, then answer it.

        :param request: the request the fetcher sent.
        :returns: what answer returns.
        """
        requested.append(str(request.url))
        return answer(request)

    transport = httpx.MockTransport(note_and_answer)
    return httpx.AsyncClient(transport=transport), requested


async def test_a_never_ending_response_is_cut_off_by_the_deadline():
    stalled = asyncio.Event()
    client, requested = client_answering(
        lambda request: httpx.Response(200, stream=NeverEndingStream(stalled))
    )
    document = await fetch_did_document(
        client, "did:plc:trickle", deadline_seconds=TEST_DEADLINE_SECONDS
    )
    assert document is None
    assert len(requested) == 1


async def test_a_slow_dns_check_is_cut_off_by_the_deadline():
    stalled = asyncio.Event()

    async def dns_that_never_answers(url: str) -> bool:
        """
        Wait forever, like a DNS lookup that never returns.

        :param url: the URL about to be fetched.
        :returns: never.
        """
        await stalled.wait()
        return True  # pragma: no cover

    client, requested = client_answering(lambda request: httpx.Response(200))
    document = await fetch_did_document(
        client,
        "did:web:slow-dns.example",
        is_public=dns_that_never_answers,
        deadline_seconds=TEST_DEADLINE_SECONDS,
    )
    assert document is None
    assert requested == []


async def test_an_endless_body_stops_at_the_size_cap_not_the_deadline():
    client, _requested = client_answering(
        lambda request: httpx.Response(200, stream=EndlessStream())
    )
    document = await fetch_did_document(
        client, "did:plc:endless", deadline_seconds=GENEROUS_DEADLINE_SECONDS
    )
    assert document is None


async def test_a_document_exactly_at_the_size_cap_is_accepted():
    padding = " " * (MAX_DID_DOCUMENT_BYTES - len(b'{"id":"did:plc:x"}'))
    body = ('{"id":"did:plc:x"}' + padding).encode()
    assert len(body) == MAX_DID_DOCUMENT_BYTES
    client, _requested = client_answering(
        lambda request: httpx.Response(200, content=body)
    )
    document = await fetch_did_document(client, "did:plc:x")
    assert document == {"id": "did:plc:x"}


async def test_json_that_is_not_an_object_or_not_json_gives_no_document():
    for body in (b"[1, 2]", b"<html>", b"\xff\xfe"):
        client, _requested = client_answering(
            lambda request, body=body: httpx.Response(200, content=body)
        )
        assert await fetch_did_document(client, "did:plc:odd") is None


async def test_unknown_did_kinds_are_never_requested():
    client, requested = client_answering(lambda request: httpx.Response(200))
    assert await fetch_did_document(client, "did:key:z6Mk") is None
    assert await fetch_did_document(client, "did:web:") is None
    assert requested == []


async def test_found_documents_are_cached_and_failures_are_not():
    answers = [httpx.Response(404), httpx.Response(200, json={"id": "d"})]
    client, requested = client_answering(lambda request: answers.pop(0))
    fetcher = DidDocumentFetcher(client, is_public=every_host_is_public)
    assert await fetcher.document("did:plc:later") is None
    assert await fetcher.document("did:plc:later") == {"id": "d"}
    assert await fetcher.document("did:plc:later") == {"id": "d"}
    assert len(requested) == 2


async def test_force_refresh_downloads_the_document_again():
    client, requested = client_answering(
        lambda request: httpx.Response(200, json={"id": "d"})
    )
    fetcher = DidDocumentFetcher(client, is_public=every_host_is_public)
    await fetcher.document("did:plc:fresh")
    await fetcher.document("did:plc:fresh", force_refresh=True)
    assert len(requested) == 2


async def test_a_handle_lookup_past_its_deadline_gives_no_handle():
    stalled = asyncio.Event()
    client, _requested = client_answering(
        lambda request: httpx.Response(200, stream=NeverEndingStream(stalled))
    )
    fetcher = DidDocumentFetcher(
        client, deadline_seconds=TEST_DEADLINE_SECONDS
    )
    handles = HandleResolver(fetcher)
    assert await handles.resolve("did:plc:trickle") is None
    await handles.aclose()
    assert client.is_closed


async def test_the_threaded_public_check_refuses_a_loopback_address():
    # An IP literal needs no DNS server, so this stays off the network.
    assert await is_public_url_async("https://127.0.0.1/did.json") is False


async def test_the_default_fetcher_never_follows_redirects():
    fetcher = DidDocumentFetcher()
    assert fetcher.client.follow_redirects is False
    await fetcher.aclose()
