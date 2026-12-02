"""
Tests for ETags and 304 answers (utils/http_cache.py).
"""

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from utils.http_cache import cached_json_response, etag_for, matches_etag

PAYLOAD = {"events": [{"uri": "at://x"}], "cursor": None}


def test_etag_is_weak_and_ignores_key_order():
    etag = etag_for({"b": 1, "a": 2})
    assert etag.startswith('W/"') and etag.endswith('"')
    assert etag == etag_for({"a": 2, "b": 1})
    assert etag != etag_for({"a": 3, "b": 1})


@pytest.mark.parametrize(
    ("if_none_match", "matches"),
    [
        (None, False),
        ("", False),
        ("*", True),
        ('"other", W/"other2"', False),
    ],
)
def test_matches_etag_handles_absent_any_and_others(if_none_match, matches):
    assert matches_etag(if_none_match, etag_for(PAYLOAD)) is matches


def test_matches_etag_accepts_weak_or_strong_spelling_in_a_list():
    etag = etag_for(PAYLOAD)
    strong = etag.removeprefix("W/")
    assert matches_etag(f'"other", {strong}', etag)
    assert matches_etag(f"{etag} ", etag)


def test_cached_json_response_answers_304_when_unchanged():
    app = FastAPI()

    @app.get("/thing")
    def thing(request: Request):
        """
        Serve the test payload through the cache helper.

        :param request: the incoming request.
        :returns: the cached JSON response.
        """
        return cached_json_response(request, PAYLOAD)

    client = TestClient(app)
    first = client.get("/thing")
    assert first.status_code == 200 and first.json() == PAYLOAD
    assert first.headers["cache-control"] == "no-cache"
    again = client.get(
        "/thing", headers={"If-None-Match": first.headers["etag"]}
    )
    assert again.status_code == 304 and again.content == b""
