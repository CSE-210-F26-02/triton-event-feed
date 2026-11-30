"""
GET /api/health, GET /api/health/check and GET /api/config: liveness and
public app config.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from api.deps import get_app_settings
from atproto_ids import EVENT_NSID, LISTENER_NSID
from config import Settings
from identity.service_auth import GET_NOTIFICATIONS_METHOD, service_audience

router = APIRouter(prefix="/api")

HEALTH_CHECK_STATUS = "API is running"


@router.get("/health")
def health() -> dict[str, bool]:
    """
    Report that the API is up (used by e2e tests and load balancers).

    :returns: {"ok": True}.
    """
    return {"ok": True}


@router.get("/health/check", deprecated=True)
def health_check() -> dict[str, str]:
    """
    Report that the API is up, as a readable status message.

    Deprecated: use /api/health. Kept only for callers that already use
    this path; the OpenAPI reference (/docs) marks it deprecated.

    :returns: {"status": "API is running"}.
    """
    return {"status": HEALTH_CHECK_STATUS}


@router.get("/config")
def config(
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> dict[str, object]:
    """
    Return the settings the frontend needs to pick its behaviour.

    :param settings: the validated backend settings.
    :returns: Whether demo mode and the live network feed (Jetstream) are
        on, the names (NSIDs) of our event and listener record types, and
        what a service auth token for notifications must say: its audience
        (this backend's DID and service) and its method.
    """
    return {
        "devMode": settings.dev_mode,
        "jetstreamEnabled": settings.jetstream_enabled,
        "eventNsid": EVENT_NSID,
        "listenerNsid": LISTENER_NSID,
        "notificationsAudience": service_audience(settings.service_did),
        "notificationsMethod": GET_NOTIFICATIONS_METHOD,
    }
