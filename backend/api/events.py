"""
GET /api/events, /api/event, /api/tags and /api/groups (cached JSON).

Each route answers with utils/http_cache.cached_json_response (an ETag, or
304) and names its JSON's shape with response_model= (models in
api/views.py and models.Count), which documents it in /docs without
re-encoding the response.
"""

from datetime import datetime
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
from api.views import EventDetailView, EventPage, event_view, update_view
from config import Settings
from domain.event_lifecycle import visible_cutoff
from models import (
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    BoundingBox,
    Count,
    EventQuery,
    IndexedEvent,
    SortOrder,
)
from store.base import EventStore, InvalidCursorError
from utils.clock import Clock
from utils.http_cache import (
    NOT_MODIFIED_OPENAPI_RESPONSES,
    cached_json_response,
)

router = APIRouter(prefix="/api")

Store = Annotated[EventStore, Depends(get_store)]
SettingsDep = Annotated[Settings, Depends(get_app_settings)]
ClockDep = Annotated[Clock, Depends(get_clock)]

# Longest record id accepted in ?group= or ?uri=: a group is named by its
# record's AT URI, an event by its AT URI (or its ical://<feed>/<uid> id).
MAX_RECORD_URI_LENGTH = 1000
MAX_GROUP_URI_LENGTH = MAX_RECORD_URI_LENGTH
MAX_EVENT_URI_LENGTH = MAX_RECORD_URI_LENGTH
TAG_SEPARATOR = ","

# ?bbox= is "west,south,east,north": four numbers, comma-separated.
BBOX_SEPARATOR = ","
BBOX_PART_COUNT = 4

# Query-string limits, so a single request cannot ask for unbounded work.
MAX_TAG_PARAMS = 32
MAX_TAGS_PARAMS = 400
MAX_SEARCH_TEXT_LENGTH = 200
MAX_BBOX_LENGTH = 100
MAX_CURSOR_LENGTH = 1000

INVALID_CURSOR_DETAIL = "invalid cursor"
EVENT_NOT_FOUND_DETAIL = "event not found"
# The key GET /api/event adds to the event's view for its announcements.
UPDATES_KEY = "updates"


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


def parse_bounding_box(bbox_parameter: str) -> BoundingBox:
    """
    Parse a "west,south,east,north" ?bbox= value; BoundingBox itself checks
    that the numbers are finite and in range.

    :param bbox_parameter: e.g. "-117.25,32.87,-117.22,32.89".
    :returns: the bounding box.
    :raises ValueError: when there are not four numbers, or they are out of
        range.
    """
    parts = [part.strip() for part in bbox_parameter.split(BBOX_SEPARATOR)]
    if len(parts) != BBOX_PART_COUNT:
        raise ValueError("bbox must be 'west,south,east,north'")
    try:
        west, south, east, north = (float(part) for part in parts)
    except ValueError as error:
        raise ValueError("bbox values must be numbers") from error
    return BoundingBox(west=west, south=south, east=east, north=north)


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
        return parse_bounding_box(bbox)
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


def event_views(
    store: EventStore, events: list[IndexedEvent], now: datetime
) -> list[dict[str, object]]:
    """
    The JSON views of several events, each with its group's name, looked up
    for all of them in one query.

    :param store: the index, for the group names.
    :param events: the events to serialise.
    :param now: the current time (decides each event's status).
    :returns: one EventView dictionary per event, in the same order.
    """
    group_uris = [
        event.record.group.uri for event in events if event.record.group
    ]
    names_by_group_uri = store.group_names(group_uris)
    return [
        event_view(
            event,
            now,
            names_by_group_uri.get(event.record.group.uri)
            if event.record.group
            else None,
        )
        for event in events
    ]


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
        ends_after=parameters.after
        or visible_cutoff(now, settings.expiry_grace_seconds),
        bbox=_parse_bbox(parameters.bbox),
        sort=parameters.sort,
        limit=parameters.limit,
        cursor=parameters.cursor or None,
    )


@router.get(
    "/events",
    response_model=EventPage,
    responses=NOT_MODIFIED_OPENAPI_RESPONSES,
)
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
    :returns: {"events": [...], "cursor": ...} (EventPage) with an ETag.
    :raises HTTPException: 422 for a bad bbox, 400 for a bad cursor.
    """
    now = clock()
    query = _event_query(parameters, now, settings)
    try:
        page = store.query_events(query, now)
    except InvalidCursorError as error:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=INVALID_CURSOR_DETAIL,
        ) from error
    payload = {
        "events": event_views(store, page.events, now),
        "cursor": page.cursor,
    }
    return cached_json_response(request, payload)


@router.get(
    "/event",
    response_model=EventDetailView,
    responses=NOT_MODIFIED_OPENAPI_RESPONSES,
)
def get_event(
    uri: Annotated[str, Query(max_length=MAX_EVENT_URI_LENGTH)],
    request: Request,
    store: Store,
    clock: ClockDep,
) -> Response:
    """
    Return one event with its announcements.

    :param uri: ?uri=, the event's id (its AT URI).
    :param request: the incoming HTTP request (for its If-None-Match
        header).
    :param store: the event index.
    :param clock: returns the current time (decides the event's status).
    :returns: the event's JSON view (EventDetailView), with an ETag.
    :raises HTTPException: 404 when no event has this URI (422, from
        FastAPI, when the URI is missing or too long).
    """
    event = store.get_event(uri)
    if event is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=EVENT_NOT_FOUND_DETAIL,
        )
    [view] = event_views(store, [event], clock())
    view[UPDATES_KEY] = [
        update_view(update) for update in store.list_updates(uri)
    ]
    return cached_json_response(request, view)


@router.get(
    "/tags",
    response_model=list[Count],
    responses=NOT_MODIFIED_OPENAPI_RESPONSES,
)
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
    cutoff = visible_cutoff(clock(), settings.expiry_grace_seconds)
    counts = store.list_tags(cutoff)
    return cached_json_response(
        request, [count.model_dump(exclude_none=True) for count in counts]
    )


@router.get(
    "/groups",
    response_model=list[Count],
    responses=NOT_MODIFIED_OPENAPI_RESPONSES,
)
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
    cutoff = visible_cutoff(clock(), settings.expiry_grace_seconds)
    counts = store.list_groups(cutoff)
    return cached_json_response(
        request, [count.model_dump() for count in counts]
    )
