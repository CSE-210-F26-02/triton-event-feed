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
"""

from __future__ import annotations

import inspect
import logging
from abc import abstractmethod
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any, Protocol

from pydantic import ValidationError

from ingest.commit import Commit, parse_commit
from ingest.hashtags import extract_hashtags
from ingest.indexing import index_event
from lexicon.event import InvalidEventRecord, parse_event
from lexicon.subscription import validate_subscription
from models import (
    EVENT_NSID,
    LISTENER_NSID,
    POST_NSID,
    SUBSCRIPTION_NSID,
    EventUpdate,
    IndexedEvent,
    Listener,
    ListenerRecord,
)
from notify.base import Notifier
from store.base import EventStore
from utils.clock import utcnow

logger = logging.getLogger(__name__)

_MAX_LOGGED_ERRORS = 3

ListenersChanged = Callable[[list[str]], None | Awaitable[None]]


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

    Handles four record types: events, listeners (a host's "show my posts
    with this hashtag on my event"), subscriptions (a user's "notify me about
    this event") and Bluesky posts from hosts with a listener. Every other
    record type is ignored.
    """

    def __init__(
        self,
        store: EventStore,
        notifier: Notifier,
        handle_resolver: HandleLookup | None = None,
        on_listeners_changed: ListenersChanged | None = None,
        clock: Callable[[], datetime] = utcnow,
    ) -> None:
        """
        Create a processor.

        :param store: the event store.
        :param notifier: tells subscribers about changes.
        :param handle_resolver: looks up each author's username (handle)
            from their account id (DID), or None to skip.
        :param on_listeners_changed: called with the account ids of every
            host that now has a listener, whenever that list changes.
        :param clock: returns the current time (injected for tests).
        """
        self.store = store
        self.notifier = notifier
        self.handle_resolver = handle_resolver
        self.on_listeners_changed = on_listeners_changed
        self.clock = clock

    async def handle(self, message: dict[str, Any]) -> None:
        """
        Apply one Jetstream message; unusable messages are ignored.

        :param message: one decoded Jetstream message (untrusted JSON).
        """
        commit = parse_commit(message)
        if commit is None:
            return
        if commit.collection == EVENT_NSID:
            await self._handle_event_commit(commit)
        elif commit.collection == LISTENER_NSID:
            await self._handle_listener_commit(commit)
        elif commit.collection == SUBSCRIPTION_NSID:
            self._handle_subscription_commit(commit)
        elif commit.collection == POST_NSID and commit.operation == "create":
            await self._handle_post_commit(commit)

    # events

    async def _handle_event_commit(self, commit: Commit) -> None:
        """
        Add, update or delete one event in the index.

        :param commit: a change to an app.communitymap.event record.
        """
        if commit.operation == "delete":
            await self._delete_event(commit.uri)
            return
        try:
            record = parse_event(commit.record or {})
        except InvalidEventRecord as error:
            logger.info(
                "skipping invalid event %s: %s",
                commit.uri,
                error.problems[:_MAX_LOGGED_ERRORS],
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
            record=record,
            indexed_at=now,
            updated_at=now,
        )
        await index_event(self.store, self.notifier, event, existing)

    async def _delete_event(self, uri: str) -> None:
        """
        Tell subscribers an event was cancelled, then delete it.

        :param uri: the AT URI of the deleted event record.
        """
        existing = self.store.get_event(uri)
        if existing is None:
            return
        # Publish first: the notifier looks up subscribers of this event.
        await self.notifier.publish(
            uri, "deleted", f"{existing.record.name} was cancelled"
        )
        self.store.delete_event(uri)

    async def _author_handle(
        self, did: str, existing: IndexedEvent | None
    ) -> str | None:
        """
        Return the author's username, reusing the stored one if known.

        :param did: the author's permanent account id.
        :param existing: the stored version of the event, or None.
        :returns: the handle, or None when it cannot be looked up.
        """
        if existing is not None and existing.author_handle:
            return existing.author_handle
        if self.handle_resolver is None:
            return None
        return await self.handle_resolver.resolve(did)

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
        if commit.operation == "delete":
            self.store.delete_listener(commit.uri)
        else:
            listener = self._parse_listener(commit)
            if listener is None:
                return
            self.store.upsert_listener(listener)
        after = self.store.listener_dids()
        if after != before and self.on_listeners_changed is not None:
            callback_result = self.on_listeners_changed(after)
            if inspect.isawaitable(callback_result):
                await callback_result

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
            record = ListenerRecord.model_validate(commit.record or {})
        except ValidationError as error:
            logger.info(
                "skipping invalid listener %s: %s",
                commit.uri,
                error.errors()[:_MAX_LOGGED_ERRORS],
            )
            return None
        owned_prefix = f"at://{commit.did}/{EVENT_NSID}/"
        if not record.subject.startswith(owned_prefix):
            logger.info(
                "rejecting listener %s: subject %s not owned by author",
                commit.uri,
                record.subject,
            )
            return None
        return Listener(uri=commit.uri, author_did=commit.did, record=record)

    # subscriptions

    def _handle_subscription_commit(self, commit: Commit) -> None:
        """
        Store or forget a subscription record, keyed by its author's DID.

        The record's author (commit.did) is the subscriber: only they can
        write to their own account, so nobody can subscribe someone else.
        A record that fails validation is forgotten, so an edit that breaks
        a subscription also ends it.

        :param commit: a change to an app.communitymap.subscription record.
        """
        if commit.operation == "delete":
            self.store.delete_subscription(commit.uri)
            return
        problems = validate_subscription(commit.record)
        if problems:
            logger.info(
                "skipping invalid subscription %s: %s",
                commit.uri,
                problems[:_MAX_LOGGED_ERRORS],
            )
            self.store.delete_subscription(commit.uri)
            return
        event_uri = (commit.record or {})["subject"]["uri"]
        self.store.save_subscription(commit.uri, commit.did, event_uri)

    # posts

    async def _handle_post_commit(self, commit: Commit) -> None:
        """
        Attach a host's hashtagged Bluesky post to their events.

        The post becomes an announcement on every event that has a listener
        for one of the post's hashtags.

        :param commit: the creation of an app.bsky.feed.post record.
        """
        listeners = self.store.listeners_for_did(commit.did)
        if not listeners or commit.record is None:
            return
        tags = extract_hashtags(commit.record)
        subjects = {
            listener.record.subject
            for listener in listeners
            if listener.record.hashtag in tags
        }
        text = commit.record.get("text") or ""
        for subject in sorted(subjects):
            update = EventUpdate(
                event_uri=subject,
                text=text,
                source_uri=commit.uri,
                created_at=self.clock(),
            )
            self.store.add_update(update)
            await self.notifier.publish(subject, "announcement", text)
