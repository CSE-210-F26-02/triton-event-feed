"""
Shared pytest fixtures: an in-memory SQLite store, the real notifier, event
and group factories and an API test client.
"""

from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import events, groups, meta, subscriptions
from atproto_ids import EVENT_NSID, GROUP_NSID, SUBSCRIPTION_NSID
from config import Settings
from identity.stream_tickets import StreamTickets
from models import (
    EventRecord,
    GroupRecord,
    IndexedEvent,
    IndexedGroup,
    Location,
    StrongRef,
)
from notify.service import SubscriptionNotifier
from store.sqlite import SqliteStore
from tests.service_auth_fakes import (
    FakeAccount,
    make_test_account,
    make_verifier,
)
from tests.settings_factory import make_test_settings

type MakeEvent = Callable[..., IndexedEvent]
type MakeGroup = Callable[..., IndexedGroup]

# A well-formed CID for test strongRefs (the same as fixtures/event/).
TEST_CID = "bafyreihooyosut5ztb3xty23uwoyij5ovnqr5qldanntxmah33quatfwoy"


def group_ref(record_key: str, owner_did: str = "did:plc:test") -> StrongRef:
    """
    A link to a group record, as an event's group field holds it.

    :param record_key: the group record's key, e.g. "acm" (also its label).
    :param owner_did: the account that owns the group record.
    :returns: the strongRef.
    """
    return StrongRef(
        uri=f"at://{owner_did}/{GROUP_NSID}/{record_key}", cid=TEST_CID
    )


# The account the API tests subscribe and read notifications as.
SUBSCRIBER_DID = "did:plc:subscriber123"


@pytest.fixture
def now() -> datetime:
    """
    The current time, without microseconds (so it survives a round trip).

    :returns: an aware UTC datetime.
    """
    return datetime.now(UTC).replace(microsecond=0)


@pytest.fixture
def store() -> Iterator[SqliteStore]:
    """
    A fresh in-memory SQLite event index for one test.

    :yields: the store; it is closed after the test.
    """
    sqlite_store = SqliteStore(":memory:")
    yield sqlite_store
    sqlite_store.close()


@pytest.fixture
def notifier(store: SqliteStore) -> SubscriptionNotifier:
    """
    The real notifier, writing to the test's store.

    :param store: the test's event index.
    :returns: the notifier.
    """
    return SubscriptionNotifier(store)


def build_test_event(
    now: datetime,
    rkey: str = "e1",
    *,
    name: str = "Test Event",
    start_in_hours: float = 1,
    end_in_hours: float = 2,
    tags: list[str] | None = None,
    group: str | None = None,
    description: str = "",
    location: str = "Price Center",
    cid: str | None = "bafy1",
    did: str = "did:plc:test",
    **extra: Any,
) -> IndexedEvent:
    """
    Build one network event for a test; times are hour offsets from `now`.

    :param now: the test's current time.
    :param rkey: the record key, the last part of the event's AT URI.
    :param name: the event's name.
    :param start_in_hours: hours from now until it starts.
    :param end_in_hours: hours from now until it ends.
    :param tags: its tags.
    :param group: its group's record key (see group_ref).
    :param description: its description.
    :param location: its place name.
    :param cid: its version fingerprint.
    :param did: the author's permanent account id.
    :param extra: other IndexedEvent fields to set, e.g. author_handle.
    :returns: the event.
    """
    record = EventRecord(
        name=name,
        description=description,
        starts_at=now + timedelta(hours=start_in_hours),
        ends_at=now + timedelta(hours=end_in_hours),
        location=Location(name=location, lat="32.8797", lng="-117.2362"),
        tags=tags or [],
        group=group_ref(group, did) if group else None,
        created_at=now,
    )
    fields: dict[str, Any] = {
        "indexed_at": now,
        "updated_at": now,
        **extra,
    }
    return IndexedEvent(
        uri=f"at://{did}/{EVENT_NSID}/{rkey}",
        cid=cid,
        author_did=did,
        record=record,
        **fields,
    )


def build_test_group(
    now: datetime,
    record_key: str = "acm",
    *,
    name: str = "ACM at UCSD",
    description: str = "",
    did: str = "did:plc:test",
    cid: str | None = TEST_CID,
    **extra: Any,
) -> IndexedGroup:
    """
    Build one indexed group record for a test.

    :param now: when the group was created and indexed.
    :param record_key: the record key; group_ref(record_key, did) links to it.
    :param name: the group's name.
    :param description: what the group is about.
    :param did: the creator's permanent account id.
    :param cid: its version fingerprint.
    :param extra: other IndexedGroup fields to set, e.g. author_handle.
    :returns: the group.
    """
    record = GroupRecord(name=name, description=description, created_at=now)
    fields: dict[str, Any] = {"indexed_at": now, "updated_at": now, **extra}
    return IndexedGroup(
        uri=group_ref(record_key, did).uri,
        cid=cid,
        author_did=did,
        record=record,
        **fields,
    )


@pytest.fixture
def make_group(now: datetime) -> MakeGroup:
    """
    A factory that builds IndexedGroups (build_test_group, bound to `now`).

    :param now: the test's current time.
    :returns: the factory function.
    """
    return partial(build_test_group, now)


@pytest.fixture
def make_event(now: datetime) -> MakeEvent:
    """
    A factory that builds IndexedEvents (build_test_event, bound to `now`).

    :param now: the test's current time.
    :returns: the factory function.
    """
    return partial(build_test_event, now)


@pytest.fixture
def settings() -> Settings:
    """
    Valid backend settings for the API tests, with dev mode on.

    :returns: the settings.
    """
    return make_test_settings(dev_mode=True)


@pytest.fixture
def subscriber_account() -> FakeAccount:
    """
    The test subscriber's account, with its own signing key.

    :returns: an account whose DID is SUBSCRIBER_DID.
    """
    return make_test_account(SUBSCRIBER_DID)


@pytest.fixture
def app(
    store: SqliteStore,
    notifier: SubscriptionNotifier,
    settings: Settings,
    subscriber_account: FakeAccount,
    now: datetime,
) -> FastAPI:
    """
    A FastAPI app with the event, group, meta and subscription routes.

    :param store: the test's event index.
    :param notifier: the test's notifier.
    :param settings: the test's settings.
    :param subscriber_account: the only account service auth knows.
    :param now: the time the app's clock always returns.
    :returns: the app, without background loops.
    """
    app = FastAPI()
    for module in (meta, events, groups, subscriptions):
        app.include_router(module.router)
    app.state.store = store
    app.state.notifier = notifier
    app.state.settings = settings
    app.state.service_auth = make_verifier(subscriber_account)
    app.state.stream_tickets = StreamTickets()
    app.state.clock = lambda: now
    return app


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    """
    An HTTP test client for the app.

    :param app: the app under test.
    :yields: the client, open for the length of the test.
    """
    with TestClient(app) as test_client:
        yield test_client


def subscription_record_uri(subscriber_did: str, record_key: str) -> str:
    """
    The AT URI of a subscription record in a subscriber's account.

    :param subscriber_did: the subscriber's DID (the record's author).
    :param record_key: the record's key, e.g. "3ksub1".
    :returns: at://<DID>/app.communitymap.subscription/<record key>.
    """
    return f"at://{subscriber_did}/{SUBSCRIPTION_NSID}/{record_key}"
