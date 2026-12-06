"""
Turns live changes from the AT Protocol network into event-index updates.

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): every user keeps
their own data, as JSON "records", in their own account (a "repository").
Each time someone creates, edits or deletes a record, the network announces
that change, called a "commit". Our Jetstream client (ingest/jetstream.py)
receives those commits and hands each one to the CommitProcessor here, which
decides what it means for Triton Event Feed:

  * an event record (app.communitymap.event): add, update or remove the
    event in our searchable index and tell its subscribers what changed;
  * a group record (app.communitymap.group): add, update or remove a named
    collection of events, such as a campus club; an event may only join a
    group its own author created;
  * a listener record (app.communitymap.listener): remember that a host wants
    their Bluesky posts with a hashtag shown on their event;
  * a subscription record (app.communitymap.subscription): remember that the
    account that saved it (its DID) wants notifications about an event;
  * a Bluesky post (app.bsky.feed.post) from such a host: attach it to the
    event as an announcement.

Network-free: everything external (store, notifier, handle lookup, clock) is
injected, so tests can drive it with plain dictionaries. The pieces it builds
on live in their own modules: ingest/commit.py (parsing a commit),
ingest/indexing.py (saving an event and announcing its changes) and
ingest/hashtags.py (reading a post's hashtags).

Each newly indexed event also leaves a propagation sample (createdAt to
indexing time) in the store: the propagation-time metric of PRD 3.1.2.
"""

from __future__ import annotations

import logging
from abc import abstractmethod
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any, Protocol

from atproto_ids import (
    EVENT_NSID,
    GROUP_NSID,
    LISTENER_NSID,
    POST_NSID,
    SUBSCRIPTION_NSID,
    is_own_group,
    parse_at_uri,
)
from ingest.commit import Commit, CommitOperation, parse_commit
from ingest.hashtags import extract_hashtags
from ingest.indexing import cancel_event, index_event
from lexicon import (
    InvalidRecord,
    parse_event,
    parse_group,
    parse_listener,
    parse_subscription,
)
from lexicon.common import utf8_length
from models import (
    EventRecord,
    EventUpdate,
    IndexedEvent,
    IndexedGroup,
    Listener,
    NotificationKind,
)
from notify.base import Notifier
from store.base import EventStore
from utils.clock import Clock, utcnow

logger = logging.getLogger(__name__)

_MAX_LOGGED_ERRORS = 3
MILLISECONDS_PER_SECOND = 1000
# Longest post text we attach, in UTF-8 bytes: the maxLength of "text" in
# Bluesky's app.bsky.feed.post lexicon. Longer text is not a valid post.
MAX_POST_TEXT_BYTES = 3000
POST_TEXT_FIELD = "text"
ANNOUNCEMENT_KIND: NotificationKind = "announcement"

# Called with the DIDs of every host with a listener, whenever they change.
type ListenersChanged = Callable[[list[str]], None]
# Applies one commit to one record type (see CommitProcessor.handlers).
type CommitHandler = Callable[[Commit], Awaitable[None]]


def propagation_milliseconds(
    created_at: datetime, indexed_at: datetime
) -> int:
    """
    Time an event took from its creation to our index, in milliseconds.

    :param created_at: the record's createdAt, as written by the host's app.
    :param indexed_at: when we indexed it.
    :returns: the whole milliseconds between the two, or 0 when createdAt is
        later than indexed_at (the publisher's clock is ahead of ours).
    """
    elapsed_seconds = (indexed_at - created_at).total_seconds()
    return max(int(elapsed_seconds * MILLISECONDS_PER_SECOND), 0)


class HandleLookup(Protocol):
    """
    Anything that can turn an account id (DID) into a username (handle).

    A DID such as "did:plc:ab12cd" is an account's permanent id; a handle such
    as "tritonfood.bsky.social" is the readable name we show next to an event.
    """

    @abstractmethod
    async def resolve(self, did: str) -> str | None:
        """
        Look up the current username of one account.

        :param did: the account's permanent id, e.g. "did:plc:ab12cd".
        :returns: the handle, e.g. "tritonfood.bsky.social", or None if it
            cannot be found.
        """
        pass


class CommitProcessor:
    """
    Applies record changes from the network to our event index.

    Handles five record types: events, groups (named collections of
    events), listeners (a host's "show my posts with this hashtag on my
    event"), subscriptions (a user's "notify me about this event") and
    Bluesky posts from hosts with a listener. Every other record type is
    ignored.

    Each record type has one handler method, found by its NSID in
    self.handlers; supporting a new record type means writing its handler
    and adding one entry to _build_handlers.
    """

    def __init__(
        self,
        store: EventStore,
        notifier: Notifier,
        handle_resolver: HandleLookup | None = None,
        on_listeners_changed: ListenersChanged | None = None,
        clock: Clock = utcnow,
    ) -> None:
        """
        Create a processor.

        :param store: the event store.
        :param notifier: tells subscribers about changes.
        :param handle_resolver: looks up each author's username (handle)
            from their account id (DID), or None to skip.
        :param on_listeners_changed: called (synchronously) with the account
            ids of every host that now has a listener, whenever that list
            changes.
        :param clock: returns the current time (injected for tests).
        """
        self.store = store
        self.notifier = notifier
        self.handle_resolver = handle_resolver
        self.on_listeners_changed = on_listeners_changed
        self.clock = clock
        self.handlers = self._build_handlers()

    def _build_handlers(self) -> dict[str, CommitHandler]:
        """
        Map each record type we understand to the method that applies it.

        :returns: the handler of each record type, by its NSID.
        """
        return {
            EVENT_NSID: self._handle_event_commit,
            GROUP_NSID: self._handle_group_commit,
            LISTENER_NSID: self._handle_listener_commit,
            SUBSCRIPTION_NSID: self._handle_subscription_commit,
            POST_NSID: self._handle_post_commit,
        }

    async def handle(self, message: dict[str, Any]) -> None:
        """
        Apply one Jetstream message; unusable messages are ignored.

        :param message: one decoded Jetstream message (untrusted JSON).
        """
        commit = parse_commit(message)
        if commit is None:
            return
        handler = self.handlers.get(commit.collection)
        if handler is not None:
            await handler(commit)

    # events

    async def _handle_event_commit(self, commit: Commit) -> None:
        """
        Add, update or delete one event in the index.

        :param commit: a change to an app.communitymap.event record.
        """
        if commit.operation == CommitOperation.DELETE:
            await cancel_event(self.store, self.notifier, commit.uri)
            return
        try:
            record = parse_event(commit.record or {})
        except InvalidRecord as error:
            logger.info(
                f"skipping invalid event {commit.uri}: "
                f"{error.problems[:_MAX_LOGGED_ERRORS]}"
            )
            return
        existing = self.store.get_event(commit.uri)
        now = self.clock()
        event = IndexedEvent(
            uri=commit.uri,
            cid=commit.cid,
            author_did=commit.did,
            author_handle=await self._author_handle(commit.did, existing),
            source="atproto",
            record=_without_foreign_group(record, commit),
            indexed_at=now,
            updated_at=now,
        )
        result = await index_event(self.store, self.notifier, event, existing)
        if result == "created":
            self._record_propagation(event)

    def _record_propagation(self, event: IndexedEvent) -> None:
        """
        Save how long a newly indexed event took to reach the index.

        Measured from the record's own createdAt (set by the host's app) to
        the moment we indexed it, so it includes the publisher's clock skew.

        :param event: the event that was just indexed for the first time.
        """
        duration_milliseconds = propagation_milliseconds(
            event.record.created_at, event.indexed_at
        )
        self.store.record_propagation(
            event.uri, event.cid, duration_milliseconds, event.indexed_at
        )
        logger.info(
            f"indexed event {event.uri} after {duration_milliseconds}ms"
        )

    async def _author_handle(
        self, did: str, existing: IndexedEvent | IndexedGroup | None
    ) -> str | None:
        """
        Return the author's username, reusing the stored one if known.

        :param did: the author's permanent account id.
        :param existing: the stored version of the event or group, or None.
        :returns: the handle, or None when it cannot be looked up.
        """
        if existing is not None and existing.author_handle:
            return existing.author_handle
        if self.handle_resolver is None:
            return None
        return await self.handle_resolver.resolve(did)

    # groups

    async def _handle_group_commit(self, commit: Commit) -> None:
        """
        Add, update or delete one group record in the index.

        Deleting a group leaves its events in place: they keep pointing at
        it and are shown under the group's record key from then on.

        :param commit: a change to an app.communitymap.group record.
        """
        if commit.operation == CommitOperation.DELETE:
            self.store.delete_group(commit.uri)
            return
        try:
            record = parse_group(commit.record or {})
        except InvalidRecord as error:
            logger.info(
                f"skipping invalid group {commit.uri}: "
                f"{error.problems[:_MAX_LOGGED_ERRORS]}"
            )
            return
        existing = self.store.get_group(commit.uri)
        now = self.clock()
        group = IndexedGroup(
            uri=commit.uri,
            cid=commit.cid,
            author_did=commit.did,
            author_handle=await self._author_handle(commit.did, existing),
            record=record,
            indexed_at=existing.indexed_at if existing is not None else now,
            updated_at=now,
        )
        self.store.upsert_group(group)

    # listeners

    async def _handle_listener_commit(self, commit: Commit) -> None:
        """
        Store or delete a listener record.

        When the set of hosts with a listener changes, on_listeners_changed
        is told, so the Jetstream client can start following the posts of
        exactly those accounts.

        :param commit: a change to an app.communitymap.listener record.
        """
        before = self.store.listener_dids()
        if commit.operation == CommitOperation.DELETE:
            self.store.delete_listener(commit.uri)
        else:
            listener = self._parse_listener(commit)
            if listener is None:
                return
            self.store.upsert_listener(listener)
        after = self.store.listener_dids()
        if after != before and self.on_listeners_changed is not None:
            self.on_listeners_changed(after)

    def _parse_listener(self, commit: Commit) -> Listener | None:
        """
        Validate a listener record; it must point at the author's own event.

        The check compares account ids: the event's AT URI must start with
        at://<the listener author's DID>/app.communitymap.event/, so nobody
        can attach their posts to someone else's event.

        :param commit: a create or update of a listener record.
        :returns: the listener, or None (and a log line) when it is invalid.
        """
        try:
            record = parse_listener(commit.record)
        except InvalidRecord as error:
            logger.info(
                f"skipping invalid listener {commit.uri}: "
                f"{error.problems[:_MAX_LOGGED_ERRORS]}"
            )
            return None
        subject = parse_at_uri(record.subject)
        if (
            subject is None
            or subject.did != commit.did
            or subject.collection != EVENT_NSID
        ):
            logger.info(
                f"rejecting listener {commit.uri}: subject {record.subject} "
                "not owned by author"
            )
            return None
        return Listener(uri=commit.uri, author_did=commit.did, record=record)

    # subscriptions

    async def _handle_subscription_commit(self, commit: Commit) -> None:
        """
        Store or forget a subscription record, keyed by its author's DID.

        The record's author (commit.did) is the subscriber: only they can
        write to their own account, so nobody can subscribe someone else.
        A record that fails validation is forgotten, so an edit that breaks
        a subscription also ends it. Async only to match CommitHandler.

        :param commit: a change to an app.communitymap.subscription record.
        """
        if commit.operation == CommitOperation.DELETE:
            self.store.delete_subscription(commit.uri)
            return
        try:
            record = parse_subscription(commit.record)
        except InvalidRecord as error:
            logger.info(
                f"skipping invalid subscription {commit.uri}: "
                f"{error.problems[:_MAX_LOGGED_ERRORS]}"
            )
            self.store.delete_subscription(commit.uri)
            return
        self.store.save_subscription(
            commit.uri, commit.did, record.subject.uri
        )

    # posts

    async def _handle_post_commit(self, commit: Commit) -> None:
        """
        Attach a host's hashtagged Bluesky post to their events.

        The post becomes an announcement on every event that has a listener
        for one of the post's hashtags. Only new posts count: edits and
        deletes of posts are ignored, as are posts without usable text.

        :param commit: a change to an app.bsky.feed.post record.
        """
        if commit.operation != CommitOperation.CREATE:
            return
        subjects = self._announced_event_uris(commit)
        if not subjects:
            return
        text = _announcement_text(commit)
        if text is None:
            return
        for subject in subjects:
            update = EventUpdate(
                event_uri=subject,
                text=text,
                source_uri=commit.uri,
                created_at=self.clock(),
            )
            self.store.add_update(update)
            await self.notifier.publish(subject, ANNOUNCEMENT_KIND, text)

    def _announced_event_uris(self, commit: Commit) -> list[str]:
        """
        The events a new post announces something on.

        :param commit: the creation of an app.bsky.feed.post record.
        :returns: the AT URIs of every event whose listener's hashtag is in
            the post, sorted; empty when its author has no listener.
        """
        listeners = self.store.listeners_for_did(commit.did)
        if not listeners or commit.record is None:
            return []
        tags = extract_hashtags(commit.record)
        return sorted(
            {
                listener.record.subject
                for listener in listeners
                if listener.record.hashtag in tags
            }
        )


def _without_foreign_group(record: EventRecord, commit: Commit) -> EventRecord:
    """
    Drop an event's group when someone else owns the group record.

    Only a group's creator may add events to it, so the group's AT URI must
    start with at://<the event author's DID>/app.communitymap.group/; the
    same ownership rule as a listener's subject (see _parse_listener).
    The event itself is still indexed, just without a group.

    :param record: the event record, already validated.
    :param commit: the commit it came in (for the author's DID and a log).
    :returns: the record, without its group when the group is not the
        author's own.
    """
    if record.group is None or is_own_group(record.group.uri, commit.did):
        return record
    logger.info(
        f"dropping group {record.group.uri} from event {commit.uri}: "
        "not owned by the event's author"
    )
    return record.model_copy(update={"group": None})


def _announcement_text(commit: Commit) -> str | None:
    """
    The text of a post, if it can be shown as an announcement.

    The post comes from another app and is untrusted: its text must be a
    string of at most MAX_POST_TEXT_BYTES, as Bluesky's post lexicon
    requires. Anything else is logged and the post is ignored, so one bad
    post cannot make processing (and the Jetstream connection) fail.

    :param commit: the creation of an app.bsky.feed.post record.
    :returns: the text ("" is allowed), or None when it is unusable.
    """
    record = commit.record or {}
    text = record.get(POST_TEXT_FIELD)
    if isinstance(text, str) and utf8_length(text) <= MAX_POST_TEXT_BYTES:
        return text
    logger.info(
        f"skipping post {commit.uri}: text must be a string of at most "
        f"{MAX_POST_TEXT_BYTES} bytes"
    )
    return None
