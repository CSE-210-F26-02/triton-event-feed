"""
Storage interface. The SQLite implementation lives in store/sqlite/.

Everything above this layer depends only on these Protocols, so the index can
be swapped (Postgres, in-memory for tests) without touching ingest or API code.

The interface is split by role, so a consumer can ask for only what it uses
(and a test fake only has to implement that):

  * EventIndex: events, their announcements, and tag/group counts.
  * GroupIndex: group records (named collections of events).
  * ListenerIndex: hosts' listener records.
  * SubscriptionIndex: who follows which event.
  * NotificationLog: saved notifications.
  * CursorStore: how far through a live feed we have read.
  * PropagationMetrics: how long events took to reach the index.
  * CampusBuildingDirectory: campus building codes, for place suggestions.

EventStore combines the index's roles (all but CampusBuildingDirectory,
which is reference data, not an index); SqliteStore implements them all, and
main.py hands that one object to every consumer.

SqliteStore is synchronous (sqlite3 behind a lock) and is called from async
handlers, so each query briefly blocks the event loop. That is acceptable for
the single backend instance (docs/projects/triton-event-feed/ADR/
Single-Backend-Instance.md); an async database would change this.
"""

from __future__ import annotations

from abc import abstractmethod
from collections.abc import Sequence
from datetime import datetime
from typing import Literal, Protocol

from models import (
    BoundingBox,
    CampusBuilding,
    Count,
    EventQuery,
    EventUpdate,
    IndexedEvent,
    IndexedGroup,
    Listener,
    Notification,
    Page,
)

type UpsertResult = Literal["created", "updated", "unchanged"]


class InvalidCursorError(ValueError):
    """
    A paging cursor that this store did not make, or made for another sort
    order. The client sent something it should not have; the request is
    refused, the index is fine.

    It subclasses ValueError so callers that catch ValueError keep working.
    """


class EventIndex(Protocol):
    """
    The searchable index of events, with their announcements and counts.
    """

    @abstractmethod
    def upsert_event(self, event: IndexedEvent) -> UpsertResult:
        """
        Insert or replace an event; report whether anything changed.

        :param event: the event to store.
        :returns: "created" for a new event, "updated" for a changed one, or
            "unchanged" when the stored copy is identical.
        """
        pass

    @abstractmethod
    def get_event(self, uri: str) -> IndexedEvent | None:
        """
        Look up one event.

        :param uri: the event's id (its AT URI).
        :returns: the event, or None when it is not in the index.
        """
        pass

    @abstractmethod
    def delete_event(self, uri: str) -> bool:
        """
        Delete an event and everything attached to it (tags, announcements,
        subscriptions). To cancel an event, call ingest.indexing.cancel_event
        instead: it tells the subscribers first, while they can still be
        looked up.

        :param uri: the event's id (its AT URI).
        :returns: True when the event existed.
        """
        pass

    @abstractmethod
    def query_events(self, query: EventQuery, now: datetime) -> Page:
        """
        Return one page of the events that match a query.

        Events that ended before query.ends_after (default: now) are hidden.

        :param query: the filters, sort order, page size and paging cursor.
        :param now: the current time, used when query.ends_after is not set.
        :returns: the page of events and the cursor for the next page.
        :raises InvalidCursorError: when query.cursor is malformed.
        """
        pass

    @abstractmethod
    def delete_expired(self, cutoff: datetime) -> list[str]:
        """
        Delete every event that ended before a cutoff.

        :param cutoff: events whose endsAt is earlier than this are deleted.
        :returns: the ids (AT URIs) of the deleted events.
        """
        pass

    @abstractmethod
    def ended_events_with_subscribers(
        self, cutoff: datetime
    ) -> list[IndexedEvent]:
        """
        Return the events that ended before a cutoff and still have
        subscribers: exactly those whose subscribers have not yet been told.

        :param cutoff: events whose endsAt is earlier than this have ended.
        :returns: the events, soonest-ended first.
        """
        pass

    @abstractmethod
    def list_tags(self, now: datetime) -> list[Count]:
        """
        Count the events that are still visible, per tag.

        :param now: the current time; events that have ended are not counted.
        :returns: one Count per tag, most used first.
        """
        pass

    @abstractmethod
    def list_groups(self, now: datetime) -> list[Count]:
        """
        Count the events that are still visible, per group.

        :param now: the current time; events that have ended are not counted.
        :returns: one Count per group (value: the group record's AT URI,
            label: the name to show), most used first.
        """
        pass

    # announcements attached to events
    @abstractmethod
    def add_update(self, update: EventUpdate) -> None:
        """
        Store an announcement for an event.

        :param update: the announcement, e.g. from a host's Bluesky post.
        """
        pass

    @abstractmethod
    def list_updates(self, event_uri: str) -> list[EventUpdate]:
        """
        Return an event's announcements, oldest first.

        :param event_uri: the event's id (its AT URI).
        :returns: the announcements.
        """
        pass


class GroupIndex(Protocol):
    """
    Group records: named collections of events, such as a campus club.
    """

    @abstractmethod
    def upsert_group(self, group: IndexedGroup) -> UpsertResult:
        """
        Insert or replace a group; report whether anything changed. The
        stored indexed_at is kept when the group already exists.

        :param group: the group to store.
        :returns: "created" for a new group, "updated" for a changed one, or
            "unchanged" when the stored copy is identical.
        """
        pass

    @abstractmethod
    def get_group(self, uri: str) -> IndexedGroup | None:
        """
        Look up one group.

        :param uri: the group record's AT URI.
        :returns: the group, or None when it is not in the index.
        """
        pass

    @abstractmethod
    def delete_group(self, uri: str) -> bool:
        """
        Delete a group. Its events keep pointing at it and are shown under
        the group's record key (models.group_label) from then on.

        :param uri: the group record's AT URI.
        :returns: True when the group existed.
        """
        pass

    @abstractmethod
    def list_group_records(
        self, author_did: str | None = None, limit: int | None = None
    ) -> list[IndexedGroup]:
        """
        Return the indexed groups, optionally only one account's.

        :param author_did: only groups created by this account, or None for
            every group.
        :param limit: return at most this many (None: no limit).
        :returns: the groups, ordered by name, then AT URI.
        """
        pass

    @abstractmethod
    def group_names(self, group_uris: list[str]) -> dict[str, str]:
        """
        Look up the names of several groups at once (e.g. for one page of
        events).

        :param group_uris: the groups' AT URIs.
        :returns: name by AT URI, for the groups that are in the index.
        """
        pass


class ListenerIndex(Protocol):
    """
    Hosts' listener records: "attach my #hashtag posts to my event".
    """

    @abstractmethod
    def upsert_listener(self, listener: Listener) -> None:
        """
        Insert or replace a listener record.

        :param listener: the listener to store.
        """
        pass

    @abstractmethod
    def delete_listener(self, uri: str) -> bool:
        """
        Delete a listener.

        :param uri: the listener record's AT URI.
        :returns: True when the listener existed.
        """
        pass

    @abstractmethod
    def listeners_for_did(self, did: str) -> list[Listener]:
        """
        Return every listener created by one host.

        :param did: the host's permanent account id.
        :returns: their listeners, ordered by AT URI.
        """
        pass

    @abstractmethod
    def listener_dids(self) -> list[str]:
        """
        Return the account id (DID) of every host with a listener.

        The Jetstream client follows the Bluesky posts of exactly these
        accounts.

        :returns: the DIDs, sorted.
        """
        pass


class SubscriptionIndex(Protocol):
    """
    Who follows which event: one row per app.communitymap.subscription
    record, which a user saves in their own account; subscriber_did is the
    record's author.
    """

    @abstractmethod
    def save_subscription(
        self, record_uri: str, subscriber_did: str, event_uri: str
    ) -> None:
        """
        Remember one subscription record (create, or replace on update).

        :param record_uri: the subscription record's own AT URI.
        :param subscriber_did: the account that saved it (the subscriber).
        :param event_uri: the event it follows (its AT URI).
        """
        pass

    @abstractmethod
    def delete_subscription(self, record_uri: str) -> None:
        """
        Forget one subscription record (idempotent).

        :param record_uri: the subscription record's own AT URI.
        """
        pass

    @abstractmethod
    def delete_subscriptions_to(self, event_uri: str) -> None:
        """
        Forget every subscription to an event (e.g. once it has ended).

        :param event_uri: the event's id (its AT URI).
        """
        pass

    @abstractmethod
    def subscribers_of(self, event_uri: str) -> list[str]:
        """
        Return every account subscribed to an event, once each.

        :param event_uri: the event's id (its AT URI).
        :returns: the subscribers' DIDs, sorted.
        """
        pass

    @abstractmethod
    def subscriptions_of(self, subscriber_did: str) -> list[str]:
        """
        Return every event an account is subscribed to, once each.

        :param subscriber_did: the subscriber's DID.
        :returns: the events' ids (AT URIs), sorted.
        """
        pass


class NotificationLog(Protocol):
    """
    Saved notifications, so a subscriber can catch up after being offline.
    """

    @abstractmethod
    def add_notification(self, notification: Notification) -> Notification:
        """
        Save a notification.

        :param notification: the notification to save (its id is ignored).
        :returns: the saved notification, with its new id set.
        """
        pass

    @abstractmethod
    def add_notifications(
        self, notifications: list[Notification]
    ) -> list[Notification]:
        """
        Save several notifications at once: all of them, or (on an error)
        none of them.

        :param notifications: the notifications to save, in order (their ids
            are ignored).
        :returns: the saved notifications, in the same order, each with its
            new id set; an empty list for an empty input.
        """
        pass

    @abstractmethod
    def list_notifications(
        self, subscriber_did: str, since_id: int = 0
    ) -> list[Notification]:
        """
        Return a client's notifications newer than since_id, oldest first.

        :param subscriber_did: the subscriber's DID.
        :param since_id: the id of the last notification the client has seen.
        :returns: the notifications with an id greater than since_id.
        """
        pass


class CursorStore(Protocol):
    """
    Ingest cursors: how far through a live feed we have read, so a restart
    resumes there (e.g. the Jetstream time_us of the last message).
    """

    @abstractmethod
    def get_cursor(self, name: str) -> int | None:
        """
        Return a saved ingest cursor.

        :param name: the cursor's name, e.g. "jetstream".
        :returns: the saved position, or None when nothing was saved yet.
        """
        pass

    @abstractmethod
    def set_cursor(self, name: str, value: int) -> None:
        """
        Save an ingest cursor: how far through a live feed we have read.

        :param name: the cursor's name, e.g. "jetstream".
        :param value: the position, e.g. a Jetstream time_us.
        """
        pass


class PropagationMetrics(Protocol):
    """
    Propagation samples: how long an event took to travel from its host's
    account to our index (PRD 3.1.2: "average time for a new post to
    propagate").
    """

    @abstractmethod
    def record_propagation(
        self,
        event_uri: str,
        event_cid: str | None,
        propagation_milliseconds: int,
        indexed_at: datetime,
    ) -> None:
        """
        Save one propagation sample, once per event version.

        Saving the same (event_uri, event_cid) again keeps the first sample,
        so a Jetstream replay of the same commit does not add a duplicate.

        :param event_uri: the event's AT URI.
        :param event_cid: the record version's fingerprint (CID), or None
            when the commit did not carry one.
        :param propagation_milliseconds: time from the record's createdAt to
            indexing, never negative.
        :param indexed_at: when the event was indexed.
        """
        pass


class CampusBuildingDirectory(Protocol):
    """
    The campus buildings where classes meet, by the code written before a
    room number ("WLH" in "WLH 2005"), so the compose form can suggest a
    classroom with its building's map position. Not part of EventStore: it
    is reference data loaded from the building lists in
    CAMPUS_BUILDINGS_DIR (places/campus_building_lists.py), not an index of
    records.
    """

    @abstractmethod
    def replace_campus_buildings(
        self, buildings: Sequence[CampusBuilding]
    ) -> None:
        """
        Replace every stored building with these, in one step.

        :param buildings: the buildings, each (campus, code) once.
        """
        pass

    @abstractmethod
    def find_campus_buildings(
        self, typed_text: str, bounds: BoundingBox, limit: int
    ) -> list[CampusBuilding]:
        """
        Find the buildings inside an area that a host may mean by what they
        typed: the building whose code it is, then those whose code starts
        with it, then those whose name contains it (letter case ignored).

        :param typed_text: what was typed, e.g. "wlh", "cent" or "center".
        :param bounds: the area the buildings must lie in, e.g. the campus.
        :param limit: the most buildings to return.
        :returns: the buildings, best match first; empty when nothing was
            typed.
        """
        pass


class SubscriberNotificationStore(
    SubscriptionIndex, NotificationLog, Protocol
):
    """
    What the notifier needs: who follows an event, and where to save the
    notification it sends them.
    """


class JetstreamStore(CursorStore, ListenerIndex, Protocol):
    """
    What the Jetstream client needs: its saved cursor, and which hosts have
    listeners (whose posts it follows).
    """


class EventStore(
    EventIndex,
    GroupIndex,
    ListenerIndex,
    SubscriptionIndex,
    NotificationLog,
    CursorStore,
    PropagationMetrics,
    Protocol,
):
    """
    The whole index: every role above, in one object (SqliteStore).
    """
