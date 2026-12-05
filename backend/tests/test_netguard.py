"""
Tests for the SSRF guard (utils/netguard.py), which refuses URLs that
point at private or local hosts.
"""

import socket

import httpx
import pytest

from utils.netguard import (
    MAX_REDIRECTS,
    UnsafeUrlError,
    get_with_guarded_redirects,
    is_public_url,
    trust_configured_url,
)

TIMEOUT_SECONDS = 1.0


def fake_resolver(ip_address: str):
    """
    Build a fake socket.getaddrinfo that resolves every host to one address.

    :param ip_address: the address every host resolves to.
    :returns: the fake resolver.
    """

    def resolve(host, port, proto=0):
        """
        Resolve any host to the fixed address.

        :param host: ignored.
        :param port: the port, passed through.
        :param proto: the protocol, passed through.
        :returns: one getaddrinfo-style result.
        """
        return [
            (socket.AF_INET, socket.SOCK_STREAM, proto, "", (ip_address, port))
        ]

    return resolve


def test_public_host_allowed():
    assert is_public_url(
        "https://calendar.ucsd.edu/x.ics", fake_resolver("132.239.180.101")
    )


def test_private_and_loopback_hosts_rejected():
    for ip_address in (
        "127.0.0.1",
        "10.0.0.5",
        "169.254.169.254",
        "192.168.1.1",
    ):
        assert not is_public_url(
            "http://internal/x.ics", fake_resolver(ip_address)
        )


def test_non_http_scheme_rejected():
    assert not is_public_url("file:///etc/passwd", fake_resolver("8.8.8.8"))


def test_unresolvable_host_rejected():
    def failing_resolve(*args, **kwargs):
        """
        Fail like a DNS lookup for a host that does not exist.

        :param args: ignored.
        :param kwargs: ignored.
        :raises OSError: always.
        """
        raise OSError("nope")

    assert not is_public_url("https://nope.invalid/", failing_resolve)


def redirecting_client(redirects: dict[str, str]) -> httpx.AsyncClient:
    """
    Build an HTTP client whose fake server redirects some paths.

    :param redirects: path -> Location header to answer with (302).
    :returns: a client; every other path answers 200 "feed".
    """

    def handle(request: httpx.Request) -> httpx.Response:
        """
        Answer one request from the redirect table.

        :param request: the request the client sent.
        :returns: a 302 for listed paths, else a 200.
        """
        location = redirects.get(request.url.path)
        if location is not None:
            return httpx.Response(302, headers={"location": location})
        return httpx.Response(200, text="feed")

    return httpx.AsyncClient(transport=httpx.MockTransport(handle))


def no_internal_hosts(url: str) -> bool:
    """
    A URL guard for tests: refuses any URL on the host internal.local.

    :param url: the URL about to be fetched.
    :returns: False for internal.local, True otherwise.
    """
    return httpx.URL(url).host != "internal.local"


async def test_guarded_get_returns_a_response_without_redirects():
    async with redirecting_client({}) as client:
        response = await get_with_guarded_redirects(
            client,
            "https://a.example/feed",
            no_internal_hosts,
            TIMEOUT_SECONDS,
        )
    assert response.status_code == 200 and response.text == "feed"


async def test_guarded_get_follows_relative_and_absolute_redirects():
    redirects = {"/one": "/two", "/two": "https://b.example/three"}
    async with redirecting_client(redirects) as client:
        response = await get_with_guarded_redirects(
            client, "https://a.example/one", no_internal_hosts, TIMEOUT_SECONDS
        )
    assert str(response.url) == "https://b.example/three"


async def test_guarded_get_checks_the_first_url():
    async with redirecting_client({}) as client:
        with pytest.raises(UnsafeUrlError) as refusal:
            await get_with_guarded_redirects(
                client,
                "http://internal.local/feed",
                no_internal_hosts,
                TIMEOUT_SECONDS,
            )
    assert refusal.value.url == "http://internal.local/feed"


async def test_guarded_get_checks_every_redirect_target():
    redirects = {
        "/one": "https://b.example/two",
        "/two": "http://internal.local/latest/meta-data",
    }
    async with redirecting_client(redirects) as client:
        with pytest.raises(UnsafeUrlError) as refusal:
            await get_with_guarded_redirects(
                client, "https://a.example/one", no_internal_hosts, 1.0
            )
    assert refusal.value.url == "http://internal.local/latest/meta-data"


async def test_guarded_get_refuses_a_redirect_to_another_scheme():
    async with redirecting_client({"/one": "file:///etc/passwd"}) as client:
        with pytest.raises(UnsafeUrlError):
            await get_with_guarded_redirects(
                client,
                "https://a.example/one",
                lambda url: is_public_url(url, fake_resolver("93.184.216.34")),
                TIMEOUT_SECONDS,
            )


async def test_guarded_get_stops_a_redirect_loop():
    async with redirecting_client({"/loop": "/loop"}) as client:
        with pytest.raises(httpx.TooManyRedirects):
            await get_with_guarded_redirects(
                client, "https://a.example/loop", no_internal_hosts, 1.0
            )


async def test_guarded_get_follows_at_most_max_redirects():
    redirects = {f"/{hop}": f"/{hop + 1}" for hop in range(MAX_REDIRECTS)}
    async with redirecting_client(redirects) as client:
        response = await get_with_guarded_redirects(
            client, "https://a.example/0", no_internal_hosts, TIMEOUT_SECONDS
        )
        assert response.url.path == f"/{MAX_REDIRECTS}"
        with pytest.raises(httpx.TooManyRedirects):
            await get_with_guarded_redirects(
                client,
                "https://a.example/0",
                no_internal_hosts,
                TIMEOUT_SECONDS,
                max_redirects=MAX_REDIRECTS - 1,
            )


async def test_guarded_get_refuses_a_negative_redirect_limit():
    async with redirecting_client({}) as client:
        with pytest.raises(ValueError):
            await get_with_guarded_redirects(
                client,
                "https://a.example/feed",
                no_internal_hosts,
                TIMEOUT_SECONDS,
                max_redirects=-1,
            )


def test_configured_urls_are_trusted():
    assert trust_configured_url("http://localhost:9000/feed.ics")
