"""
GET /api/health and GET /api/config: liveness and public app config.
"""

from typing import Annotated

from fastapi import APIRouter, Depends

from api.deps import get_app_settings
from atproto_ids import EVENT_NSID, GROUP_NSID, LISTENER_NSID
from config import Settings
from identity.service_auth import GET_NOTIFICATIONS_METHOD, service_audience

router = APIRouter(prefix="/api")


@router.get("/health")
def health() -> dict[str, bool]:
    """
    Report that the API is up (used by e2e tests and load balancers).

    :returns: {"ok": True}.
    """
    return {"ok": True}


@router.get("/config")
def config(
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> dict[str, object]:
    """
    Return the settings the frontend needs to pick its behaviour.

    :param settings: the validated backend settings.
    :returns: Whether demo mode and the live network feed (Jetstream) are
        on, the names (NSIDs) of our event, group and listener record types,
        and
        what a service auth token for notifications must say: its audience
        (this backend's DID and service) and its method.
    """
    return {
        "devMode": settings.dev_mode,
        "jetstreamEnabled": settings.jetstream_enabled,
        "eventNsid": EVENT_NSID,
        "groupNsid": GROUP_NSID,
        "listenerNsid": LISTENER_NSID,
        "notificationsAudience": service_audience(settings.service_did),
        "notificationsMethod": GET_NOTIFICATIONS_METHOD,
    }
