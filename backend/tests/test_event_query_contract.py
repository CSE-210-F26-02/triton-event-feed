"""
Run the shared GET /api/events filtering contract against the real backend.

fixtures/event-query/contract.json lists query strings and the event ids
each one must return, over a fixed set of events and a fixed current time.
The ?mock stand-in runs the same file (frontend/tests/eventQueryMatcher
.test.js); this test proves the backend agrees, so the two cannot drift.
"""

import json
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from atproto_ids import EVENT_NSID, record_key_of
from lexicon.event import parse_event
from models import MAX_PAGE_SIZE, IndexedEvent
from tests.settings_factory import make_test_settings

CONTRACT_PATH = (
    Path(__file__).resolve().parents[2]
    / "fixtures"
    / "event-query"
    / "contract.json"
)
CONTRACT: dict[str, Any] = json.loads(CONTRACT_PATH.read_text())
# The contract's cutoff is `now` itself: no grace period after an event ends.
CONTRACT_GRACE_SECONDS = 0


def contract_event(event_fixture: dict[str, Any]) -> IndexedEvent:
    """
    Index one of the contract's events under its AT URI,
    at://{authorDid}/app.communitymap.event/{id}.

    :param event_fixture: one entry of the contract's "events" list.
    :returns: the indexed event.
    """
    author_did = CONTRACT["authorDid"]
    contract_now = datetime.fromisoformat(CONTRACT["now"])
    return IndexedEvent(
        uri=f"at://{author_did}/{EVENT_NSID}/{event_fixture['id']}",
        cid=None,
        author_did=author_did,
        record=parse_event(event_fixture["record"]),
        indexed_at=contract_now,
        updated_at=contract_now,
    )


@pytest.fixture
def contract_client(app, store, settings) -> TestClient:
    """
    An API client whose clock is the contract's `now`, with no grace
    period, over an index holding exactly the contract's events.

    :param app: the app under test.
    :param store: the test's event index.
    :param settings: the test's settings (replaced to set the grace).
    :returns: the client.
    """
    app.state.clock = lambda: datetime.fromisoformat(CONTRACT["now"])
    app.state.settings = make_test_settings(
        **{
            **settings.model_dump(),
            "expiry_grace_seconds": CONTRACT_GRACE_SECONDS,
        }
    )
    for event_fixture in CONTRACT["events"]:
        store.upsert_event(contract_event(event_fixture))
    return TestClient(app)


def test_the_contract_fits_on_one_page():
    assert len(CONTRACT["events"]) <= MAX_PAGE_SIZE


@pytest.mark.parametrize(
    "case",
    CONTRACT["cases"],
    ids=[case["description"] for case in CONTRACT["cases"]],
)
def test_the_backend_follows_the_event_query_contract(contract_client, case):
    separator = "&" if case["query"] else ""
    response = contract_client.get(
        f"/api/events?{case['query']}{separator}limit={MAX_PAGE_SIZE}"
    )
    if "expectedStatus" in case:
        assert response.status_code == case["expectedStatus"], response.text
        return
    assert response.status_code == 200, response.text
    returned_ids = {
        record_key_of(event["uri"]) for event in response.json()["events"]
    }
    assert returned_ids == set(case["expectedIds"])
