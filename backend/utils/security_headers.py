"""
Security headers on every response.

The page's main Content-Security-Policy is written into index.html at build
time (frontend/build/contentSecurityPolicyBuild.js), because it depends on the
build. A policy in a <meta> tag cannot say who may show the page in a frame,
so that part is sent here as a header, with one more header:

- ``Content-Security-Policy: frame-ancestors 'none'``: no other site may
  embed the app in a frame, so it cannot trick a user into clicking on it
  unseen ("clickjacking").
- ``X-Content-Type-Options: nosniff``: the browser uses a file only as the
  type the server declares (a file served as text is never run as a script).

Browsers apply every policy they receive, so this header and the page's <meta>
policy add up; neither loosens the other.

This is a plain ASGI middleware (not Starlette's BaseHTTPMiddleware), so
streamed responses such as the live notification stream pass through untouched.
"""

from __future__ import annotations

from starlette.types import ASGIApp, Message, Receive, Scope, Send

FRAME_ANCESTORS_POLICY = "frame-ancestors 'none'"
NO_SNIFF = "nosniff"

SECURITY_HEADERS: tuple[tuple[bytes, bytes], ...] = (
    (b"content-security-policy", FRAME_ANCESTORS_POLICY.encode("latin-1")),
    (b"x-content-type-options", NO_SNIFF.encode("latin-1")),
)

HTTP_SCOPE_TYPE = "http"
RESPONSE_START_MESSAGE = "http.response.start"


def with_security_headers(message: Message) -> Message:
    """
    Add the security headers to a response's start message, replacing any
    copies already there.

    :param message: an ASGI ``http.response.start`` message.

    :returns: the message with the security headers set.
    """

    names = {name for name, _header_value in SECURITY_HEADERS}
    kept = [
        (name, value)
        for name, value in message.get("headers", [])
        if name.lower() not in names
    ]
    return {**message, "headers": [*kept, *SECURITY_HEADERS]}


class SecurityHeadersMiddleware:
    """
    ASGI middleware that adds the security headers to every HTTP response.
    """

    def __init__(self, app: ASGIApp) -> None:
        """
        Wrap an ASGI application.

        :param app: the application whose responses get the headers.
        """

        self.app = app

    async def __call__(
        self, scope: Scope, receive: Receive, send: Send
    ) -> None:
        """
        Handle one request, adding the headers when its response starts.

        :param scope: the ASGI connection scope.
        :param receive: receives request messages.
        :param send: sends response messages.
        """

        if scope["type"] != HTTP_SCOPE_TYPE:
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            """
            Pass a response message on, with the headers added to its start.

            :param message: an ASGI response message.
            """

            if message["type"] == RESPONSE_START_MESSAGE:
                message = with_security_headers(message)
            await send(message)

        await self.app(scope, receive, send_with_headers)
