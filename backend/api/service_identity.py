"""
GET /.well-known/did.json: this backend's own DID document.

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): service auth
tokens (identity/service_auth.py) are addressed to a service by its DID. A
"did:web:<domain>" DID is defined by the document its domain serves here, so
in production, where the backend's DID is did:web of the public site, this
route publishes it: who we are, and the service tokens may be addressed to
("#triton_notifications"). Elsewhere (local development, or a SERVICE_DID
hosted somewhere else) there is nothing to publish and it answers 404.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status

from api.deps import get_app_settings
from config import Settings, did_web_for_site
from identity.service_auth import NOTIFICATIONS_SERVICE_ID

router = APIRouter()

DID_DOCUMENT_PATH = "/.well-known/did.json"
DID_CONTEXT = ["https://www.w3.org/ns/did/v1"]
NOTIFICATIONS_SERVICE_TYPE = "TritonEventFeedNotifications"


def service_did_document(settings: Settings) -> dict[str, Any] | None:
    """
    This backend's DID document, when this site hosts its did:web DID.

    :param settings: the validated backend settings.
    :returns: the document, or None when there is nothing to publish here.
    """
    site_url = settings.public_site_url
    if site_url is None or settings.service_did != did_web_for_site(site_url):
        return None
    return {
        "@context": DID_CONTEXT,
        "id": settings.service_did,
        "service": [
            {
                "id": f"#{NOTIFICATIONS_SERVICE_ID}",
                "type": NOTIFICATIONS_SERVICE_TYPE,
                "serviceEndpoint": site_url,
            }
        ],
    }


@router.get(DID_DOCUMENT_PATH)
def did_document(
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> dict[str, Any]:
    """
    Serve this backend's DID document.

    :param settings: the validated backend settings.
    :returns: the document.
    :raises HTTPException: 404 when this site does not host the backend's
        DID (e.g. local development).
    """
    document = service_did_document(settings)
    if document is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "no DID is hosted on this site"
        )
    return document
