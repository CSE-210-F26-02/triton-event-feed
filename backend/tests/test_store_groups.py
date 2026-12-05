"""
Tests for the GroupIndex role on SQLite (store/sqlite/groups.py), and for
group names in the per-group event counts (SqliteEventIndex.list_groups).
"""

from datetime import timedelta

from models import GroupRecord
from store.sqlite.groups import SqliteGroupIndex
from tests.conftest import group_ref

OTHER_DID = "did:plc:other"


def test_a_new_group_is_created_and_can_be_read_back(store, make_group):
    group = make_group(author_handle="acm.bsky.social")
    assert store.upsert_group(group) == "created"
    assert store.get_group(group.uri) == group


def test_the_same_group_again_is_unchanged(store, make_group):
    store.upsert_group(make_group())
    assert store.upsert_group(make_group()) == "unchanged"


def test_an_edited_group_is_updated_and_keeps_its_first_indexed_time(
    store, make_group, now
):
    store.upsert_group(make_group())
    later = now + timedelta(hours=1)
    renamed = make_group(
        name="ACM", cid="bafyrenamed", indexed_at=later, updated_at=later
    )
    assert store.upsert_group(renamed) == "updated"
    stored = store.get_group(renamed.uri)
    assert stored is not None
    assert stored.record.name == "ACM"
    assert stored.indexed_at == now
    assert stored.updated_at == later


def test_an_unknown_group_is_none(store):
    assert store.get_group(group_ref("missing").uri) is None


def test_delete_group_reports_whether_it_existed(store, make_group):
    group = make_group()
    store.upsert_group(group)
    assert store.delete_group(group.uri) is True
    assert store.get_group(group.uri) is None
    assert store.delete_group(group.uri) is False


def test_group_records_are_listed_by_name_and_by_author(store, make_group):
    store.upsert_group(make_group("zeta", name="Zeta Club"))
    store.upsert_group(make_group("alpha", name="Alpha Club"))
    store.upsert_group(make_group("mine", name="Beta Club", did=OTHER_DID))
    all_names = [group.record.name for group in store.list_group_records()]
    assert all_names == ["Alpha Club", "Beta Club", "Zeta Club"]
    others = store.list_group_records(author_did=OTHER_DID)
    assert [group.record.name for group in others] == ["Beta Club"]
    assert store.list_group_records(author_did="did:plc:nobody") == []


def test_group_names_returns_only_the_indexed_groups(store, make_group):
    store.upsert_group(make_group("acm", name="ACM at UCSD"))
    acm_uri = group_ref("acm").uri
    missing_uri = group_ref("missing").uri
    assert store.group_names([acm_uri, missing_uri, acm_uri]) == {
        acm_uri: "ACM at UCSD"
    }
    assert store.group_names([]) == {}


def test_group_counts_are_labelled_with_the_group_name(
    store, make_event, make_group, now
):
    store.upsert_group(make_group("acm", name="ACM at UCSD"))
    store.upsert_event(make_event("e1", group="acm"))
    store.upsert_event(make_event("e2", group="acm"))
    store.upsert_event(make_event("e3", group="unindexed"))
    counts = {count.value: count for count in store.list_groups(now)}
    assert counts[group_ref("acm").uri].label == "ACM at UCSD"
    assert counts[group_ref("acm").uri].count == 2
    # A group whose record is not indexed falls back to its record key.
    assert counts[group_ref("unindexed").uri].label == "unindexed"


def test_the_group_role_works_on_its_own_database(store, make_group):
    group_index = SqliteGroupIndex(store.database)
    group = make_group()
    assert group_index.upsert_group(group) == "created"
    assert store.get_group(group.uri) is not None


def test_a_stored_group_keeps_its_trimmed_record(store, make_group, now):
    record = GroupRecord.model_validate(
        {"name": "  Hikers ", "description": " Trails ", "createdAt": now}
    )
    group = make_group().model_copy(update={"record": record})
    store.upsert_group(group)
    stored = store.get_group(group.uri)
    assert stored is not None
    assert (stored.record.name, stored.record.description) == (
        "Hikers",
        "Trails",
    )
