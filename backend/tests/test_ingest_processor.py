"""
Tests for the CommitProcessor (ingest/processor.py): event, listener and
post commits, change messages and hashtag extraction.
"""

from __future__ import annotations

from typing import Any

import pytest

from atproto_ids import (
    EVENT_NSID,
    GROUP_NSID,
    LISTENER_NSID,
    POST_NSID,
    SUBSCRIPTION_NSID,
)
from ingest.diff import diff_events
from ingest.hashtags import extract_hashtags
from ingest.processor import (
    MAX_POST_TEXT_BYTES,
    CommitProcessor,
    propagation_milliseconds,
)
from models import EventRecord, StrongRef
from tests.ingest_fakes import (
    FakeNotifier,
    FakeResolver,
    FakeStore,
    utc_datetime,
)

AUTHOR_DID = "did:plc:alice"
OTHER = "did:plc:mallory"
FIXED_NOW = utc_datetime(2026, 11, 11, 12)
EVENT_URI = f"at://{AUTHOR_DID}/{EVENT_NSID}/ev1"
# event_record()'s createdAt is 12 hours before FIXED_NOW.
TWELVE_HOURS_MS = 12 * 60 * 60 * 1000


def event_record(**overrides: Any) -> dict[str, Any]:
    """
    Build a valid event record's JSON, with fields replaced by overrides.

    :param overrides: field values to replace, by camelCase name.
    :returns: the record.
    """
    record: dict[str, Any] = {
        "$type": EVENT_NSID,
        "name": "Taco Night",
        "description": "Free tacos",
        "startsAt": "2026-11-12T18:00:00Z",
        "endsAt": "2026-11-12T20:00:00Z",
        "location": {"name": "Price Center", "lat": "32.88", "lng": "-117.24"},
        "tags": ["food"],
        "createdAt": "2026-11-11T00:00:00Z",
    }
    record.update(overrides)
    return record


def commit(
    collection: str,
    operation: str,
    rkey: str,
    record: dict[str, Any] | None = None,
    did: str = AUTHOR_DID,
) -> dict[str, Any]:
    """
    Build a Jetstream commit message.

    :param collection: the record type (NSID).
    :param operation: "create", "update" or "delete".
    :param rkey: the record key.
    :param record: the record's content (omitted for deletes).
    :param did: the author's permanent account id.
    :returns: the decoded message.
    """
    body: dict[str, Any] = {
        "operation": operation,
        "collection": collection,
        "rkey": rkey,
        "cid": "bafy1",
    }
    if record is not None:
        body["record"] = record
    return {"did": did, "time_us": 1, "kind": "commit", "commit": body}


GROUP_URI = f"at://{AUTHOR_DID}/{GROUP_NSID}/g1"


def group_record(**overrides: Any) -> dict[str, Any]:
    """
    Build a valid group record's JSON, with fields replaced by overrides.

    :param overrides: field values to replace, by camelCase name.
    :returns: the record.
    """
    record: dict[str, Any] = {
        "$type": GROUP_NSID,
        "name": "Taco Lovers",
        "description": "Tacos, weekly.",
        "createdAt": "2026-11-11T00:00:00Z",
    }
    record.update(overrides)
    return record


def group_link(owner_did: str = AUTHOR_DID) -> dict[str, str]:
    """
    An event's group field pointing at a group record.

    :param owner_did: the account that owns the group record.
    :returns: the strongRef's JSON.
    """
    return {"uri": f"at://{owner_did}/{GROUP_NSID}/g1", "cid": "bafygroup"}


def listener_record(
    subject: str = EVENT_URI, hashtag: str = "#TacoNight"
) -> dict[str, Any]:
    """
    Build a listener record's JSON.

    :param subject: the AT URI of the event to attach posts to.
    :param hashtag: the hashtag to listen for.
    :returns: the record.
    """
    return {
        "$type": LISTENER_NSID,
        "subject": subject,
        "hashtag": hashtag,
        "createdAt": "2026-11-11T00:00:00Z",
    }


@pytest.fixture
def store() -> FakeStore:
    """
    A fresh fake event index.

    :returns: the store.
    """
    return FakeStore()


@pytest.fixture
def notifier(store: FakeStore) -> FakeNotifier:
    """
    A fake notifier that records what it was asked to publish.

    :param store: the test's fake store.
    :returns: the notifier.
    """
    return FakeNotifier(store)


@pytest.fixture
def processor(store: FakeStore, notifier: FakeNotifier) -> CommitProcessor:
    """
    A processor wired to the fakes, with a fixed clock.

    :param store: the test's fake store.
    :param notifier: the test's fake notifier.
    :returns: the processor.
    """
    return CommitProcessor(store, notifier, clock=lambda: FIXED_NOW)


# ---- events ---------------------------------------------------------------


async def test_create_event_indexes_it(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await processor.handle(commit(EVENT_NSID, "create", "ev1", event_record()))
    event = store.get_event(EVENT_URI)
    assert event is not None
    assert event.author_did == AUTHOR_DID
    assert event.source == "atproto"
    assert event.cid == "bafy1"
    assert event.record.name == "Taco Night"
    assert event.indexed_at == FIXED_NOW and event.updated_at == FIXED_NOW
    assert store.propagation_metrics == {
        (EVENT_URI, "bafy1"): (TWELVE_HOURS_MS, FIXED_NOW)
    }


async def test_propagation_never_negative_when_publisher_clock_is_ahead(
    processor: CommitProcessor, store: FakeStore
) -> None:
    from_the_future = event_record(createdAt="2026-11-11T13:00:00Z")
    await processor.handle(
        commit(EVENT_NSID, "create", "ev1", from_the_future)
    )
    assert store.propagation_metrics[(EVENT_URI, "bafy1")] == (0, FIXED_NOW)


def test_propagation_milliseconds() -> None:
    created_at = utc_datetime(2026, 11, 11, 11)
    assert propagation_milliseconds(created_at, FIXED_NOW) == 3_600_000
    assert propagation_milliseconds(FIXED_NOW, FIXED_NOW) == 0
    assert propagation_milliseconds(FIXED_NOW, created_at) == 0


async def test_non_commit_messages_ignored(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await processor.handle(
        {"did": AUTHOR_DID, "time_us": 1, "kind": "identity", "identity": {}}
    )
    await processor.handle(
        {"did": AUTHOR_DID, "kind": "commit"}
    )  # malformed: no commit body
    assert store.events == {}


async def test_unknown_record_types_are_ignored(
    processor: CommitProcessor, store: FakeStore, notifier: FakeNotifier
) -> None:
    await processor.handle(
        commit("app.bsky.feed.like", "create", "like1", {"subject": "x"})
    )
    assert store.events == {} and store.listeners == {}
    assert notifier.published == []


def test_every_record_type_has_a_handler(processor: CommitProcessor) -> None:
    assert set(processor.handlers) == {
        EVENT_NSID,
        GROUP_NSID,
        LISTENER_NSID,
        SUBSCRIPTION_NSID,
        POST_NSID,
    }


async def test_unknown_operation_is_ignored(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await processor.handle(
        commit(EVENT_NSID, "frobnicate", "ev1", event_record())
    )
    assert store.events == {}


async def test_invalid_event_skipped(
    processor: CommitProcessor, store: FakeStore
) -> None:
    invalid_record = event_record(
        endsAt="2026-11-12T10:00:00Z"
    )  # ends before start
    await processor.handle(commit(EVENT_NSID, "create", "ev1", invalid_record))
    await processor.handle(commit(EVENT_NSID, "create", "ev2", {"name": ""}))
    wrong_type = event_record(**{"$type": "app.example.notAnEvent"})
    await processor.handle(commit(EVENT_NSID, "create", "ev3", wrong_type))
    assert store.events == {}
    assert store.propagation_metrics == {}


async def test_nameless_location_and_group_reference_are_indexed(
    processor: CommitProcessor, store: FakeStore
) -> None:
    group = {
        "uri": f"at://{AUTHOR_DID}/app.communitymap.group/g1",
        "cid": "bafygroup",
    }
    record = event_record(
        location={"lat": "32.88", "lng": "-117.24"}, group=group
    )
    await processor.handle(commit(EVENT_NSID, "create", "ev1", record))
    event = store.get_event(EVENT_URI)
    assert event is not None
    assert event.record.location.name is None
    assert event.record.group == StrongRef.model_validate(group)


async def test_update_preserves_indexed_at_and_notifies_diff(
    store: FakeStore, notifier: FakeNotifier
) -> None:
    times = iter([FIXED_NOW, utc_datetime(2026, 11, 11, 13)])
    processor = CommitProcessor(store, notifier, clock=lambda: next(times))
    await processor.handle(commit(EVENT_NSID, "create", "ev1", event_record()))
    moved = event_record(
        location={"name": "Sun God Lawn", "lat": "32.8785", "lng": "-117.2394"}
    )
    await processor.handle(commit(EVENT_NSID, "update", "ev1", moved))
    event = store.get_event(EVENT_URI)
    assert event is not None
    assert event.indexed_at == FIXED_NOW
    assert event.updated_at == utc_datetime(2026, 11, 11, 13)
    assert len(store.propagation_metrics) == 1  # only the first version
    assert notifier.published == [
        (EVENT_URI, "updated", "Location changed: Price Center → Sun God Lawn")
    ]


async def test_unchanged_update_does_not_notify(
    processor: CommitProcessor, notifier: FakeNotifier
) -> None:
    await processor.handle(commit(EVENT_NSID, "create", "ev1", event_record()))
    await processor.handle(commit(EVENT_NSID, "update", "ev1", event_record()))
    assert notifier.published == []


async def test_delete_publishes_before_deleting(
    processor: CommitProcessor, store: FakeStore, notifier: FakeNotifier
) -> None:
    await processor.handle(commit(EVENT_NSID, "create", "ev1", event_record()))
    await processor.handle(commit(EVENT_NSID, "delete", "ev1"))
    assert store.get_event(EVENT_URI) is None
    assert notifier.published == [
        (EVENT_URI, "deleted", "Taco Night was cancelled")
    ]
    assert notifier.event_present == [True]


async def test_delete_unknown_event_is_noop(
    processor: CommitProcessor, notifier: FakeNotifier
) -> None:
    await processor.handle(commit(EVENT_NSID, "delete", "nope"))
    assert notifier.published == []


async def test_handle_resolved_on_create_and_reused(
    store: FakeStore, notifier: FakeNotifier
) -> None:
    resolver = FakeResolver({AUTHOR_DID: "alice.test"})
    processor = CommitProcessor(
        store, notifier, handle_resolver=resolver, clock=lambda: FIXED_NOW
    )
    await processor.handle(commit(EVENT_NSID, "create", "ev1", event_record()))
    await processor.handle(
        commit(EVENT_NSID, "update", "ev1", event_record(name="Taco Fest"))
    )
    event = store.get_event(EVENT_URI)
    assert event is not None and event.author_handle == "alice.test"
    assert resolver.calls == [AUTHOR_DID]


# ---- diff -----------------------------------------------------------------


def test_diff_events_reports_each_change() -> None:
    old_record = EventRecord.model_validate(event_record())
    new_record = EventRecord.model_validate(
        event_record(
            name="Taco Fest",
            description="Free tacos and salsa",
            startsAt="2026-11-12T19:00:00Z",
            endsAt="2026-11-12T21:00:00Z",
            tags=["food", "music"],
            group={
                "uri": f"at://{AUTHOR_DID}/app.communitymap.group/taco-club",
                "cid": "bafy-group",
            },
        )
    )
    diffs = diff_events(old_record, new_record)
    assert diffs[0] == "Name changed: Taco Night → Taco Fest"
    assert diffs[1].startswith("Time changed: ")
    assert "→" in diffs[1]
    assert "Description updated" in diffs
    assert "Tags changed: food → food, music" in diffs
    assert "Group changed: none → taco-club" in diffs  # its record key


def test_diff_events_location_details() -> None:
    old_record = EventRecord.model_validate(event_record())
    new_record = EventRecord.model_validate(
        event_record(
            location={"name": "Price Center", "lat": "32.9", "lng": "-117.2"}
        )
    )
    assert diff_events(old_record, new_record) == ["Location details updated"]
    assert diff_events(old_record, old_record) == []


# ---- groups ---------------------------------------------------------------


async def test_create_group_indexes_it_with_its_creators_handle(
    store: FakeStore, notifier: FakeNotifier
) -> None:
    resolver = FakeResolver({AUTHOR_DID: "alice.test"})
    processor = CommitProcessor(
        store, notifier, handle_resolver=resolver, clock=lambda: FIXED_NOW
    )
    await processor.handle(commit(GROUP_NSID, "create", "g1", group_record()))
    group = store.get_group(GROUP_URI)
    assert group is not None
    assert group.record.name == "Taco Lovers"
    assert group.author_did == AUTHOR_DID
    assert group.author_handle == "alice.test"
    assert group.indexed_at == FIXED_NOW


async def test_update_group_keeps_its_first_indexed_time_and_handle(
    store: FakeStore, notifier: FakeNotifier
) -> None:
    times = iter([FIXED_NOW, utc_datetime(2026, 11, 11, 13)])
    resolver = FakeResolver({AUTHOR_DID: "alice.test"})
    processor = CommitProcessor(
        store, notifier, handle_resolver=resolver, clock=lambda: next(times)
    )
    await processor.handle(commit(GROUP_NSID, "create", "g1", group_record()))
    renamed = group_record(name="Taco Fans")
    await processor.handle(commit(GROUP_NSID, "update", "g1", renamed))
    group = store.get_group(GROUP_URI)
    assert group is not None
    assert group.record.name == "Taco Fans"
    assert group.indexed_at == FIXED_NOW
    assert group.updated_at == utc_datetime(2026, 11, 11, 13)
    assert resolver.calls == [AUTHOR_DID]  # the stored handle is reused


async def test_delete_group_removes_it(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await processor.handle(commit(GROUP_NSID, "create", "g1", group_record()))
    await processor.handle(commit(GROUP_NSID, "delete", "g1"))
    assert store.groups == {}


async def test_invalid_group_is_skipped(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await processor.handle(
        commit(GROUP_NSID, "create", "g1", group_record(name="   "))
    )
    await processor.handle(commit(GROUP_NSID, "create", "g2", {}))
    assert store.groups == {}


async def test_an_event_keeps_a_group_its_author_owns(
    processor: CommitProcessor, store: FakeStore
) -> None:
    record = event_record(group=group_link(AUTHOR_DID))
    await processor.handle(commit(EVENT_NSID, "create", "ev1", record))
    event = store.get_event(EVENT_URI)
    assert event is not None and event.record.group is not None
    assert event.record.group.uri == group_link()["uri"]


async def test_an_event_cannot_join_someone_elses_group(
    processor: CommitProcessor, store: FakeStore
) -> None:
    record = event_record(group=group_link(OTHER))
    await processor.handle(commit(EVENT_NSID, "create", "ev1", record))
    event = store.get_event(EVENT_URI)
    assert event is not None  # still indexed, just without the group
    assert event.record.group is None


async def test_an_event_group_must_point_at_a_group_record(
    processor: CommitProcessor, store: FakeStore
) -> None:
    not_a_group = {"uri": EVENT_URI, "cid": "bafygroup"}
    record = event_record(group=not_a_group)
    await processor.handle(commit(EVENT_NSID, "create", "ev1", record))
    event = store.get_event(EVENT_URI)
    assert event is not None and event.record.group is None


# ---- listeners ------------------------------------------------------------


async def test_listener_upserted_for_own_event(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await processor.handle(
        commit(LISTENER_NSID, "create", "l1", listener_record())
    )
    (listener,) = store.listeners.values()
    assert listener.uri == f"at://{AUTHOR_DID}/{LISTENER_NSID}/l1"
    assert listener.record.hashtag == "taconight"
    assert listener.author_did == AUTHOR_DID


async def test_listener_for_someone_elses_event_rejected(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await processor.handle(
        commit(LISTENER_NSID, "create", "l1", listener_record(), did=OTHER)
    )
    other_collection = f"at://{AUTHOR_DID}/app.bsky.feed.post/x"
    await processor.handle(
        commit(
            LISTENER_NSID, "create", "l2", listener_record(other_collection)
        )
    )
    await processor.handle(
        commit(LISTENER_NSID, "create", "l3", {"subject": EVENT_URI})
    )
    assert store.listeners == {}


async def test_listener_with_hashtag_over_the_byte_limit_rejected(
    processor: CommitProcessor, store: FakeStore
) -> None:
    # 33 "é": 33 characters, 66 UTF-8 bytes. The lexicon's maxLength (64)
    # counts bytes, so this record breaks the schema even though it is short.
    over_limit_hashtag = "é" * 33
    await processor.handle(
        commit(
            LISTENER_NSID,
            "create",
            "l1",
            listener_record(hashtag=over_limit_hashtag),
        )
    )
    assert store.listeners == {}


async def test_listener_delete_and_change_callback(
    store: FakeStore, notifier: FakeNotifier
) -> None:
    seen: list[list[str]] = []
    processor = CommitProcessor(
        store,
        notifier,
        on_listeners_changed=seen.append,
        clock=lambda: FIXED_NOW,
    )
    await processor.handle(
        commit(LISTENER_NSID, "create", "l1", listener_record())
    )
    await processor.handle(
        commit(LISTENER_NSID, "create", "l2", listener_record(hashtag="tacos"))
    )
    await processor.handle(commit(LISTENER_NSID, "delete", "l1"))
    await processor.handle(commit(LISTENER_NSID, "delete", "l2"))
    assert store.listeners == {}
    assert seen == [[AUTHOR_DID], []]  # only fired when the DID set changed


# ---- posts ----------------------------------------------------------------


def post(
    text: str, facets: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    """
    Build a Bluesky post record.

    :param text: the post's text.
    :param facets: its facets (link, mention and tag markers), if any.
    :returns: the record.
    """
    record: dict[str, Any] = {
        "$type": POST_NSID,
        "text": text,
        "createdAt": "2026-11-11T12:00:00Z",
    }
    if facets is not None:
        record["facets"] = facets
    return record


async def _with_listener(processor: CommitProcessor) -> None:
    """
    Create the test event and a listener for #TacoNight on it.

    :param processor: the processor to feed the two commits to.
    """
    await processor.handle(commit(EVENT_NSID, "create", "ev1", event_record()))
    await processor.handle(
        commit(LISTENER_NSID, "create", "l1", listener_record())
    )


async def test_post_with_hashtag_becomes_announcement(
    processor: CommitProcessor, store: FakeStore, notifier: FakeNotifier
) -> None:
    await _with_listener(processor)
    text = "Moved inside due to rain! #tacoNIGHT"
    await processor.handle(commit(POST_NSID, "create", "p1", post(text)))
    (update,) = store.list_updates(EVENT_URI)
    assert update.text == text
    assert update.source_uri == f"at://{AUTHOR_DID}/{POST_NSID}/p1"
    assert update.created_at == FIXED_NOW
    assert notifier.published == [(EVENT_URI, "announcement", text)]


async def test_post_hashtag_from_facet(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await _with_listener(processor)
    facet = {
        "features": [
            {"$type": "app.bsky.richtext.facet#tag", "tag": "TacoNight"}
        ]
    }
    await processor.handle(
        commit(POST_NSID, "create", "p1", post("see you there", [facet]))
    )
    assert len(store.list_updates(EVENT_URI)) == 1


async def test_post_partial_or_missing_tag_ignored(
    processor: CommitProcessor, store: FakeStore, notifier: FakeNotifier
) -> None:
    await _with_listener(processor)
    await processor.handle(
        commit(POST_NSID, "create", "p1", post("#TacoNightOut is fun"))
    )
    await processor.handle(
        commit(POST_NSID, "create", "p2", post("taconight without hash"))
    )
    await processor.handle(
        commit(POST_NSID, "create", "p3", post("#taconight"), did=OTHER)
    )
    await processor.handle(commit(POST_NSID, "delete", "p1"))
    assert store.updates == []
    assert [
        published
        for published in notifier.published
        if published[1] == "announcement"
    ] == []


TAG_FACET_FOR_TACO_NIGHT = {
    "features": [{"$type": "app.bsky.richtext.facet#tag", "tag": "TacoNight"}]
}


def tagged_post_with_any_text(text: Any) -> dict[str, Any]:
    """
    Build a post tagged #TacoNight by a facet, whatever its text is.

    :param text: the post's "text" value (any JSON value, even a bad one).
    :returns: the record.
    """
    return {
        "$type": POST_NSID,
        "text": text,
        "facets": [TAG_FACET_FOR_TACO_NIGHT],
        "createdAt": "2026-11-11T12:00:00Z",
    }


@pytest.mark.parametrize(
    "unusable_text",
    [
        42,
        None,
        ["#TacoNight"],
        {"text": "#TacoNight"},
        "x" * (MAX_POST_TEXT_BYTES + 1),
        "é" * (MAX_POST_TEXT_BYTES // 2 + 1),  # few characters, many bytes
    ],
)
async def test_post_with_unusable_text_is_ignored_not_raised(
    processor: CommitProcessor,
    store: FakeStore,
    notifier: FakeNotifier,
    unusable_text: Any,
) -> None:
    # Regression: {"text": 42} with a matching tag facet used to reach
    # EventUpdate(text=42) and raise, making Jetstream reconnect.
    await _with_listener(processor)
    record = tagged_post_with_any_text(unusable_text)
    await processor.handle(commit(POST_NSID, "create", "p1", record))
    assert store.updates == []
    assert [
        published
        for published in notifier.published
        if published[1] == "announcement"
    ] == []


async def test_post_without_text_field_is_ignored(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await _with_listener(processor)
    record = tagged_post_with_any_text("unused")
    del record["text"]
    await processor.handle(commit(POST_NSID, "create", "p1", record))
    assert store.updates == []


@pytest.mark.parametrize("usable_text", ["", "é" * (MAX_POST_TEXT_BYTES // 2)])
async def test_post_text_up_to_the_byte_limit_is_announced(
    processor: CommitProcessor, store: FakeStore, usable_text: str
) -> None:
    await _with_listener(processor)
    record = tagged_post_with_any_text(usable_text)
    await processor.handle(commit(POST_NSID, "create", "p1", record))
    (update,) = store.list_updates(EVENT_URI)
    assert update.text == usable_text


async def test_post_edits_are_not_announced(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await _with_listener(processor)
    await processor.handle(
        commit(POST_NSID, "update", "p1", post("Now #TacoNight"))
    )
    assert store.updates == []


def test_extract_hashtags() -> None:
    record = post("Hi #One, #two! mid#no #thr-ee.")
    assert extract_hashtags(record) == {"one", "two", "thr-ee"}


# ---- subscriptions ----------------------------------------------------------

SUBSCRIBER_DID = "did:plc:student"


def subscription_record(subject_uri: str = EVENT_URI) -> dict[str, Any]:
    """
    Build a subscription record's JSON, as the frontend saves it.

    :param subject_uri: the AT URI of the followed event.
    :returns: the record.
    """
    return {
        "$type": SUBSCRIPTION_NSID,
        "subject": {"uri": subject_uri, "cid": "bafy-event"},
        "createdAt": "2026-11-11T00:00:00Z",
    }


def subscription_uri(record_key: str) -> str:
    """
    The AT URI of one of the student's subscription records.

    :param record_key: the record's key.
    :returns: at://<student DID>/app.communitymap.subscription/<key>.
    """
    return f"at://{SUBSCRIBER_DID}/{SUBSCRIPTION_NSID}/{record_key}"


async def test_subscription_record_subscribes_its_author(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await processor.handle(
        commit(
            SUBSCRIPTION_NSID,
            "create",
            "s1",
            subscription_record(),
            did=SUBSCRIBER_DID,
        )
    )
    assert store.subscribers_of(EVENT_URI) == [SUBSCRIBER_DID]
    assert store.subscriptions == {
        subscription_uri("s1"): (SUBSCRIBER_DID, EVENT_URI)
    }


async def test_deleting_the_record_unsubscribes(
    processor: CommitProcessor, store: FakeStore
) -> None:
    for record_key in ("s1", "s2"):  # e.g. one per device
        await processor.handle(
            commit(
                SUBSCRIPTION_NSID,
                "create",
                record_key,
                subscription_record(),
                did=SUBSCRIBER_DID,
            )
        )
    await processor.handle(
        commit(SUBSCRIPTION_NSID, "delete", "s1", did=SUBSCRIBER_DID)
    )
    assert store.subscribers_of(EVENT_URI) == [SUBSCRIBER_DID]
    await processor.handle(
        commit(SUBSCRIPTION_NSID, "delete", "s2", did=SUBSCRIBER_DID)
    )
    assert store.subscribers_of(EVENT_URI) == []


@pytest.mark.parametrize(
    "invalid_record",
    [
        {},
        {**subscription_record(), "$type": "app.example.other"},
        subscription_record(f"at://{AUTHOR_DID}/{LISTENER_NSID}/l1"),
        {**subscription_record(), "subject": {"uri": EVENT_URI}},
        {**subscription_record(), "createdAt": "yesterday"},
    ],
)
async def test_invalid_subscription_records_are_ignored(
    processor: CommitProcessor, store: FakeStore, invalid_record
) -> None:
    await processor.handle(
        commit(
            SUBSCRIPTION_NSID,
            "create",
            "s1",
            invalid_record,
            did=SUBSCRIBER_DID,
        )
    )
    assert store.subscriptions == {}


async def test_an_edit_that_breaks_the_record_ends_the_subscription(
    processor: CommitProcessor, store: FakeStore
) -> None:
    await processor.handle(
        commit(
            SUBSCRIPTION_NSID,
            "create",
            "s1",
            subscription_record(),
            did=SUBSCRIBER_DID,
        )
    )
    await processor.handle(
        commit(SUBSCRIPTION_NSID, "update", "s1", {}, did=SUBSCRIBER_DID)
    )
    assert store.subscriptions == {}


async def test_subscribers_are_notified_by_did_when_the_event_changes(
    store: FakeStore,
) -> None:
    notified: list[tuple[str, str]] = []

    class RecordingNotifier(FakeNotifier):
        """
        Records which DIDs each publish would reach.
        """

        async def publish(self, event_uri, kind, message):
            """
            Note every subscriber of the event.

            :param event_uri: the event's id (its AT URI).
            :param kind: what happened.
            :param message: the readable text.
            :returns: how many subscribers were notified.
            """
            subscribers = store.subscribers_of(event_uri)
            notified.extend(
                (subscriber, message) for subscriber in subscribers
            )
            return len(subscribers)

    processor = CommitProcessor(store, RecordingNotifier(store))
    await processor.handle(commit(EVENT_NSID, "create", "ev1", event_record()))
    await processor.handle(
        commit(
            SUBSCRIPTION_NSID,
            "create",
            "s1",
            subscription_record(),
            did=SUBSCRIBER_DID,
        )
    )
    moved = event_record(
        location={"name": "Sun God Lawn", "lat": "32.8785", "lng": "-117.2394"}
    )
    await processor.handle(commit(EVENT_NSID, "update", "ev1", moved))
    assert notified == [
        (SUBSCRIBER_DID, "Location changed: Price Center → Sun God Lawn")
    ]
