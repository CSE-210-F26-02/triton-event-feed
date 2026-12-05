"""
Sample UCSD campus events, and the groups they belong to, for local
development.

Each sample is stored as if a campus account had published it on the AT
Protocol network: it gets a made-up author account id (DID, e.g.
"did:plc:seedtritonfood"), username (handle) and record address (AT URI).
See docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md.

Run from the backend/ folder: python seed.py
"""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta

from atproto_ids import EVENT_NSID, GROUP_NSID, build_at_uri
from config import load_settings_from_environment
from lexicon.event import parse_event
from lexicon.group import parse_group
from models import IndexedEvent, IndexedGroup
from store.base import EventStore

PLACES: dict[str, tuple[str, str, str]] = {
    "price": ("Price Center", "32.8797", "-117.2362"),
    "geisel": ("Geisel Library", "32.8812", "-117.2375"),
    "rimac": ("RIMAC Arena", "32.8853", "-117.2401"),
    "libwalk": ("Library Walk", "32.8795", "-117.2373"),
    "warren": ("Warren Mall", "32.8818", "-117.2343"),
    "sungod": ("Sun God Lawn", "32.8785", "-117.2394"),
    "cse": ("CSE Building", "32.8818", "-117.2335"),
    "revelle": ("Revelle Plaza", "32.8747", "-117.2409"),
    "mandeville": ("Mandeville Auditorium", "32.8780", "-117.2400"),
    "ovt": ("Ocean View Terrace", "32.8833", "-117.2427"),
    "pier": ("Scripps Pier", "32.8665", "-117.2546"),
}

SEED_ADDRESS = "9500 Gilman Dr, La Jolla, CA"
# Real version fingerprints (CIDs) start with "bafyrei"; fake ones reuse it.
SEED_CID_PREFIX = "bafyreiseed"
# A well-formed CID for the sample groups' records (the event lexicon
# requires a real CID in a strongRef; the same value as fixtures/event/).
SEED_GROUP_CID = "bafyreihooyosut5ztb3xty23uwoyij5ovnqr5qldanntxmah33quatfwoy"
# Characters a group's name loses when it becomes its record key.
_NOT_RECORD_KEY_CHARACTERS = re.compile(r"[^a-z0-9]+")

# (record key, author DID, author handle, name, description, place, start
#  offset in hours, duration in hours, tags, group)
type SeedRow = tuple[
    str, str, str, str, str, str, float, float, list[str], str | None
]
SEED: list[SeedRow] = [
    (
        "seed01",
        "did:plc:seedtritonfood",
        "tritonfood.bsky.social",
        "Free Pancake Breakfast",
        "Finals fuel! Pancakes and coffee while supplies last.",
        "price",
        -1.0,
        3.0,
        ["food", "free", "social"],
        "Triton Food Collective",
    ),
    (
        "seed02",
        "did:plc:seedgeiselstudy",
        "geisel.bsky.social",
        "Late Night Study Jam",
        "Quiet floors stay open late, with snacks on the 2nd floor.",
        "geisel",
        -2.5,
        3.0,
        ["study", "free", "food"],
        "Geisel Library",
    ),
    (
        "seed03",
        "did:plc:seedtritonclub",
        "tritonclub.bsky.social",
        "Library Walk Club Fair",
        "Meet 100+ student orgs and find your people.",
        "libwalk",
        4.0,
        3.0,
        ["social", "free"],
        "Associated Students",
    ),
    (
        "seed04",
        "did:plc:seedacmucsd",
        "acmucsd.bsky.social",
        "Intro to Rust Workshop",
        "Hands-on workshop, bring a laptop. No experience required.",
        "cse",
        26.0,
        2.0,
        ["tech", "free"],
        "ACM at UCSD",
    ),
    (
        "seed05",
        "did:plc:seedcareer",
        "ucsdcareers.bsky.social",
        "Engineering Career Fair",
        "Recruiters from 60 companies. Bring copies of your resume.",
        "price",
        28.0,
        4.0,
        ["career", "tech"],
        "Career Center",
    ),
    (
        "seed06",
        "did:plc:seedtritonsports",
        "tritons.bsky.social",
        "Tritons vs. Anteaters",
        "Men's basketball rivalry game. Wear blue and gold!",
        "rimac",
        50.0,
        2.5,
        ["sports", "social"],
        "UCSD Athletics",
    ),
    (
        "seed07",
        "did:plc:seedksdt",
        "ksdt.bsky.social",
        "Sun God Lawn Acoustic Sessions",
        "Student bands play acoustic sets at sunset. Blankets welcome.",
        "sungod",
        74.0,
        3.0,
        ["music", "free", "social"],
        "KSDT Radio",
    ),
    (
        "seed08",
        "did:plc:seedwarren",
        "warrencollege.bsky.social",
        "Warren Mall Food Truck Night",
        "Five food trucks, live DJ, and lawn games.",
        "warren",
        98.0,
        3.0,
        ["food", "music", "social"],
        "Warren College Council",
    ),
    (
        "seed09",
        "did:plc:seedtritonclub",
        "tritonclub.bsky.social",
        "Revelle Plaza Open Mic",
        "Poetry, comedy, music: sign up at the table.",
        "revelle",
        122.0,
        2.0,
        ["music", "social", "free"],
        "Associated Students",
    ),
    (
        "seed10",
        "did:plc:seedmandeville",
        "ucsdarts.bsky.social",
        "Winter Orchestra Concert",
        "La Jolla Symphony performs works by Dvorak and Price.",
        "mandeville",
        146.0,
        2.0,
        ["music", "arts"],
        "Department of Music",
    ),
    (
        "seed11",
        "did:plc:seedrecreation",
        "ucsdrec.bsky.social",
        "Sunrise Surf Session",
        "Beginner surf lesson; boards and wetsuits provided.",
        "pier",
        151.0,
        2.0,
        ["sports", "outdoors"],
        "UCSD Recreation",
    ),
    (
        "seed12",
        "did:plc:seedacmucsd",
        "acmucsd.bsky.social",
        "Hack Night at OVT",
        "Build anything. Pizza at 8pm, demos at 11pm.",
        "ovt",
        160.0,
        5.0,
        ["tech", "food", "free"],
        "ACM at UCSD",
    ),
]


def _group_ref(group_name: str, owner_did: str) -> dict[str, str]:
    """
    The strongRef to a sample group's record, owned by the event's author.

    The record key is made readable from the name ("ACM at UCSD" ->
    "acm-at-ucsd"); seed_groups stores the group record it points at.

    :param group_name: the group's name.
    :param owner_did: the account whose group record it is.
    :returns: {"uri": ..., "cid": ...}.
    """
    record_key = _NOT_RECORD_KEY_CHARACTERS.sub("-", group_name.lower())
    return {
        "uri": build_at_uri(owner_did, GROUP_NSID, record_key.strip("-")),
        "cid": SEED_GROUP_CID,
    }


def _datetime_json(moment: datetime) -> str:
    """
    Format a time the way AT Protocol records write it.

    :param moment: an aware datetime.
    :returns: e.g. "2026-12-01T18:00:00Z".
    """
    return moment.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _seed_event(row: SeedRow, now: datetime) -> IndexedEvent:
    """
    Build one sample event from a SEED row, timed relative to now.

    :param row: one entry of SEED.
    :param now: the moment the start offsets are measured from.
    :returns: The sample event, ready to upsert.
    """
    rkey, did, handle, name, description, place = row[:6]
    start_hours, duration_hours, tags, group = row[6:]
    location_name, lat, lng = PLACES[place]
    starts = now + timedelta(hours=start_hours)
    record_json: dict[str, object] = {
        "$type": EVENT_NSID,
        "name": name,
        "description": description,
        "startsAt": _datetime_json(starts),
        "endsAt": _datetime_json(starts + timedelta(hours=duration_hours)),
        "location": {
            "lat": lat,
            "lng": lng,
            "name": location_name,
            "address": SEED_ADDRESS,
        },
        "tags": tags,
        "createdAt": _datetime_json(now),
    }
    if group:
        record_json["group"] = _group_ref(group, did)
    record = parse_event(record_json)
    return IndexedEvent(
        uri=build_at_uri(did, EVENT_NSID, rkey),
        cid=f"{SEED_CID_PREFIX}{rkey}",
        author_did=did,
        author_handle=handle,
        source="atproto",
        record=record,
        indexed_at=now,
        updated_at=now,
    )


def _seed_group(
    group_name: str, owner_did: str, owner_handle: str, now: datetime
) -> IndexedGroup:
    """
    Build the group record a sample event's group points at.

    :param group_name: the group's name, e.g. "ACM at UCSD".
    :param owner_did: the account that created the group (the events'
        author, as only a group's creator may add events to it).
    :param owner_handle: that account's username.
    :param now: when the group was created and indexed.
    :returns: the sample group, ready to upsert.
    """
    record = parse_group(
        {
            "$type": GROUP_NSID,
            "name": group_name,
            "createdAt": _datetime_json(now),
        }
    )
    return IndexedGroup(
        uri=_group_ref(group_name, owner_did)["uri"],
        cid=SEED_GROUP_CID,
        author_did=owner_did,
        author_handle=owner_handle,
        record=record,
        indexed_at=now,
        updated_at=now,
    )


def seed_groups(now: datetime) -> list[IndexedGroup]:
    """
    Build every group a sample event belongs to, once each.

    :param now: when the groups were created and indexed.
    :returns: the sample groups, in the order SEED first names them.
    """
    groups_by_uri: dict[str, IndexedGroup] = {}
    for row in SEED:
        did, handle = row[1], row[2]
        group_name = row[9]
        if group_name:
            group = _seed_group(group_name, did, handle, now)
            groups_by_uri.setdefault(group.uri, group)
    return list(groups_by_uri.values())


def seed_events(now: datetime) -> list[IndexedEvent]:
    """
    Build every sample event, timed relative to now.

    :param now: the moment the start offsets are measured from.
    :returns: the sample events.
    """
    return [_seed_event(row, now) for row in SEED]


def seed(store: EventStore, now: datetime) -> int:
    """
    Upsert the sample groups and events.

    :param store: the event index to fill.
    :param now: the moment the start offsets are measured from.
    :returns: how many events were created or changed.
    """
    for group in seed_groups(now):
        store.upsert_group(group)
    return sum(
        store.upsert_event(event) != "unchanged" for event in seed_events(now)
    )


def main() -> None:
    """
    Seed the database named by DATABASE_PATH (see backend/.env).
    """
    from store.sqlite import SqliteStore

    settings = load_settings_from_environment()
    store = SqliteStore(settings.database_path)
    try:
        written_count = seed(store, datetime.now(UTC))
    finally:
        store.close()
    print(f"seeded {written_count} events into {settings.database_path}")


if __name__ == "__main__":
    main()
