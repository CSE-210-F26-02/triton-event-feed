"""
Security headers on every response (utils/security_headers.py).
"""

import asyncio

from fastapi import FastAPI
from fastapi.responses import StreamingResponse
from fastapi.testclient import TestClient

from main import create_app
from tests.settings_factory import make_test_settings
from utils.security_headers import (
    FRAME_ANCESTORS_POLICY,
    NO_SNIFF,
    SecurityHeadersMiddleware,
    with_security_headers,
)

STREAM_CHUNKS = ("first\n", "second\n")


def _assert_security_headers(headers) -> None:
    """
    Check one response's security headers.

    :param headers: the response headers.
    """

    assert headers["content-security-policy"] == FRAME_ANCESTORS_POLICY
    assert headers["x-content-type-options"] == NO_SNIFF


def test_the_api_and_the_page_carry_the_headers(tmp_path):
    built = tmp_path / "dist"
    built.mkdir()
    (built / "index.html").write_text("<html></html>", encoding="utf-8")
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"), frontend_dir=str(built)
    )
    with TestClient(create_app(settings, background=False)) as client:
        for url in ("/api/health", "/", "/no-such-page"):
            _assert_security_headers(client.get(url).headers)


def test_replaces_copies_instead_of_sending_two():
    message = {
        "type": "http.response.start",
        "status": 200,
        "headers": [
            (b"content-type", b"text/html"),
            (b"X-Content-Type-Options", b"something-else"),
        ],
    }
    headers = with_security_headers(message)["headers"]
    names = [name.lower() for name, _header_value in headers]
    assert names.count(b"x-content-type-options") == 1
    assert (b"content-type", b"text/html") in headers


def test_streamed_responses_still_stream_with_the_headers():
    app = FastAPI()

    async def chunks():
        """
        Yield the stream's chunks, one event-loop turn apart.

        :yields: each text chunk of STREAM_CHUNKS.
        """

        for chunk in STREAM_CHUNKS:
            await asyncio.sleep(0)
            yield chunk

    @app.get("/stream")
    def stream() -> StreamingResponse:
        """
        Answer with a streamed response.

        :returns: the streaming response.
        """

        return StreamingResponse(chunks(), media_type="text/event-stream")

    app.add_middleware(SecurityHeadersMiddleware)
    with TestClient(app) as client:
        response = client.get("/stream")
    assert response.text == "".join(STREAM_CHUNKS)
    _assert_security_headers(response.headers)
