"""
Cache lifetimes of the built frontend's files (utils/static_files.py).
"""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from utils.static_files import (
    HASHED_ASSET_CACHE_CONTROL,
    REVALIDATE_CACHE_CONTROL,
    FrontendStaticFiles,
    cache_control_for,
)

HTTP_OK = 200
HTTP_NOT_MODIFIED = 304
HTTP_NOT_FOUND = 404


@pytest.mark.parametrize(
    "relative_path",
    [
        "assets/index-B1X44zAG.js",
        "assets/index-f4MXhLRG.css",
        "assets/triton-CLN2qAT-.webp",
        "/assets/leaflet.markercluster-src-w2fkfoR6.js",
        "assets\\index-B1X44zAG.js",  # how StaticFiles spells it on Windows
    ],
)
def test_hashed_assets_are_cached_for_a_year(relative_path):
    assert cache_control_for(relative_path) == HASHED_ASSET_CACHE_CONTROL


@pytest.mark.parametrize(
    "relative_path",
    [
        "",
        ".",
        "index.html",
        "sw.js",
        "manifest.webmanifest",
        "icon.svg",
        "assets",  # the folder itself, not a hashed file
        "assets/",
        "not-assets/index.js",
        "nested/assets/index.js",
    ],
)
def test_files_that_keep_their_name_are_always_revalidated(relative_path):
    assert cache_control_for(relative_path) == REVALIDATE_CACHE_CONTROL


@pytest.fixture
def frontend_client(tmp_path):
    """
    A client for an app that serves a tiny built frontend from tmp_path.

    :param tmp_path: pytest's per-test temporary folder.

    :returns: a TestClient for the app.
    """
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<html></html>", encoding="utf-8")
    (tmp_path / "sw.js").write_text("// worker", encoding="utf-8")
    (tmp_path / "assets" / "index-abc123.js").write_text(
        "export {};", encoding="utf-8"
    )
    app = FastAPI()
    app.mount("/", FrontendStaticFiles(directory=tmp_path, html=True))
    return TestClient(app)


def test_served_files_carry_their_cache_control(frontend_client):
    expected_headers = {
        "/": REVALIDATE_CACHE_CONTROL,
        "/index.html": REVALIDATE_CACHE_CONTROL,
        "/sw.js": REVALIDATE_CACHE_CONTROL,
        "/assets/index-abc123.js": HASHED_ASSET_CACHE_CONTROL,
    }
    for url, cache_control in expected_headers.items():
        response = frontend_client.get(url)
        assert response.status_code == HTTP_OK, url
        assert response.headers["cache-control"] == cache_control, url


def test_a_revalidated_unchanged_file_is_a_304_with_the_same_header(
    frontend_client,
):
    first = frontend_client.get("/sw.js")
    again = frontend_client.get(
        "/sw.js", headers={"If-None-Match": first.headers["etag"]}
    )
    assert again.status_code == HTTP_NOT_MODIFIED
    assert again.headers["cache-control"] == REVALIDATE_CACHE_CONTROL


def test_a_missing_file_is_still_a_404(frontend_client):
    assert (
        frontend_client.get("/assets/missing.js").status_code == HTTP_NOT_FOUND
    )
