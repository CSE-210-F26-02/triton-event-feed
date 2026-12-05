"""
HTTP caching for JSON responses: ETags and 304 Not Modified.

An ETag is a short fingerprint of a response body. The browser sends it
back in If-None-Match; when the body has not changed, we answer 304 with no
body, which saves the download on a slow connection. Any route can use
cached_json_response; nothing here knows about events.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from fastapi import Request, Response, status
from fastapi.responses import JSONResponse

# Browsers must ask again every time (they may still use the 304 answer).
CACHE_CONTROL = "no-cache"
# A weak ETag: equal bodies, not necessarily byte-for-byte equal responses.
ETAG_WEAK_PREFIX = "W/"
# If-None-Match: * matches any version.
ETAG_ANY = "*"
# Hex characters of the SHA-256 digest kept in the ETag.
ETAG_HASH_LENGTH = 24
ETAG_LIST_SEPARATOR = ","
IF_NONE_MATCH_HEADER = "if-none-match"

# The OpenAPI reference's entry for the 304 answer; routes that reply with
# cached_json_response pass it as responses= so /docs lists it.
NOT_MODIFIED_OPENAPI_RESPONSES: dict[int | str, dict[str, Any]] = {
    status.HTTP_304_NOT_MODIFIED: {
        "description": (
            "Not Modified: the If-None-Match header names the current ETag;"
            " the body is empty."
        )
    }
}


def etag_for(payload: Any) -> str:
    """
    Compute a weak ETag: a hash of the payload's canonical JSON.

    :param payload: the JSON-serializable response body.
    :returns: the ETag header value, e.g. 'W/"3f2a..."'.
    """
    canonical_json = json.dumps(
        payload, sort_keys=True, separators=(",", ":")
    ).encode()
    digest = hashlib.sha256(canonical_json).hexdigest()[:ETAG_HASH_LENGTH]
    return f'{ETAG_WEAK_PREFIX}"{digest}"'


def matches_etag(if_none_match: str | None, etag: str) -> bool:
    """
    Check whether the client already has this version of the response.

    :param if_none_match: the request's If-None-Match header, or None.
    :param etag: the current ETag.
    :returns: True when the header names etag (or "*").
    """
    if not if_none_match:
        return False
    target = etag.removeprefix(ETAG_WEAK_PREFIX)
    for token in if_none_match.split(ETAG_LIST_SEPARATOR):
        candidate = token.strip()
        if candidate == ETAG_ANY:
            return True
        if candidate.removeprefix(ETAG_WEAK_PREFIX) == target:
            return True
    return False


def cached_json_response(request: Request, payload: Any) -> Response:
    """
    Send payload with an ETag, or 304 if the client already has it.

    :param request: the incoming HTTP request (for its If-None-Match
        header).
    :param payload: the JSON-serialisable response body.
    :returns: a 200 JSON response, or an empty 304 response.
    """
    etag = etag_for(payload)
    headers = {"ETag": etag, "Cache-Control": CACHE_CONTROL}
    if matches_etag(request.headers.get(IF_NONE_MATCH_HEADER), etag):
        return Response(
            status_code=status.HTTP_304_NOT_MODIFIED, headers=headers
        )
    return JSONResponse(content=payload, headers=headers)
