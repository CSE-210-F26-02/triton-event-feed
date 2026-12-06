"""
Tests for the group routes (api/groups.py: GET /api/groups/records and
GET /api/group) and for the group names the event routes add
(api/events.py: GET /api/events and GET /api/event).
"""

from api.views import GroupView
from models import MAX_PAGE_SIZE
from tests.conftest import group_ref

OTHER_DID = "did:plc:other"


def test_group_records_lists_every_group_with_its_event_count(
    client, store, make_event, make_group
):
    store.upsert_group(make_group("acm", name="ACM at UCSD"))
    store.upsert_group(make_group("hikers", name="Hikers", did=OTHER_DID))
    store.upsert_event(make_event("e1", group="acm"))
    store.upsert_event(make_event("e2", group="acm"))
    response = client.get("/api/groups/records")
    assert response.status_code == 200
    groups = response.json()
    assert [group["name"] for group in groups] == ["ACM at UCSD", "Hikers"]
    assert [group["eventCount"] for group in groups] == [2, 0]
    for group in groups:
        GroupView.model_validate(group)


def test_group_records_can_list_only_one_authors_groups(
    client, store, make_group
):
    store.upsert_group(make_group("acm"))
    store.upsert_group(make_group("hikers", name="Hikers", did=OTHER_DID))
    response = client.get("/api/groups/records", params={"author": OTHER_DID})
    assert [group["uri"] for group in response.json()] == [
        group_ref("hikers", OTHER_DID).uri
    ]


def test_group_records_are_capped_at_one_page(client, store, make_group):
    for index in range(MAX_PAGE_SIZE + 1):
        store.upsert_group(
            make_group(f"g{index:03}", name=f"Group {index:03}")
        )
    everything = client.get("/api/groups/records").json()
    assert len(everything) == MAX_PAGE_SIZE
    assert everything[0]["name"] == "Group 000"
    first_two = client.get("/api/groups/records", params={"limit": 2}).json()
    assert [group["name"] for group in first_two] == ["Group 000", "Group 001"]
    too_many = {"limit": MAX_PAGE_SIZE + 1}
    assert (
        client.get("/api/groups/records", params=too_many).status_code == 422
    )


def test_ended_events_do_not_count_towards_a_group(
    client, store, make_event, make_group
):
    store.upsert_group(make_group("acm"))
    store.upsert_event(
        make_event("past", group="acm", start_in_hours=-48, end_in_hours=-47)
    )
    [group] = client.get("/api/groups/records").json()
    assert group["eventCount"] == 0


def test_get_group_returns_its_view(client, store, make_event, make_group):
    store.upsert_group(
        make_group(
            "acm",
            name="ACM at UCSD",
            description="Computing club.",
            author_handle="acm.bsky.social",
        )
    )
    store.upsert_event(make_event("e1", group="acm"))
    response = client.get("/api/group", params={"uri": group_ref("acm").uri})
    assert response.status_code == 200
    group = response.json()
    assert group["name"] == "ACM at UCSD"
    assert group["description"] == "Computing club."
    assert group["authorHandle"] == "acm.bsky.social"
    assert group["eventCount"] == 1
    GroupView.model_validate(group)


def test_get_group_answers_404_for_an_unknown_group_and_422_without_uri(
    client,
):
    unknown = client.get("/api/group", params={"uri": group_ref("nope").uri})
    assert unknown.status_code == 404
    assert client.get("/api/group").status_code == 422


def test_get_group_is_cached_with_an_etag(client, store, make_group):
    store.upsert_group(make_group("acm"))
    parameters = {"uri": group_ref("acm").uri}
    etag = client.get("/api/group", params=parameters).headers["ETag"]
    cached = client.get(
        "/api/group", params=parameters, headers={"If-None-Match": etag}
    )
    assert cached.status_code == 304


def test_events_carry_their_group_name(client, store, make_event, make_group):
    store.upsert_group(make_group("acm", name="ACM at UCSD"))
    store.upsert_event(make_event("e1", group="acm"))
    store.upsert_event(make_event("e2", group="unindexed"))
    store.upsert_event(make_event("e3"))
    events = client.get("/api/events").json()["events"]
    names = {event["uri"].rsplit("/", 1)[-1]: event for event in events}
    assert names["e1"]["groupName"] == "ACM at UCSD"
    assert names["e2"]["groupName"] is None
    assert names["e3"]["groupName"] is None
    # The record's own group link is kept as the lexicon spells it.
    assert names["e1"]["group"]["uri"] == group_ref("acm").uri


def test_one_event_carries_its_group_name(
    client, store, make_event, make_group
):
    store.upsert_group(make_group("acm", name="ACM at UCSD"))
    event = make_event("e1", group="acm")
    store.upsert_event(event)
    view = client.get("/api/event", params={"uri": event.uri}).json()
    assert view["groupName"] == "ACM at UCSD"


def test_group_counts_show_the_group_name(
    client, store, make_event, make_group
):
    store.upsert_group(make_group("acm", name="ACM at UCSD"))
    store.upsert_event(make_event("e1", group="acm"))
    assert client.get("/api/groups").json() == [
        {"value": group_ref("acm").uri, "count": 1, "label": "ACM at UCSD"}
    ]
