"""
SSRF guard: only allow fetching URLs whose host resolves to public IP
addresses.

SSRF ("server-side request forgery") is tricking a server into fetching an
address only it can reach, such as localhost or a cloud metadata service
(169.254.169.254). Checking the URL a user typed is not enough: a public
server can answer with a redirect to a private address. So the check and
the fetch live together here: get_with_guarded_redirects checks every URL
before requesting it, including each redirect target.

Remaining limit: the host is resolved once by the check and again by the
HTTP client, so a DNS server that changes its answer between the two (DNS
rebinding) is not stopped here.
"""

from __future__ import annotations

import ipaddress
import socket
from collections.abc import Callable
from urllib.parse import urlsplit

import httpx

ALLOWED_SCHEMES = ("http", "https")
DEFAULT_PORT = 443
# getaddrinfo() returns (family, type, proto, canonname, sockaddr) tuples;
# sockaddr[0] is the IP address.
SOCKADDR_INDEX = 4
IPV6_ZONE_SEPARATOR = "%"
# Most redirects one fetch follows; httpx's own default is 20.
MAX_REDIRECTS = 5
LOCATION_HEADER = "location"

# Decides whether a URL may be fetched: True to allow it.
type UrlGuard = Callable[[str], bool]


class UnsafeUrlError(Exception):
    """
    A fetch was refused because a URL (the first one or a redirect target)
    failed the URL guard. Not a ValueError on purpose, so callers that map
    ValueError to "bad content" cannot swallow it.

    :ivar url: the refused URL.
    """

    def __init__(self, url: str) -> None:
        """
        Create the error.

        :param url: the refused URL.
        """
        super().__init__(f"refused to fetch a non-public URL: {url}")
        self.url = url


def trust_configured_url(url: str) -> bool:
    """
    Allow any URL. For addresses the operator configured (ICAL_FEED_URLS),
    which may deliberately point at a private host; never for user input.

    :param url: the URL about to be fetched (unused).
    :returns: always True.
    """
    return True


def is_public_url(url: str, resolve=socket.getaddrinfo) -> bool:
    """
    True when url is http(s) and every address of its host is public.

    :param url: the URL about to be fetched.
    :param resolve: DNS lookup function (injected so tests need no network).
    :returns: False for other schemes, unresolvable hosts, or any private,
        loopback or link-local address.
    """
    parts = urlsplit(url)
    if parts.scheme not in ALLOWED_SCHEMES or not parts.hostname:
        return False
    try:
        address_infos = resolve(
            parts.hostname,
            parts.port or DEFAULT_PORT,
            proto=socket.IPPROTO_TCP,
        )
    except (OSError, UnicodeError):
        return False
    addresses = {
        ipaddress.ip_address(
            address_info[SOCKADDR_INDEX][0].split(IPV6_ZONE_SEPARATOR)[0]
        )
        for address_info in address_infos
    }
    return bool(addresses) and all(address.is_global for address in addresses)


def _redirect_target(response: httpx.Response) -> str:
    """
    Resolve a redirect's Location header against the URL that sent it.

    :param response: a response whose has_redirect_location is True.
    :returns: the absolute URL it redirects to.
    """
    return str(response.url.join(response.headers[LOCATION_HEADER]))


async def get_with_guarded_redirects(
    client: httpx.AsyncClient,
    url: str,
    url_guard: UrlGuard,
    timeout_seconds: float,
    max_redirects: int = MAX_REDIRECTS,
) -> httpx.Response:
    """
    GET a URL, following redirects one at a time and checking every URL
    with url_guard before requesting it.

    :param client: the HTTP client to send the requests with.
    :param url: the first URL to fetch.
    :param url_guard: True for URLs that may be fetched, e.g. is_public_url.
    :param timeout_seconds: the timeout for each request.
    :param max_redirects: the most redirects to follow.
    :returns: the first response that is not a redirect.
    :raises UnsafeUrlError: when any URL on the way fails url_guard.
    :raises httpx.TooManyRedirects: after more than max_redirects redirects.
    :raises httpx.HTTPError: when a request fails.
    :raises ValueError: when max_redirects is negative.
    """
    if max_redirects < 0:
        raise ValueError("max_redirects must be 0 or more")
    current_url = url
    for _request_number in range(max_redirects + 1):
        if not url_guard(current_url):
            raise UnsafeUrlError(current_url)
        response = await client.get(
            current_url, timeout=timeout_seconds, follow_redirects=False
        )
        if not response.has_redirect_location:
            return response
        current_url = _redirect_target(response)
    raise httpx.TooManyRedirects(
        f"more than {max_redirects} redirects",
        request=httpx.Request("GET", current_url),
    )
