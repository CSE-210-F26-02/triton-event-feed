"""
GET /api/events, /api/event, /api/tags and /api/groups (cached JSON).
"""

from datetime import datetime, timedelta
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from pydantic import BaseModel, Field

from api.deps import get_app_settings, get_clock, get_store
from api.views import event_view, update_view
from config import Settings
from models import (
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    BoundingBox,
    EventQuery,
    SortOrder,
)
from store.base import EventStore
from utils.clock import Clock
from utils.http_cache import cached_json_response

router = APIRouter(prefix="/api")

Store = Annotated[EventStore, Depends(get_store)]
SettingsDep = Annotated[Settings, Depends(get_app_settings)]
ClockDep = Annotated[Clock, Depends(get_clock)]

# Longest ?group= accepted: a group is named by its record's AT URI.
MAX_GROUP_URI_LENGTH = 1000
TAG_SEPARATOR = ","


# Query-string limits, so a single request cannot ask for unbounded work.
MAX_TAG_PARAMS = 32
MAX_TAGS_PARAMS = 400
MAX_SEARCH_TEXT_LENGTH = 200
MAX_BBOX_LENGTH = 100
MAX_CURSOR_LENGTH = 1000


def _visible_cutoff(now: datetime, settings: Settings) -> datetime:
    """
    The moment before which ended events are hidden from listings.

    :param now: the current time.
    :param settings: supplies expiry_grace_seconds, how long an event stays
        visible after it ends.

    :returns: now minus the grace period.
    """

    return now - timedelta(seconds=settings.expiry_grace_seconds)


def _merge_tags(tag: list[str], tags: list[str]) -> list[str]:
    """
    Combine repeated ?tag= values with comma-separated ?tags= values.

    :param tag: every ?tag= value, e.g. ["food", "free"].
    :param tags: every ?tags= value, e.g. ["music,art"].

    :returns: all the tags in one list.
    """

    merged = list(tag)
    for tags_value in tags:
        merged.extend(
            part.strip()
            for part in tags_value.split(TAG_SEPARATOR)
            if part.strip()
        )
    return merged


def _parse_bbox(bbox: str | None) -> BoundingBox | None:
    """
    Parse the ?bbox= (map area) parameter.

    :param bbox: "west,south,east,north" in degrees, or None.
    :returns: the bounding box, or None when the parameter is absent.
    :raises HTTPException: 422 when bbox is malformed.
    """
    if bbox is None:
        return None
    try:
        return BoundingBox.from_param(bbox)
    except ValueError as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(error),
        ) from error


class EventListParameters(BaseModel):
    """
    The query string of GET /api/events, with a limit on each value so a
    single request cannot ask for unbounded work.

    :ivar tag: ?tag=, repeatable; an event matching any tag is listed.
    :ivar tags: ?tags=, comma-separated tags (same meaning as tag).
    :ivar group: ?group=, only events of this group (the group record's AT
        URI, as /api/groups lists it).
    :ivar search_text: ?q=, text to find in the name, description, place
        name or address.
    :ivar before: ?before=, only events that start before this time.
    :ivar after: ?after=, only events that end after this time (default:
        now, minus the grace period).
    :ivar bbox: ?bbox=, only events inside this map area.
    :ivar sort: ?sort=, "soonest" (by start time) or "newest" (by the
        record's createdAt, newest first).
    :ivar limit: ?limit=, the page size.
    :ivar cursor: ?cursor=, the cursor of the previous page.
    """

    model_config = {"extra": "ignore", "populate_by_name": True}

    tag: list[str] = Field(default_factory=list, max_length=MAX_TAG_PARAMS)
    tags: list[str] = Field(default_factory=list, max_length=MAX_TAGS_PARAMS)
    group: str | None = Field(default=None, max_length=MAX_GROUP_URI_LENGTH)
    search_text: str | None = Field(
        default=None, alias="q", max_length=MAX_SEARCH_TEXT_LENGTH
    )
    before: datetime | None = None
    after: datetime | None = None
    bbox: str | None = Field(default=None, max_length=MAX_BBOX_LENGTH)
    sort: SortOrder = "soonest"
    limit: int = Field(default=DEFAULT_PAGE_SIZE, ge=1, le=MAX_PAGE_SIZE)
    cursor: str | None = Field(default=None, max_length=MAX_CURSOR_LENGTH)


def _event_query(
    parameters: EventListParameters, now: datetime, settings: Settings
) -> EventQuery:
    """
    Turn the query string into the store's query.

    :param parameters: the validated query string.
    :param now: the current time.
    :param settings: supplies the grace period for the default ?after=.
    :returns: the query for EventStore.query_events.
    :raises HTTPException: 422 for a bad bbox.
    """
    return EventQuery(
        tags=_merge_tags(parameters.tag, parameters.tags),
        group=parameters.group or None,
        text=parameters.search_text or None,
        starts_before=parameters.before,
        ends_after=parameters.after or _visible_cutoff(now, settings),
        bbox=_parse_bbox(parameters.bbox),
        sort=parameters.sort,
        limit=parameters.limit,
        cursor=parameters.cursor or None,
    )


@router.get("/events")
def list_events(
    request: Request,
    store: Store,
    settings: SettingsDep,
    clock: ClockDep,
    parameters: Annotated[EventListParameters, Query()],
) -> Response:
    """
    List current events matching the filters, one page at a time.

    :param request: the incoming HTTP request (for its If-None-Match
        header).
    :param store: the event index.
    :param settings: the validated backend settings.
    :param clock: returns the current time.
    :param parameters: the filters, sort order and paging (see
        EventListParameters).
    :returns: {"events": [...], "cursor": ...} with an ETag.
    :raises HTTPException: 422 for a bad bbox, 400 for a bad cursor.
    """
    now = clock()
    query = _event_query(parameters, now, settings)
    try:
        page = store.query_events(query, now)
    except ValueError as error:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="invalid cursor"
        ) from error
    payload = {
        "events": [event_view(event, now) for event in page.events],
        "cursor": page.cursor,
    }
    return cached_json_response(request, payload)


@router.get("/event")
def get_event(
    uri: str, request: Request, store: Store, clock: ClockDep
) -> Response:
    """
    Return one event with its announcements.

    :param uri: ?uri=, the event's id (its AT URI).
    :param request: the incoming HTTP request (for its If-None-Match
        header).
    :param store: the event index.
    :param clock: returns the current time (decides the event's status).
    :returns: the event's JSON view, with an ETag.
    :raises HTTPException: 404 when no event has this URI.
    """
    event = store.get_event(uri)
    if event is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="event not found"
        )
    view = event_view(event, clock())
    view["updates"] = [
        update_view(update) for update in store.list_updates(uri)
    ]
    return cached_json_response(request, view)


@router.get("/tags")
def list_tags(
    request: Request, store: Store, settings: SettingsDep, clock: ClockDep
) -> Response:
    """
    Return every tag on a visible event, with how many events use it.

    :param request: the incoming HTTP request (for its If-None-Match
        header).
    :param store: the event index.
    :param settings: the validated backend settings.
    :param clock: returns the current time.
    :returns: [{"value": tag, "count": n}, ...], with an ETag.
    """
    cutoff = _visible_cutoff(clock(), settings)
    counts = store.list_tags(cutoff)
    return cached_json_response(
        request, [count.model_dump(exclude_none=True) for count in counts]
    )


@router.get("/groups")
def list_groups(
    request: Request, store: Store, settings: SettingsDep, clock: ClockDep
) -> Response:
    """
    Return every group hosting a visible event, with event counts.

    :param request: the incoming HTTP request (for its If-None-Match
        header).
    :param store: the event index.
    :param settings: the validated backend settings.
    :param clock: returns the current time.
    :returns: [{"value": group record AT URI, "count": n, "label": name to
        show}, ...], with an ETag.
    """
    cutoff = _visible_cutoff(clock(), settings)
    counts = store.list_groups(cutoff)
    return cached_json_response(
        request, [count.model_dump() for count in counts]
    )
