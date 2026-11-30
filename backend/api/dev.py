"""
Development-only API routes.
Used to demo and test the app without a real AT Protocol account or network
connection. They exist only when DEV_MODE is on.

POST /api/dev/records: pretend a record change arrived from the network.
POST /api/dev/did-documents: pretend an account's DID document is published,
so service auth tokens signed by a test account can be checked offline.

Normally events reach us when a host saves a record in their own AT Protocol
account and Jetstream (the live network feed) tells us about the change, a
"commit". In dev mode this route accepts a message shaped exactly like a
Jetstream commit and feeds it straight to the CommitProcessor, so the app
can be demoed and tested without a real account or network access.
See `docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md`.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, HTTPException, status

from api.deps import get_app_settings, get_processor, get_signing_keys
from config import Settings
from identity.did_documents import DevSigningKeyResolver, SigningKeyResolver
from ingest.commit import MessageHandler

router = APIRouter(prefix="/api")


def require_dev_mode(
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> None:
    """
    Hide the route (404) unless dev mode is on.

    :param settings: the validated backend settings.

    :raises HTTPException: 404 when settings.dev_mode is False.
    """

    if not settings.dev_mode:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not Found")


@router.post("/dev/records", dependencies=[Depends(require_dev_mode)])
async def post_dev_record(
    message: Annotated[dict[str, Any], Body()],
    processor: Annotated[MessageHandler, Depends(get_processor)],
) -> dict[str, bool]:
    """
    Process one Jetstream-shaped message as if it came from the network.

    :param message: a message shaped like Jetstream's, e.g. {"did": ...,
        "kind": "commit", "commit": {"operation": "create", ...}}.
    :param processor: the commit processor.

    :returns: {"ok": True} once the message has been handled.
    """

    await processor.handle(message)
    return {"ok": True}


@router.post("/dev/did-documents", dependencies=[Depends(require_dev_mode)])
def post_dev_did_document(
    document: Annotated[dict[str, Any], Body()],
    signing_keys: Annotated[SigningKeyResolver, Depends(get_signing_keys)],
) -> dict[str, str]:
    """
    Use this DID document instead of looking the account up on the network.

    :param document: a DID document with an id and an #atproto key.
    :param signing_keys: the resolver that service auth asks.

    :returns: {"did": the DID it was registered for}.

    :raises HTTPException: 404 when the server's resolver is not the dev
        one (a second lock behind require_dev_mode), 400 when the document
        has no id or no key.
    """

    if not isinstance(signing_keys, DevSigningKeyResolver):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not Found")
    try:
        return {"did": signing_keys.register_document(document)}
    except ValueError as error:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(error)) from error
