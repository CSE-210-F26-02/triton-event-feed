"""
Serve the built frontend (frontend/dist) with the right cache lifetimes.

`vite build` puts every bundled file (JS, CSS, images) in assets/ with a hash
of its contents in its name, e.g. assets/index-B1X44zAG.js. A changed file gets
a new name, so a browser may keep these for a year without ever asking again.
Every other file keeps the same name across deploys (index.html, sw.js, the
manifest, the icon), so browsers must check with the server before reusing
them ("no-cache"); the ETag and Last-Modified headers StaticFiles already sends
make that check a cheap 304 when nothing changed.
"""

from __future__ import annotations

from pathlib import PureWindowsPath

from starlette.responses import Response
from starlette.staticfiles import StaticFiles
from starlette.types import Scope

# The folder `vite build` writes content-hashed files to (its build.assetsDir).
HASHED_ASSETS_DIR = "assets"
ONE_YEAR_SECONDS = 365 * 24 * 60 * 60
HASHED_ASSET_CACHE_CONTROL = f"public, max-age={ONE_YEAR_SECONDS}, immutable"
REVALIDATE_CACHE_CONTROL = "no-cache"


def cache_control_for(relative_path: str) -> str:
    """
    Choose the Cache-Control header for one file of the built frontend.

    :param relative_path: the requested path inside the frontend folder, e.g.
        "assets/index-B1X44zAG.js", "index.html" or "" (the site root).

    :returns: a one-year immutable lifetime for content-hashed files in
        assets/, and "no-cache" (always revalidate) for everything else.
    """
    # PureWindowsPath splits on both "/" and "\\" on every platform
    # (StaticFiles normalizes request paths with "\\" on Windows); a leading
    # root is dropped.
    path_parts = [
        part
        for part in PureWindowsPath(relative_path).parts
        if part.strip("/\\")
    ]
    is_file_inside_assets = (
        len(path_parts) > 1 and path_parts[0] == HASHED_ASSETS_DIR
    )
    if is_file_inside_assets:
        return HASHED_ASSET_CACHE_CONTROL
    return REVALIDATE_CACHE_CONTROL


class FrontendStaticFiles(StaticFiles):
    """
    StaticFiles that adds a Cache-Control header to every file it serves
    (see cache_control_for). Missing files still raise a 404 as usual.
    """

    async def get_response(self, path: str, scope: Scope) -> Response:
        """
        Serve one file, then set its Cache-Control header.

        :param path: the requested path inside the frontend folder.
        :param scope: the ASGI request scope.

        :returns: the file (200), or an empty 304 when the browser's copy is
            current; both carry the Cache-Control header.
        """
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = cache_control_for(path)
        return response
