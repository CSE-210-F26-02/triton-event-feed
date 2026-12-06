"""
Tests for importing external calendar (.ics) feeds (ingest/ical.py).
"""

from __future__ import annotations

import asyncio
from datetime import timedelta

import httpx
import pytest

import ingest.ical
from ingest.ical import (
    InvalidCalendarFeedError,
    event_uri,
    import_feed,
    parse_ics,
)
from jobs.ical_poll import run_ical_loop
from tests.ingest_fakes import FakeNotifier, FakeStore, utc_datetime

FEED_URL = "https://calendar.example.edu/events.ics"
FIXED_NOW = utc_datetime(2026, 11, 11, 12)


def allow_all(url: str) -> bool:
    """
    A URL guard that lets every URL through (the tests' feeds are fake).

    :param url: the URL about to be fetched.
    :returns: always True.
    """
    return True


def fixed_clock():
    """
    The clock import_feed sees, so results do not depend on today.

    :returns: FIXED_NOW.
    """
    return FIXED_NOW


def vevent(*lines: str) -> str:
    """
    Wrap iCal property lines in one VEVENT block.

    :param lines: e.g. "UID:1", "SUMMARY:Taco Night".
    :returns: the block's text.
    """
    return "BEGIN:VEVENT\n" + "\n".join(lines) + "\nEND:VEVENT\n"


def calendar(*events: str) -> str:
    """
    Wrap VEVENT blocks in a VCALENDAR.

    :param events: blocks made by vevent.
    :returns: the calendar's text.
    """
    return (
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//test//EN\n"
        + "".join(events)
        + "END:VCALENDAR\n"
    )


# Every event needs map coordinates (lexicon: location.lat/lng required).
GEO_LINE = "GEO:32.88;-117.24"

TACO_NIGHT_VEVENT = vevent(
    "UID:taco@example.edu",
    "SUMMARY:Taco Night",
    "DESCRIPTION:Free tacos",
    "DTSTART:20261112T180000Z",
    "DTEND:20261112T200000Z",
    "LOCATION:Price Center",
    "GEO:32.88;-117.24",
    "CATEGORIES:Food,Free",
    "URL:https://example.edu/taco",
)


def test_parse_full_event() -> None:
    (event,) = parse_ics(calendar(TACO_NIGHT_VEVENT), FEED_URL, FIXED_NOW)
    assert event.uri == event_uri(FEED_URL, "taco@example.edu")
    assert (
        event.uri.startswith("ical://") and len(event.uri.split("/")[-1]) == 16
    )
    assert event.author_did == "ical:calendar.example.edu"
    assert event.source == "ical"
    record = event.record
    assert record.name == "Taco Night"
    assert record.description == "Free tacos"
    assert record.starts_at == utc_datetime(2026, 11, 12, 18)
    assert record.ends_at == utc_datetime(2026, 11, 12, 20)
    assert record.location.name == "Price Center"
    assert (record.location.lat, record.location.lng) == ("32.88", "-117.24")
    assert record.tags == ["food", "free"]
    # The page the feed links to is index metadata: the record has no field
    # for it (lexicons/app/communitymap/event.json).
    assert event.source_url == "https://example.edu/taco"
    assert record.created_at == FIXED_NOW


def test_missing_dtend_and_all_day_and_tz() -> None:
    text = calendar(
        vevent(
            "UID:a", "SUMMARY:No end", "DTSTART:20261112T180000Z", GEO_LINE
        ),
        vevent(
            "UID:b",
            "SUMMARY:All day",
            "DTSTART;VALUE=DATE:20261113",
            GEO_LINE,
        ),
        vevent(
            "UID:c",
            "SUMMARY:Pacific",
            "DTSTART;TZID=America/Los_Angeles:20261112T100000",
            "DURATION:PT30M",
            GEO_LINE,
        ),
    )
    no_end, all_day, pacific = parse_ics(text, FEED_URL, FIXED_NOW)
    assert no_end.record.ends_at - no_end.record.starts_at == timedelta(
        hours=1
    )
    assert no_end.record.location.name is None  # no LOCATION: no place name
    assert all_day.record.starts_at == utc_datetime(2026, 11, 13)
    assert all_day.record.ends_at == utc_datetime(2026, 11, 14)
    assert pacific.record.starts_at == utc_datetime(2026, 11, 12, 18)
    assert pacific.record.ends_at == utc_datetime(2026, 11, 12, 18, 30)


def test_skips_ended_and_malformed() -> None:
    text = calendar(
        vevent(
            "UID:old",
            "SUMMARY:Past",
            "DTSTART:20261101T180000Z",
            "DTEND:20261101T190000Z",
        ),
        vevent("UID:bad", "SUMMARY:Broken", "DTSTART:garbage"),
        vevent("SUMMARY:No uid", "DTSTART:20261112T180000Z"),
        vevent("UID:noname", "DTSTART:20261112T180000Z", GEO_LINE),
        vevent("UID:nostart", "SUMMARY:x"),
        vevent("UID:nogeo", "SUMMARY:No map pin", "DTSTART:20261112T180000Z"),
        TACO_NIGHT_VEVENT,
    )
    assert [
        event.record.name for event in parse_ics(text, FEED_URL, FIXED_NOW)
    ] == ["Taco Night"]


# The properties every VEVENT below shares, so each breaks only one thing.
VALID_PROPERTY_LINES = (
    "UID:broken",
    "SUMMARY:Broken",
    "DTSTART:20261112T180000Z",
)


@pytest.mark.parametrize(
    "malformed_lines",
    [
        (GEO_LINE, "GEO:1;2"),  # GEO repeated
        (GEO_LINE, "CREATED:20261101T000000Z", "CREATED:20261102T000000Z"),
        (GEO_LINE, "CREATED;VALUE=TIME:180000"),  # a time of day
        (GEO_LINE, "CREATED;VALUE=PERIOD:20261101T000000Z/PT1H"),
        (GEO_LINE, "CREATED:garbage"),
        ("GEO;VALUE=TEXT:somewhere",),  # not a latitude;longitude pair
        ("GEO:garbage",),
        (GEO_LINE, "DURATION;VALUE=DATE-TIME:20261112T190000Z"),
        (GEO_LINE, "DTSTART:20261113T180000Z"),  # DTSTART repeated
    ],
)
def test_vevents_with_malformed_properties_are_skipped(
    malformed_lines: tuple[str, ...],
) -> None:
    text = calendar(
        vevent(*VALID_PROPERTY_LINES, *malformed_lines), TACO_NIGHT_VEVENT
    )
    assert [
        event.record.name for event in parse_ics(text, FEED_URL, FIXED_NOW)
    ] == ["Taco Night"]


@pytest.mark.parametrize(
    ("created_line", "expected_created_at"),
    [
        ("CREATED:20261101T080000Z", utc_datetime(2026, 11, 1, 8)),
        ("CREATED:20261101T080000", utc_datetime(2026, 11, 1, 8)),  # naive
        ("CREATED;VALUE=DATE:20261101", utc_datetime(2026, 11, 1)),
        (None, FIXED_NOW),  # absent: the import time
    ],
)
def test_created_becomes_created_at(
    created_line: str | None, expected_created_at: object
) -> None:
    lines = ["UID:c", "SUMMARY:Made", "DTSTART:20261112T180000Z", GEO_LINE]
    if created_line is not None:
        lines.append(created_line)
    (event,) = parse_ics(calendar(vevent(*lines)), FEED_URL, FIXED_NOW)
    assert event.record.created_at == expected_created_at


def test_event_that_has_ended_is_dropped() -> None:
    ended = vevent(
        "UID:ended",
        "SUMMARY:Over",
        "DTSTART:20261101T180000Z",
        "DTEND:20261101T190000Z",
        GEO_LINE,
    )
    assert parse_ics(calendar(ended), FEED_URL, FIXED_NOW) == []


def test_vevent_whose_end_overflows_the_calendar_is_skipped() -> None:
    text = calendar(
        vevent(
            "UID:last", "SUMMARY:Last", "DTSTART:99991231T235959Z", GEO_LINE
        ),
        TACO_NIGHT_VEVENT,
    )
    assert [
        event.record.name for event in parse_ics(text, FEED_URL, FIXED_NOW)
    ] == ["Taco Night"]


def test_programming_errors_are_not_hidden_as_malformed_vevents(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken_event_record(*arguments: object) -> None:
        """
        Stand in for _event_record with a bug in it.

        :param arguments: whatever parse_ics passes on (ignored).
        """
        raise AttributeError("a bug, not a bad feed")

    monkeypatch.setattr(ingest.ical, "_event_record", broken_event_record)
    with pytest.raises(AttributeError):
        parse_ics(calendar(TACO_NIGHT_VEVENT), FEED_URL, FIXED_NOW)


def test_long_text_and_tags_are_shortened_to_fit_the_lexicon() -> None:
    long_name = "🌮" * 150  # 150 visible characters, the limit is 100
    categories = ",".join(f"Tag{number}" for number in range(15))
    text = calendar(
        vevent(
            "UID:long",
            f"SUMMARY:{long_name}",
            "DTSTART:20261112T180000Z",
            GEO_LINE,
            f"CATEGORIES:{categories},{'x' * 40}",
        )
    )
    (event,) = parse_ics(text, FEED_URL, FIXED_NOW)
    assert event.record.name == "🌮" * 100
    assert len(event.record.tags) == 10


def test_not_a_calendar_raises() -> None:
    with pytest.raises(ValueError):
        parse_ics("<html>nope</html>", FEED_URL, FIXED_NOW)


@pytest.mark.parametrize(
    "feed_text", ["<html>nope</html>", "", "not a calendar at all"]
)
def test_unparseable_feeds_raise_invalid_calendar_feed_error(
    feed_text: str,
) -> None:
    with pytest.raises(InvalidCalendarFeedError, match="not a valid"):
        parse_ics(feed_text, FEED_URL, FIXED_NOW)
    # Still a ValueError, for callers written before the class existed.
    assert issubclass(InvalidCalendarFeedError, ValueError)


@pytest.mark.parametrize(
    "unparseable_line",
    [
        "CATEGORIES;VALUE=DATE:2026xx",
        "CATEGORIES;VALUE=INTEGER:x",
        "CATEGORIES;VALUE=DURATION:x",
    ],
)
def test_feed_icalendar_cannot_parse_raises_value_error(
    unparseable_line: str,
) -> None:
    # Regression: icalendar raises TypeError for these, which used to escape
    # as a crash instead of "not a valid iCalendar file".
    text = calendar(vevent("UID:x", unparseable_line), TACO_NIGHT_VEVENT)
    with pytest.raises(ValueError, match="not a valid iCalendar") as caught:
        parse_ics(text, FEED_URL, FIXED_NOW)
    assert isinstance(caught.value.__cause__, TypeError)


def test_type_errors_after_parsing_are_not_reported_as_bad_feeds(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken_event_record(*arguments: object) -> None:
        """
        Stand in for _event_record with a bug in it.

        :param arguments: whatever parse_ics passes on (ignored).
        """
        raise TypeError("a bug, not a bad feed")

    monkeypatch.setattr(ingest.ical, "_event_record", broken_event_record)
    with pytest.raises(TypeError):
        parse_ics(calendar(TACO_NIGHT_VEVENT), FEED_URL, FIXED_NOW)


def mock_client(bodies: list[str], status: int = 200) -> httpx.AsyncClient:
    """
    Build an HTTP client that serves scripted feed bodies.

    :param bodies: the bodies to serve, one per request; the last one
        repeats.
    :param status: the HTTP status of every response.
    :returns: the client.
    """

    def handle(request: httpx.Request) -> httpx.Response:
        """
        Serve the next scripted body.

        :param request: the request the client under test sent.
        :returns: the response.
        """
        body = bodies.pop(0) if len(bodies) > 1 else bodies[0]
        return httpx.Response(status, text=body)

    return httpx.AsyncClient(transport=httpx.MockTransport(handle))


async def test_import_feed_upserts_and_notifies_changes() -> None:
    store = FakeStore()
    notifier = FakeNotifier(store)
    moved = TACO_NIGHT_VEVENT.replace(
        "LOCATION:Price Center", "LOCATION:Sun God Lawn"
    )
    client = mock_client(
        [
            calendar(TACO_NIGHT_VEVENT),
            calendar(TACO_NIGHT_VEVENT),
            calendar(moved),
        ]
    )

    assert (
        await import_feed(
            FEED_URL, store, notifier, client, fixed_clock, url_guard=allow_all
        )
        == 1
    )
    (uri,) = store.events
    first = store.events[uri]
    assert (
        await import_feed(
            FEED_URL, store, notifier, client, fixed_clock, url_guard=allow_all
        )
        == 1
    )
    assert (
        store.events[uri] is first
    )  # re-import of identical feed is "unchanged"
    assert notifier.published == []
    await import_feed(
        FEED_URL, store, notifier, client, fixed_clock, url_guard=allow_all
    )
    assert notifier.published == [
        (uri, "updated", "Location changed: Price Center → Sun God Lawn")
    ]
    assert store.events[uri].indexed_at == first.indexed_at


async def test_import_feed_http_error() -> None:
    with pytest.raises(httpx.HTTPStatusError):
        await import_feed(
            FEED_URL,
            FakeStore(),
            FakeNotifier(),
            mock_client(["x"], status=404),
            url_guard=allow_all,
        )


async def test_run_ical_loop_survives_errors() -> None:
    calls: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        """
        Record the request; fail for feeds named "bad".

        :param request: the request the client under test sent.
        :returns: a one-event feed.
        :raises httpx.ConnectError: for URLs containing "bad".
        """
        calls.append(str(request.url))
        if "bad" in str(request.url):
            raise httpx.ConnectError("down")
        return httpx.Response(200, text=calendar(TACO_NIGHT_VEVENT))

    sleeps: list[float] = []

    async def sleep(seconds: float) -> None:
        """
        Record the wait instead of waiting; stop the loop on the second one.

        :param seconds: the requested wait.
        :raises asyncio.CancelledError: on the second call.
        """
        sleeps.append(seconds)
        if len(sleeps) == 2:
            raise asyncio.CancelledError

    store = FakeStore()
    client = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    with pytest.raises(asyncio.CancelledError):
        await run_ical_loop(
            store,
            FakeNotifier(),
            ["https://bad.example/x.ics", FEED_URL],
            7,
            client=client,
            sleep=sleep,
            clock=fixed_clock,
        )
    assert len(calls) == 4 and sleeps == [7, 7]
    assert len(store.events) == 1


async def test_run_ical_loop_no_feeds_returns() -> None:
    await run_ical_loop(FakeStore(), FakeNotifier(), [], 7)


def test_event_uri_is_stable_across_releases():
    """
    ical:// URIs are stored in the index and in subscriptions, so the id
    scheme (SHA-1 of feed URL and UID, truncated) must never change.
    """
    assert (
        event_uri("https://example.edu/feed.ics", "taco@example.edu")
        == "ical://3a82db44c199/64bc2861bbf3dc7d"
    )


def test_event_uri_differs_per_feed_and_uid():
    """
    The same UID in two feeds, or two UIDs in one feed, differ.
    """
    uris = {
        event_uri("https://a.example/x.ics", "1@a"),
        event_uri("https://b.example/x.ics", "1@a"),
        event_uri("https://a.example/x.ics", "2@a"),
    }
    assert len(uris) == 3
