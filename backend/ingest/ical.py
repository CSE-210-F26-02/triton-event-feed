"""
Import events from iCalendar (.ics) feeds into the index.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, timedelta
from urllib.parse import urlsplit

import httpx
from icalendar import Calendar, Event
from pydantic import ValidationError

from config import Settings
from ingest.indexing import index_event
from lexicon.event import (
    MAX_DESCRIPTION_GRAPHEMES,
    MAX_LOCATION_NAME_GRAPHEMES,
    MAX_NAME_GRAPHEMES,
    MAX_TAG_GRAPHEMES,
    MAX_TAGS,
    parse_event,
    truncate_text,
)
from models import EVENT_NSID, HASHTAG_PREFIX, EventRecord, IndexedEvent
from notify.base import Notifier
from store.base import EventStore
from utils.clock import utcnow

logger = logging.getLogger(__name__)

FETCH_TIMEOUT_SECONDS = 10.0
DEFAULT_DURATION = timedelta(hours=1)
ALL_DAY_DURATION = timedelta(days=1)
# Unbounded text read from a feed is cut to this before it is shortened to
# a lexicon limit, so a huge property cannot make that slow.
MAX_PROPERTY_LENGTH = 100_000
UNKNOWN_HOST = "unknown"
ICAL_AUTHOR_PREFIX = "ical:"
FEED_HASH_LENGTH = 12
UID_HASH_LENGTH = 16

# Longest UID and URL we keep from a feed.
MAX_UID_LENGTH = 1000
MAX_URL_LENGTH = 2000

# Problems in one VEVENT that skip that VEVENT instead of the whole feed.
MALFORMED_VEVENT_ERRORS = (
    ValueError,
    KeyError,
    TypeError,
    AttributeError,
    ValidationError,
)

Clock = Callable[[], datetime]


def _sha1_hex(text: str) -> str:
    """
    Return the SHA-1 hex digest of ``text``, used only to build stable ids.

    The digest is not a security control: it only turns a feed URL / UID into a
    short, deterministic URI segment. SHA-1 is kept (rather than switching to
    SHA-256) because existing ``ical://`` URIs are stored in the index and in
    subscriptions, and a different digest would orphan them.

    :param text: the feed URL or iCalendar UID to fingerprint.
    :returns: the 40-character lowercase hex digest.
    """
    return hashlib.sha1(text.encode(), usedforsecurity=False).hexdigest()


def event_uri(feed_url: str, uid: str) -> str:
    """
    Build the stable ical:// id of one calendar entry (VEVENT) of one feed.

    The same feed and UID always give the same id, so re-importing a feed
    updates its events instead of duplicating them.

    :param feed_url: the feed's URL.
    :param uid: the entry's UID, unique within the feed.
    :returns: e.g. "ical://3f2a9c1b/8e7d6c5b4a39".
    """
    feed_hash = _sha1_hex(feed_url)[:FEED_HASH_LENGTH]
    uid_hash = _sha1_hex(uid)[:UID_HASH_LENGTH]
    return f"ical://{feed_hash}/{uid_hash}"


def _to_utc(value: date | datetime) -> datetime:
    """
    Convert an iCal date or datetime to an aware UTC datetime.

    A naive datetime is treated as UTC; a date (all-day) becomes midnight.

    :param value: the DTSTART, DTEND or CREATED value.
    :returns: the moment, in UTC.
    """
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)
        return value.astimezone(UTC)
    return datetime(value.year, value.month, value.day, tzinfo=UTC)


def _start_and_end(vevent: Event) -> tuple[datetime, datetime]:
    """
    Return (start, end), inventing an end when the feed omits it.

    :param vevent: one event from the feed.
    :returns: the start and end, in UTC.
    :raises ValueError: when the VEVENT has no DTSTART.
    """
    raw_start = vevent.DTSTART
    if raw_start is None:
        raise ValueError("VEVENT without DTSTART")
    starts_at = _to_utc(raw_start)
    raw_end, duration = vevent.DTEND, vevent.DURATION
    if raw_end is not None:
        ends_at = _to_utc(raw_end)
    elif duration is not None:
        ends_at = starts_at + duration
    elif isinstance(raw_start, datetime):
        ends_at = starts_at + DEFAULT_DURATION
    else:
        ends_at = starts_at + ALL_DAY_DURATION  # all-day event without DTEND
    return starts_at, ends_at


def _text_property(
    vevent: Event, property_name: str, max_length: int
) -> str | None:
    """
    Read a text property, trimmed and truncated.

    :param vevent: one event (VEVENT) from the feed.
    :param property_name: e.g. "SUMMARY" or "DESCRIPTION".
    :param max_length: the most characters to keep.
    :returns: the text, or None when it is missing or blank.
    """
    value = vevent.get(property_name)
    if value is None:
        return None
    return str(value).strip()[:max_length] or None


def _location_json(vevent: Event) -> dict[str, str]:
    """
    Build the event's location from its GEO and LOCATION properties.

    Every event needs map coordinates (lexicon: location.lat and .lng are
    required), so a VEVENT without GEO cannot become an event record.

    :param vevent: one event (VEVENT) from the feed.
    :returns: the location JSON, with the place name when there is one.
    :raises ValueError: when the VEVENT has no GEO coordinates.
    """
    geo_coordinates = vevent.get("GEO")
    if geo_coordinates is None:
        raise ValueError("VEVENT without GEO coordinates (needed for the map)")
    location = {
        "lat": str(geo_coordinates.latitude),
        "lng": str(geo_coordinates.longitude),
    }
    name = _text_property(vevent, "LOCATION", MAX_PROPERTY_LENGTH)
    if name:
        location["name"] = truncate_text(name, MAX_LOCATION_NAME_GRAPHEMES)
    return location


def _tags(vevent: Event) -> list[str]:
    """
    The event's tags, from its CATEGORIES, shortened to fit the lexicon.

    :param vevent: one event (VEVENT) from the feed.
    :returns: at most MAX_TAGS distinct, non-empty tags.
    """
    tags: list[str] = []
    for category in vevent.categories:
        tag = str(category).strip().lstrip(HASHTAG_PREFIX).lower()
        tag = truncate_text(tag, MAX_TAG_GRAPHEMES)
        if tag and tag not in tags:
            tags.append(tag)
    return tags[:MAX_TAGS]


def _datetime_json(moment: datetime) -> str:
    """
    Format a time the way AT Protocol records write it.

    :param moment: an aware datetime.
    :returns: e.g. "2026-12-01T18:00:00Z".
    """
    return moment.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _event_record(vevent: Event, now: datetime) -> EventRecord:
    """
    Build our event record from one calendar entry (VEVENT).

    The result is checked against the same lexicon as an
    app.communitymap.event record a host publishes, so imported and
    published events are handled alike.

    :param vevent: one event (VEVENT) from the feed.
    :param now: the current time, used as createdAt when CREATED is absent.
    :returns: the event record.
    :raises ValueError: when the VEVENT does not make a valid record (no
        GEO, no SUMMARY, ...); InvalidEventRecord is a ValueError.
    """
    starts_at, ends_at = _start_and_end(vevent)
    created = vevent.get("CREATED")
    summary = _text_property(vevent, "SUMMARY", MAX_PROPERTY_LENGTH) or ""
    record: dict[str, object] = {
        "$type": EVENT_NSID,
        "name": truncate_text(summary, MAX_NAME_GRAPHEMES),
        "startsAt": _datetime_json(starts_at),
        "endsAt": _datetime_json(ends_at),
        "location": _location_json(vevent),
        "createdAt": _datetime_json(
            _to_utc(created.dt) if created is not None else now
        ),
    }
    description = _text_property(vevent, "DESCRIPTION", MAX_PROPERTY_LENGTH)
    if description:
        record["description"] = truncate_text(
            description, MAX_DESCRIPTION_GRAPHEMES
        )
    tags = _tags(vevent)
    if tags:
        record["tags"] = tags
    return parse_event(record)


def _indexed_event(
    vevent: Event, feed_url: str, author: str, now: datetime
) -> IndexedEvent | None:
    """
    Build the indexed event for one VEVENT, or None if it has ended.

    :param vevent: one event (VEVENT) from the feed.
    :param feed_url: the feed's URL, part of the event's id.
    :param author: who the event is credited to (the feed's host name).
    :param now: the current time.
    :returns: the event, or None when it has already ended.
    :raises ValueError: when the VEVENT has no UID.
    """
    uid = _text_property(vevent, "UID", MAX_UID_LENGTH)
    if uid is None:
        raise ValueError("VEVENT without UID")
    record = _event_record(vevent, now)
    if record.ends_at < now:
        return None
    return IndexedEvent(
        uri=event_uri(feed_url, uid),
        author_did=author,
        source="ical",
        source_url=_text_property(vevent, "URL", MAX_URL_LENGTH),
        record=record,
        indexed_at=now,
        updated_at=now,
    )


def parse_ics(text: str, feed_url: str, now: datetime) -> list[IndexedEvent]:
    """
    Parse a feed into IndexedEvents; malformed VEVENTs are skipped.

    :param text: the feed body.
    :param feed_url: where the feed came from (part of each event's URI).
    :param now: the current time; events that have ended are dropped.
    :returns: The feed's current events.
    :raises ValueError: if text is not a calendar at all.
    """
    calendar = Calendar.from_ical(text)
    host = urlsplit(feed_url).hostname or UNKNOWN_HOST
    author = ICAL_AUTHOR_PREFIX + host
    events: list[IndexedEvent] = []
    for vevent in calendar.walk("VEVENT"):
        if not isinstance(vevent, Event):
            continue  # walk("VEVENT") only yields Events; this tells the types
        try:
            event = _indexed_event(vevent, feed_url, author, now)
        except MALFORMED_VEVENT_ERRORS as error:
            logger.info("skipping malformed VEVENT in %s: %s", feed_url, error)
            continue
        if event is not None:
            events.append(event)
    return events


def _keep_created_at(
    event: IndexedEvent, existing: IndexedEvent | None
) -> IndexedEvent:
    """
    Keep the first-seen createdAt of an event that was imported before.

    Feeds rarely carry CREATED, so every import would otherwise reset it.

    :param event: the event just built from the feed.
    :param existing: the stored version, or None for a new event.
    :returns: event, with the stored createdAt when there is one.
    """
    if existing is None:
        return event
    record = event.record.model_copy(
        update={"created_at": existing.record.created_at}
    )
    return event.model_copy(update={"record": record})


async def import_feed(
    url: str,
    store: EventStore,
    notifier: Notifier,
    client: httpx.AsyncClient,
    clock: Clock = utcnow,
) -> int:
    """
    Fetch and index one feed.

    :param url: the feed URL.
    :param store: the event store.
    :param notifier: tells subscribers about changed events.
    :param client: the HTTP client used to fetch the feed.
    :param clock: returns the current time (injected for tests).
    :returns: The number of current events imported.
    :raises httpx.HTTPError: when the feed cannot be fetched.
    :raises ValueError: when the body is not iCalendar.
    """
    response = await client.get(
        url, timeout=FETCH_TIMEOUT_SECONDS, follow_redirects=True
    )
    response.raise_for_status()
    events = parse_ics(response.text, url, clock())
    for event in events:
        existing = store.get_event(event.uri)
        event = _keep_created_at(event, existing)
        await index_event(store, notifier, event, existing)
    return len(events)


async def run_ical_loop(
    store: EventStore,
    notifier: Notifier,
    settings: Settings,
    client: httpx.AsyncClient | None = None,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    clock: Clock = utcnow,
) -> None:
    """
    Poll every configured feed forever; a failing feed is logged and
    skipped.

    :param store: the event store.
    :param notifier: tells subscribers about changed events.
    :param settings: supplies the feed URLs and polling interval.
    :param client: HTTP client to use; None creates (and closes) one.
    :param sleep: waits between rounds (injected for tests).
    :param clock: returns the current time (injected for tests).
    """
    if not settings.ical_feed_urls:
        return
    http_client = client or httpx.AsyncClient()
    try:
        while True:
            for url in settings.ical_feed_urls:
                await _import_logged(url, store, notifier, http_client, clock)
            await sleep(settings.ical_interval_seconds)
    finally:
        if client is None:
            await http_client.aclose()


async def _import_logged(
    url: str,
    store: EventStore,
    notifier: Notifier,
    client: httpx.AsyncClient,
    clock: Clock,
) -> None:
    """
    Import one feed, logging (not raising) any failure.

    :param url: the feed's URL.
    :param store: the event index.
    :param notifier: tells subscribers about changed events.
    :param client: the HTTP client that downloads the feed.
    :param clock: returns the current time.
    """
    try:
        imported_count = await import_feed(url, store, notifier, client, clock)
        logger.info("imported %d events from %s", imported_count, url)
    except Exception as error:  # keep polling other feeds / next round
        logger.warning("ical import failed for %s: %r", url, error)
