"""
Import events from iCalendar (.ics) feeds into the index.
"""

from __future__ import annotations

import hashlib
import logging
from datetime import UTC, date, datetime, timedelta
from urllib.parse import urlsplit

import httpx
from icalendar import Calendar, Event, vGeo
from pydantic import ValidationError

from atproto_ids import EVENT_NSID
from ingest.indexing import index_event
from lexicon.common import truncate_text
from lexicon.event import (
    MAX_DESCRIPTION_GRAPHEMES,
    MAX_LOCATION_NAME_GRAPHEMES,
    MAX_NAME_GRAPHEMES,
    MAX_TAG_GRAPHEMES,
    MAX_TAGS,
    parse_event,
)
from models import EventRecord, IndexedEvent, normalize_tag
from notify.base import Notifier
from store.base import EventStore
from utils.clock import Clock, utcnow
from utils.netguard import (
    UrlGuard,
    get_with_guarded_redirects,
)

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

# Problems in one VEVENT that skip that VEVENT instead of the whole feed:
#   * ValueError: icalendar's InvalidCalendar and BrokenCalendarProperty (a
#     property it could not parse, a repeated DTSTART, a DTSTART that is a
#     time of day ...), the checks in this module, and the lexicon's
#     InvalidEventRecord;
#   * ValidationError: pydantic's (also a ValueError; named to be explicit);
#   * OverflowError: dates so near year 9999 that adding a duration leaves
#     the calendar.
# Other errors (AttributeError, TypeError ...) are bugs in this module and
# must not be hidden as bad input, so the code below checks property types
# before using them.
MALFORMED_VEVENT_ERRORS = (ValueError, ValidationError, OverflowError)

# What icalendar raises for a feed it cannot parse: ValueError for most bad
# input, and TypeError when a property's VALUE type does not fit it (for
# example "CATEGORIES;VALUE=DATE:2026xx"). Only Calendar.from_ical is
# guarded, so errors in this module's own code are not hidden.
UNPARSEABLE_FEED_ERRORS = (ValueError, TypeError)
UNPARSEABLE_FEED_MESSAGE = "feed is not a valid iCalendar file"


class InvalidCalendarFeedError(ValueError):
    """
    A feed body that is not an iCalendar file icalendar can parse.

    A ValueError, so callers that already handled ValueError keep working;
    new callers (api/imports.py) catch this class alone, so an unrelated
    ValueError is never reported as a bad feed.
    """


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
    return starts_at, _end_time(vevent, raw_start, starts_at)


def _end_time(
    vevent: Event, raw_start: date | datetime, starts_at: datetime
) -> datetime:
    """
    Return when an event ends, from DTEND, DURATION or a default length.

    :param vevent: one event from the feed.
    :param raw_start: its DTSTART as written (a date for all-day events).
    :param starts_at: that start, in UTC.
    :returns: the end, in UTC.
    :raises ValueError: when DURATION is not a length of time.
    """
    raw_end, duration = vevent.DTEND, vevent.DURATION
    if raw_end is not None:
        return _to_utc(raw_end)
    if duration is None:
        if isinstance(raw_start, datetime):
            return starts_at + DEFAULT_DURATION
        return starts_at + ALL_DAY_DURATION  # all-day event without DTEND
    if not isinstance(duration, timedelta):
        raise ValueError("VEVENT DURATION is not a length of time")
    return starts_at + duration


def _single_property(vevent: Event, property_name: str) -> object | None:
    """
    Read a property that may appear at most once in a VEVENT.

    icalendar returns a list when a feed repeats a property, which the
    code reading GEO or CREATED cannot use.

    :param vevent: one event (VEVENT) from the feed.
    :param property_name: e.g. "GEO" or "CREATED".
    :returns: the property's value, or None when it is missing.
    :raises ValueError: when the property appears more than once.
    """
    value = vevent.get(property_name)
    if isinstance(value, list):
        raise ValueError(f"VEVENT with more than one {property_name}")
    return value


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
    geo_coordinates = _single_property(vevent, "GEO")
    if geo_coordinates is None:
        raise ValueError("VEVENT without GEO coordinates (needed for the map)")
    if not isinstance(geo_coordinates, vGeo):
        raise ValueError("VEVENT GEO is not a latitude;longitude pair")
    location = {
        "lat": str(geo_coordinates.latitude),
        "lng": str(geo_coordinates.longitude),
    }
    name = _text_property(vevent, "LOCATION", MAX_PROPERTY_LENGTH)
    if name:
        location["name"] = truncate_text(name, MAX_LOCATION_NAME_GRAPHEMES)
    return location


def _created_at(vevent: Event, now: datetime) -> datetime:
    """
    When the entry was created, from its CREATED property.

    :param vevent: one event (VEVENT) from the feed.
    :param now: the current time, used when CREATED is absent.
    :returns: the creation time, in UTC.
    :raises ValueError: when CREATED is repeated, cannot be parsed, or is
        not a date or a date and time (e.g. a time of day or a period).
    """
    created = _single_property(vevent, "CREATED")
    if created is None:
        return now
    # A CREATED icalendar could not parse raises BrokenCalendarProperty (a
    # ValueError) here; one of a type without a moment has no "dt" at all.
    moment = getattr(created, "dt", None)
    if not isinstance(moment, date):  # a datetime is also a date
        raise ValueError("VEVENT CREATED is not a date or time")
    return _to_utc(moment)


def _tags(vevent: Event) -> list[str]:
    """
    The event's tags, from its CATEGORIES, shortened to fit the lexicon.

    :param vevent: one event (VEVENT) from the feed.
    :returns: at most MAX_TAGS distinct, non-empty tags.
    """
    tags: list[str] = []
    for category in vevent.categories:
        tag = normalize_tag(str(category))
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
    summary = _text_property(vevent, "SUMMARY", MAX_PROPERTY_LENGTH) or ""
    record: dict[str, object] = {
        "$type": EVENT_NSID,
        "name": truncate_text(summary, MAX_NAME_GRAPHEMES),
        "startsAt": _datetime_json(starts_at),
        "endsAt": _datetime_json(ends_at),
        "location": _location_json(vevent),
        "createdAt": _datetime_json(_created_at(vevent, now)),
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


def _parse_calendar(text: str) -> Calendar:
    """
    Parse a feed body into a calendar, reporting every parse failure alike.

    icalendar raises ValueError for most bad input but TypeError for some;
    both mean "this is not a calendar we can read", so callers only need to
    handle InvalidCalendarFeedError.

    :param text: the feed body.
    :returns: the parsed calendar.
    :raises InvalidCalendarFeedError: when icalendar cannot parse the text.
    """
    try:
        return Calendar.from_ical(text)
    except UNPARSEABLE_FEED_ERRORS as error:
        raise InvalidCalendarFeedError(
            f"{UNPARSEABLE_FEED_MESSAGE}: {error}"
        ) from error


def parse_ics(text: str, feed_url: str, now: datetime) -> list[IndexedEvent]:
    """
    Parse a feed into IndexedEvents; malformed VEVENTs are skipped.

    :param text: the feed body.
    :param feed_url: where the feed came from (part of each event's URI).
    :param now: the current time; events that have ended are dropped.
    :returns: The feed's current events.
    :raises InvalidCalendarFeedError: if text is not a calendar at all, or
        one icalendar cannot parse.
    """
    calendar = _parse_calendar(text)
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
    *,
    url_guard: UrlGuard,
) -> int:
    """
    Fetch and index one feed.

    :param url: the feed URL.
    :param store: the event store.
    :param notifier: tells subscribers about changed events.
    :param client: the HTTP client used to fetch the feed.
    :param clock: returns the current time (injected for tests).
    :param url_guard: checks the URL and every redirect target before it is
        fetched: is_public_url for URLs a user sent, trust_configured_url
        for the operator's own ICAL_FEED_URLS. Required, so every caller
        decides how far it trusts the URL.
    :returns: The number of current events imported.
    :raises UnsafeUrlError: when the URL or a redirect fails url_guard.
    :raises httpx.HTTPError: when the feed cannot be fetched.
    :raises InvalidCalendarFeedError: when the body is not iCalendar that
        icalendar can parse.
    """
    response = await get_with_guarded_redirects(
        client, url, url_guard, FETCH_TIMEOUT_SECONDS
    )
    response.raise_for_status()
    events = parse_ics(response.text, url, clock())
    for event in events:
        existing = store.get_event(event.uri)
        event = _keep_created_at(event, existing)
        await index_event(store, notifier, event, existing)
    return len(events)
