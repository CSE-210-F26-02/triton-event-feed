"""
Read an account's subscriptions and notifications (JSON and live SSE).

Subscriptions are app.communitymap.subscription records that each user saves
in their own account (on their PDS); the indexer (ingest/processor.py) learns
them from Jetstream, keyed by the account's DID. There is therefore no route
to subscribe or unsubscribe here: only the account's owner can write those
records, so nobody can subscribe someone else. Every route takes the
subscriber's DID as ?subscriberId=.

Notifications are only given to their account's owner. Reading them needs a
service auth token (identity/service_auth.py) issued by that account's own
server, bound to app.communitymap.getNotifications, in an "Authorization:
Bearer" header. The live stream is opened with a one-time ticket obtained the
same way (identity/stream_tickets.py), because EventSource cannot send
headers. The subscription list itself stays public, like the subscription
records it comes from. Terms:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md
"""

import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Annotated, Any

from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Query,
    Request,
    status,
)
from fastapi.responses import StreamingResponse

from api.deps import (
    get_live_notifier,
    get_service_auth,
    get_store,
    get_stream_tickets,
)
from atproto_ids import DID_PATTERN, MAX_DID_LENGTH
from identity.service_auth import (
    GET_NOTIFICATIONS_METHOD,
    ServiceAuthError,
    ServiceAuthVerifier,
    bearer_token,
)
from identity.stream_tickets import TICKET_LIFETIME_SECONDS, StreamTickets
from models import Notification
from notify.base import LiveNotifier
from store.base import EventStore

router = APIRouter(prefix="/api")

PING_INTERVAL_SECONDS = 15.0


# Tells the client which kind of credential to send (RFC 6750).
BEARER_CHALLENGE = {"WWW-Authenticate": "Bearer"}
# A ticket is a 43-character URL-safe string; anything longer is refused.
MAX_TICKET_LENGTH = 128

SSE_MEDIA_TYPE = "text/event-stream"
SSE_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
SSE_CONNECTED_FRAME = ": connected\n\n"
SSE_PING_FRAME = ": ping\n\n"

Store = Annotated[EventStore, Depends(get_store)]
SubscriberDidQuery = Annotated[
    str,
    Query(
        alias="subscriberId",
        pattern=DID_PATTERN,
        max_length=MAX_DID_LENGTH,
        description="The subscriber's account id (DID), e.g. did:plc:ab12cd.",
    ),
]


async def require_subscriber(
    subscriber_id: SubscriberDidQuery,
    verifier: Annotated[ServiceAuthVerifier, Depends(get_service_auth)],
    authorization: Annotated[str | None, Header()] = None,
) -> str:
    """
    Let the request through only when it proves it comes from subscriberId.

    :param subscriber_id: ?subscriberId=, the DID whose notifications are
        asked for.
    :param verifier: checks the service auth token.
    :param authorization: the Authorization header ("Bearer <token>").
    :returns: the subscriber's DID, now proven.
    :raises HTTPException: 401 for a missing or invalid token, 403 for a
        valid token from another account.
    """
    try:
        token = bearer_token(authorization)
        issuer_did = await verifier.verify(token, GET_NOTIFICATIONS_METHOD)
    except ServiceAuthError as error:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(error),
            headers=BEARER_CHALLENGE,
        ) from error
    if issuer_did != subscriber_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="the token belongs to another account",
        )
    return subscriber_id


ProvenSubscriber = Annotated[str, Depends(require_subscriber)]


def _notification_json(notification: Notification) -> dict[str, Any]:
    """
    Serialise a notification with camelCase keys.

    :param notification: the notification to send.
    :returns: its JSON-ready dictionary.
    """
    return notification.model_dump(mode="json", by_alias=True)


@router.get("/subscriptions")
def list_subscriptions(
    subscriber_id: SubscriberDidQuery, store: Store
) -> list[str]:
    """
    Return the ids of every event an account is subscribed to, as the index
    knows them (from the account's subscription records).

    :param subscriber_id: ?subscriberId=, the subscriber's DID.
    :param store: the event index.
    :returns: the events' ids (AT URIs).
    """
    return store.subscriptions_of(subscriber_id)


@router.get("/notifications")
def list_notifications(
    subscriber_id: ProvenSubscriber,
    store: Store,
    since: Annotated[int, Query(ge=0)] = 0,
) -> list[dict[str, Any]]:
    """
    Return an account's notifications newer than the id `since`, to that
    account only (see require_subscriber).

    :param subscriber_id: ?subscriberId=, the subscriber's DID, proven by
        the request's service auth token.
    :param store: the event index.
    :param since: ?since=, the id of the last notification the client saw.
    :returns: the notifications as camelCase JSON, oldest first.
    """
    notifications = store.list_notifications(subscriber_id, since)
    return [_notification_json(notification) for notification in notifications]


async def sse_messages(
    notifier: LiveNotifier,
    subscriber_id: str,
    is_disconnected: Callable[[], Awaitable[bool]],
    ping_interval_seconds: float = PING_INTERVAL_SECONDS,
) -> AsyncGenerator[str]:
    """
    Yield SSE frames for one client until it disconnects.

    The client's queue is always released, even if the stream errors.

    :param notifier: the live notifier the client listens to.
    :param subscriber_id: the subscriber's DID.
    :param is_disconnected: returns True once the client has gone away.
    :param ping_interval_seconds: idle time before a keep-alive ping.
    :yields: SSE frames: a connected comment, pings and notification events.
    """
    queue = notifier.connect(subscriber_id)
    try:
        yield SSE_CONNECTED_FRAME
        while not await is_disconnected():
            try:
                notification = await asyncio.wait_for(
                    queue.get(), timeout=ping_interval_seconds
                )
            except TimeoutError:
                yield SSE_PING_FRAME
                continue
            notification_json = notification.model_dump_json(by_alias=True)
            yield f"id: {notification.id}\ndata: {notification_json}\n\n"
    finally:
        notifier.disconnect(subscriber_id, queue)


@router.post("/notifications/stream-ticket")
def issue_stream_ticket(
    subscriber_id: ProvenSubscriber,
    tickets: Annotated[StreamTickets, Depends(get_stream_tickets)],
) -> dict[str, Any]:
    """
    Give the account a one-time ticket for opening its live stream.

    :param subscriber_id: ?subscriberId=, the subscriber's DID, proven by
        the request's service auth token.
    :param tickets: the ticket store.
    :returns: {"ticket": ..., "expiresInSeconds": ...}.
    """
    return {
        "ticket": tickets.issue(subscriber_id),
        "expiresInSeconds": TICKET_LIFETIME_SECONDS,
    }


@router.get("/notifications/stream")
async def stream_notifications(
    request: Request,
    subscriber_id: SubscriberDidQuery,
    ticket: Annotated[str, Query(min_length=1, max_length=MAX_TICKET_LENGTH)],
    tickets: Annotated[StreamTickets, Depends(get_stream_tickets)],
    notifier: Annotated[LiveNotifier | None, Depends(get_live_notifier)],
) -> StreamingResponse:
    """
    Stream an account's notifications live over Server-Sent Events.

    :param request: the HTTP request, checked to stop when the client leaves.
    :param subscriber_id: ?subscriberId=, the subscriber's DID.
    :param ticket: ?ticket=, a one-time ticket from POST
        /api/notifications/stream-ticket for this subscriber.
    :param tickets: the ticket store.
    :param notifier: the live notifier, or None when live push is off.
    :returns: a text/event-stream response that stays open.
    :raises HTTPException: 401 for an unknown, used or expired ticket; 503
        when the notifier cannot push live updates.
    """
    if not tickets.redeem(ticket, subscriber_id):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="the stream ticket is unknown, used or expired",
        )
    if notifier is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="live notifications unavailable",
        )
    return StreamingResponse(
        sse_messages(notifier, subscriber_id, request.is_disconnected),
        media_type=SSE_MEDIA_TYPE,
        headers=SSE_HEADERS,
    )
