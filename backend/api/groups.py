"""
GET /api/groups/records and GET /api/group: the indexed group records
(named collections of events, such as a campus club; #17), as cached JSON.

GET /api/groups (in api/events.py) counts the visible events per group for
the filter bar; these routes describe the groups themselves, for the compose
form's group choice and the group page. Each answers with
utils/http_cache.cached_json_response (an ETag, or 304).
"""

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

from api.deps import get_app_settings, get_clock, get_store
from api.events import MAX_GROUP_URI_LENGTH
from api.views import GroupView, group_view
from atproto_ids import MAX_DID_LENGTH
from config import Settings
from domain.event_lifecycle import visible_cutoff
from models import MAX_PAGE_SIZE
from store.base import EventStore
from utils.clock import Clock
from utils.http_cache import (
    NOT_MODIFIED_OPENAPI_RESPONSES,
    cached_json_response,
)

router = APIRouter(prefix="/api")

Store = Annotated[EventStore, Depends(get_store)]
SettingsDep = Annotated[Settings, Depends(get_app_settings)]
ClockDep = Annotated[Clock, Depends(get_clock)]

GROUP_NOT_FOUND_DETAIL = "group not found"


def visible_event_counts(
    store: EventStore, settings: Settings, clock: Clock
) -> dict[str, int]:
    """
    How many visible events each group has, by the group's AT URI.

    :param store: the event index.
    :param settings: supplies the grace period after an event ends.
    :param clock: returns the current time.
    :returns: event count by group AT URI (groups without visible events
        are absent).
    """
    cutoff = visible_cutoff(clock(), settings.expiry_grace_seconds)
    return {count.value: count.count for count in store.list_groups(cutoff)}


@router.get(
    "/groups/records",
    response_model=list[GroupView],
    responses=NOT_MODIFIED_OPENAPI_RESPONSES,
)
def list_group_records(
    request: Request,
    store: Store,
    settings: SettingsDep,
    clock: ClockDep,
    author: Annotated[str | None, Query(max_length=MAX_DID_LENGTH)] = None,
    limit: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = MAX_PAGE_SIZE,
) -> Response:
    """
    Return the indexed groups, optionally only one account's (the compose
    form offers the user's own groups: only those can hold their events).
    At most `limit` groups are returned (MAX_PAGE_SIZE at most), so a single
    request cannot ask for unbounded work however many groups are indexed.

    :param request: the incoming HTTP request (for its If-None-Match
        header).
    :param store: the event index.
    :param settings: the validated backend settings.
    :param clock: returns the current time.
    :param author: ?author=, only groups created by this account (DID).
    :param limit: ?limit=, the most groups to return.
    :returns: [GroupView, ...] ordered by name, with an ETag.
    """
    counts = visible_event_counts(store, settings, clock)
    groups = store.list_group_records(author_did=author or None, limit=limit)
    return cached_json_response(
        request,
        [group_view(group, counts.get(group.uri, 0)) for group in groups],
    )


@router.get(
    "/group",
    response_model=GroupView,
    responses=NOT_MODIFIED_OPENAPI_RESPONSES,
)
def get_group(
    uri: Annotated[str, Query(max_length=MAX_GROUP_URI_LENGTH)],
    request: Request,
    store: Store,
    settings: SettingsDep,
    clock: ClockDep,
) -> Response:
    """
    Return one group, with how many visible events belong to it.

    :param uri: ?uri=, the group record's AT URI.
    :param request: the incoming HTTP request (for its If-None-Match
        header).
    :param store: the event index.
    :param settings: the validated backend settings.
    :param clock: returns the current time.
    :returns: the group's JSON view (GroupView), with an ETag.
    :raises HTTPException: 404 when no group has this URI (422, from
        FastAPI, when the URI is missing or too long).
    """
    group = store.get_group(uri)
    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=GROUP_NOT_FOUND_DETAIL,
        )
    counts = visible_event_counts(store, settings, clock)
    return cached_json_response(
        request, group_view(group, counts.get(group.uri, 0))
    )
