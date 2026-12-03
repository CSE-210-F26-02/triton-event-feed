"""
Tests for the subscription and notification routes (api/subscriptions.py),
including the live SSE stream. Subscriptions are keyed by the subscriber's
DID and come from their subscription records (saved directly in the store
here, as the indexer would).
"""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from api.deps import get_live_notifier
from models import Notification
from notify.service import SubscriptionNotifier
from notify.sse import sse_messages
from tests.conftest import SUBSCRIBER_DID, subscription_record_uri
from tests.ingest_fakes import FakeNotifier
from tests.service_auth_fakes import FakeAccount, make_test_account

OTHER_SUBSCRIBER_DID = "did:web:other.example.edu"


def subscribe(store, subscriber_did: str, event_uri: str, key: str = "s1"):
    """
    Record a subscription as the indexer does when it sees the record.

    :param store: the event index.
    :param subscriber_did: the subscriber's DID (the record's author).
    :param event_uri: the event followed.
    :param key: the subscription record's key.
    """
    store.save_subscription(
        subscription_record_uri(subscriber_did, key), subscriber_did, event_uri
    )


def signed_in(account: FakeAccount, **claims) -> dict[str, str]:
    """
    The Authorization header of a request the account's own PDS signed for.

    :param account: the account proving who it is.
    :param claims: token claims to change, to test refusals.
    :returns: {"Authorization": "Bearer <service auth token>"}.
    """
    return {"Authorization": f"Bearer {account.service_token(**claims)}"}


def test_lists_an_accounts_subscriptions_by_did(client, store, make_event):
    event = make_event()
    store.upsert_event(event)
    subscribe(store, SUBSCRIBER_DID, event.uri)
    response = client.get(
        "/api/subscriptions", params={"subscriberId": SUBSCRIBER_DID}
    )
    assert response.json() == [event.uri]
    other = client.get(
        "/api/subscriptions", params={"subscriberId": OTHER_SUBSCRIBER_DID}
    )
    assert other.json() == []


def test_nobody_can_subscribe_someone_else_through_the_api(client):
    body = {"subscriberId": SUBSCRIBER_DID, "eventUri": "at://x"}
    assert client.post("/api/subscriptions", json=body).status_code == 405
    assert (
        client.request("DELETE", "/api/subscriptions", json=body).status_code
        == 405
    )


@pytest.mark.parametrize(
    "invalid_subscriber_id",
    ["subscriber-123", "did:", "did:PLC:abc", "did:plc:", "did:plc:a b"],
)
def test_subscriber_id_must_be_a_did(client, invalid_subscriber_id):
    for path in (
        "/api/subscriptions",
        "/api/notifications",
        "/api/notifications/stream",
    ):
        response = client.get(
            path, params={"subscriberId": invalid_subscriber_id}
        )
        assert response.status_code == 422, (path, invalid_subscriber_id)


def test_subscriber_id_is_required_and_bounded(client):
    assert client.get("/api/notifications").status_code == 422
    too_long = "did:plc:" + "a" * 2048
    response = client.get(
        "/api/notifications", params={"subscriberId": too_long}
    )
    assert response.status_code == 422


async def test_publish_persists_and_lists(
    client, store, notifier, make_event, subscriber_account
):
    event = make_event()
    store.upsert_event(event)
    subscribe(store, SUBSCRIBER_DID, event.uri)
    subscribe(store, OTHER_SUBSCRIBER_DID, event.uri)
    subscribe(store, SUBSCRIBER_DID, event.uri, key="duplicate")
    # Two subscribers (the duplicate record does not count twice).
    assert await notifier.publish(event.uri, "updated", "Time changed") == 2
    assert await notifier.publish("at://no-subs", "updated", "x") == 0

    body = client.get(
        "/api/notifications",
        params={"subscriberId": SUBSCRIBER_DID},
        headers=signed_in(subscriber_account),
    ).json()
    assert len(body) == 1
    notification = body[0]
    assert (
        notification["subscriberId"],
        notification["eventUri"],
        notification["kind"],
        notification["message"],
    ) == (SUBSCRIBER_DID, event.uri, "updated", "Time changed")
    since = client.get(
        "/api/notifications",
        params={"subscriberId": SUBSCRIBER_DID, "since": notification["id"]},
        headers=signed_in(subscriber_account),
    )
    assert since.json() == []


async def next_message(connection) -> str:
    """
    Read the next notification a live connection received, failing fast
    instead of hanging when none arrives.

    :param connection: the live connection to read.
    :returns: the notification's message.
    """
    async with asyncio.timeout(1):
        notification = await anext(connection)
    return notification.message


async def test_publish_pushes_to_all_tabs(store, notifier):
    subscribe(store, SUBSCRIBER_DID, "at://e")
    first_tab, second_tab = (
        notifier.connect(SUBSCRIBER_DID),
        notifier.connect(SUBSCRIBER_DID),
    )
    assert notifier.live_connection_count(SUBSCRIBER_DID) == 2
    await notifier.publish("at://e", "announcement", "Doors open")
    assert await next_message(first_tab) == "Doors open"
    assert await next_message(second_tab) == "Doors open"
    first_tab.close()
    assert notifier.live_connection_count(SUBSCRIBER_DID) == 1
    await notifier.publish("at://e", "announcement", "Second")
    with pytest.raises(StopAsyncIteration):  # a closed tab gets nothing
        await anext(first_tab)
    assert await next_message(second_tab) == "Second"
    second_tab.close()
    second_tab.close()  # idempotent
    assert notifier.live_connection_count(SUBSCRIBER_DID) == 0


async def test_sse_messages_stream(store, notifier):
    subscribe(store, SUBSCRIBER_DID, "at://e")
    disconnected = False

    async def is_disconnected() -> bool:
        """
        Report whether the fake client has left.

        :returns: the test's `disconnected` flag.
        """
        return disconnected

    sse_stream = sse_messages(
        notifier, SUBSCRIBER_DID, is_disconnected, ping_interval_seconds=0.01
    )
    assert await anext(sse_stream) == ": connected\n\n"
    assert await anext(sse_stream) == ": ping\n\n"

    await notifier.publish("at://e", "deleted", "Cancelled")
    frame = await anext(sse_stream)
    lines = frame.split("\n")
    assert lines[0].startswith("id: ")
    notification = Notification.model_validate_json(
        lines[1].removeprefix("data: ")
    )
    assert (
        notification.kind,
        notification.message,
        notification.subscriber_did,
    ) == ("deleted", "Cancelled", SUBSCRIBER_DID)

    disconnected = True
    await asyncio.sleep(0.02)
    assert [frame async for frame in sse_stream] in ([], [": ping\n\n"])
    assert notifier.live_connection_count(SUBSCRIBER_DID) == 0


async def test_sse_releases_queue_on_close(notifier):
    async def never() -> bool:
        """
        A client that never disconnects on its own.

        :returns: False.
        """
        return False

    sse_stream = sse_messages(
        notifier, SUBSCRIBER_DID, never, ping_interval_seconds=10
    )
    await anext(sse_stream)
    assert notifier.live_connection_count(SUBSCRIBER_DID) == 1
    await sse_stream.aclose()
    assert notifier.live_connection_count(SUBSCRIBER_DID) == 0


def test_live_notifier_dependency_accepts_only_live_notifiers(app, notifier):
    request = SimpleNamespace(app=app)
    assert get_live_notifier(request) is notifier  # type: ignore[arg-type]
    app.state.notifier = FakeNotifier()  # can publish, cannot stream
    assert get_live_notifier(request) is None  # type: ignore[arg-type]


def stream_ticket(client, account: FakeAccount) -> str:
    """
    Get a one-time stream ticket for an account.

    :param client: the API test client.
    :param account: the account the stream is for.
    :returns: the ticket.
    """
    response = client.post(
        "/api/notifications/stream-ticket",
        params={"subscriberId": account.did},
        headers=signed_in(account),
    )
    assert response.status_code == 200, response.text
    assert response.json()["expiresInSeconds"] > 0
    return response.json()["ticket"]


def test_stream_endpoint_503_without_a_live_notifier(
    app, client, subscriber_account
):
    app.state.notifier = FakeNotifier()
    response = client.get(
        "/api/notifications/stream",
        params={
            "subscriberId": SUBSCRIBER_DID,
            "ticket": stream_ticket(client, subscriber_account),
        },
    )
    assert response.status_code == 503


def test_notifications_need_a_token_from_the_account_itself(
    client, subscriber_account
):
    params = {"subscriberId": SUBSCRIBER_DID}
    missing = client.get("/api/notifications", params=params)
    assert missing.status_code == 401
    assert missing.headers["www-authenticate"] == "Bearer"
    bad = client.get(
        "/api/notifications",
        params=params,
        headers={"Authorization": "Bearer x"},
    )
    assert bad.status_code == 401
    wrong_method = client.get(
        "/api/notifications",
        params=params,
        headers=signed_in(subscriber_account, lxm="app.example.other"),
    )
    assert wrong_method.status_code == 401
    authorized = client.get(
        "/api/notifications",
        params=params,
        headers=signed_in(subscriber_account),
    )
    assert authorized.status_code == 200


def test_one_account_cannot_read_anothers_notifications(
    app, client, subscriber_account
):
    snoop = make_test_account("did:plc:snoop")
    app.state.service_auth.signing_keys.register_document(snoop.did_document())
    # A valid token, but for the snoop's own DID, not the subscriber's.
    response = client.get(
        "/api/notifications",
        params={"subscriberId": SUBSCRIBER_DID},
        headers=signed_in(snoop),
    )
    assert response.status_code == 403
    ticket_response = client.post(
        "/api/notifications/stream-ticket",
        params={"subscriberId": SUBSCRIBER_DID},
        headers=signed_in(snoop),
    )
    assert ticket_response.status_code == 403


def test_the_stream_needs_a_fresh_ticket_for_the_same_account(
    client, subscriber_account
):
    stream = "/api/notifications/stream"
    assert (
        client.get(stream, params={"subscriberId": SUBSCRIBER_DID}).status_code
        == 422
    )
    made_up = client.get(
        stream, params={"subscriberId": SUBSCRIBER_DID, "ticket": "made-up"}
    )
    assert made_up.status_code == 401
    ticket = stream_ticket(client, subscriber_account)
    other_account = client.get(
        stream, params={"subscriberId": "did:plc:other", "ticket": ticket}
    )
    assert other_account.status_code == 401  # and the ticket is now used up


async def test_notifications_are_stamped_by_the_injected_clock(
    store, make_event
):
    fixed_time = datetime(2026, 12, 1, 18, 0, tzinfo=UTC)
    stamping_notifier = SubscriptionNotifier(store, clock=lambda: fixed_time)
    event = make_event()
    store.upsert_event(event)
    subscribe(store, SUBSCRIBER_DID, event.uri)
    await stamping_notifier.publish(event.uri, "updated", "Moved")
    (notification,) = store.list_notifications(SUBSCRIBER_DID)
    assert notification.created_at == fixed_time
