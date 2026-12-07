"""
Integration test: full app wired by main.create_app,
dev commit -> feed -> notification.
"""

import logging
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient

import main
import seed
from api import views
from config import ConfigError
from main import create_app
from models import BoundingBox, EventQuery
from store.sqlite import SqliteStore
from tests.service_auth_fakes import make_test_account
from tests.settings_factory import make_test_settings

EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
BUILT_PAGE_MARKER = "built-frontend-page"


SUBSCRIBER_DID = "did:plc:student"


def commit(operation: str, record: dict | None = None) -> dict:
    """
    Build a Jetstream commit for the event 3kabc of did:plc:host.

    :param operation: "create", "update" or "delete".
    :param record: the record's content (omitted for deletes).
    :returns: the decoded message.
    """
    body: dict[str, object] = {
        "operation": operation,
        "collection": "app.communitymap.event",
        "rkey": "3kabc",
        "cid": operation,
    }
    if record:
        body["record"] = record
    return {
        "did": "did:plc:host",
        "time_us": 1,
        "kind": "commit",
        "commit": body,
    }


RECORD = {
    "$type": "app.communitymap.event",
    "name": "Taco Night",
    "startsAt": "2099-01-01T18:00:00Z",
    "endsAt": "2099-01-01T20:00:00Z",
    "location": {"name": "Price Center", "lat": "32.8797", "lng": "-117.2362"},
    "tags": ["food"],
    "createdAt": "2098-12-01T00:00:00Z",
}


def make_built_frontend(parent):
    """
    Create a minimal built frontend (what `npm run build` emits).

    :param parent: the folder to create dist/ in.
    :returns: the dist/ folder.
    """
    built = parent / "dist"
    (built / "assets").mkdir(parents=True)
    (built / "index.html").write_text(
        f"<html><body>{BUILT_PAGE_MARKER}</body></html>", encoding="utf-8"
    )
    (built / "assets" / "index-abc123.js").write_text("", encoding="utf-8")
    (built / "sw.js").write_text("", encoding="utf-8")
    return built


def subscription_commit(event_uri: str) -> dict:
    """
    Build the Jetstream commit of a student's subscription record.

    :param event_uri: the AT URI of the event the student subscribes to.
    :returns: the decoded message.
    """
    return {
        "did": SUBSCRIBER_DID,
        "time_us": 2,
        "kind": "commit",
        "commit": {
            "operation": "create",
            "collection": "app.communitymap.subscription",
            "rkey": "3ksub",
            "cid": "sub",
            "record": {
                "$type": "app.communitymap.subscription",
                "subject": {"uri": event_uri, "cid": "create"},
                "createdAt": "2026-11-11T00:00:00Z",
            },
        },
    }


def publish_and_find_event(client: TestClient) -> str:
    """
    Index RECORD through the dev route and find it in the feed by its tag.

    :param client: a client of an app with dev mode on.
    :returns: the indexed event's AT URI.
    """
    assert (
        client.post(
            "/api/dev/records", json=commit("create", RECORD)
        ).status_code
        == 200
    )
    events = client.get("/api/events", params={"tag": "food"}).json()["events"]
    assert [event["name"] for event in events] == ["Taco Night"]
    return events[0]["uri"]


def subscribe_then_move_event(client: TestClient, event_uri: str) -> None:
    """
    Deliver the student's subscription, then move the event to Sun God Lawn
    (an update the student should be notified about).

    A student saves a subscription record in their own account; the network
    (here, the dev route) delivers it to the indexer.

    :param client: a client of an app with dev mode on.
    :param event_uri: the AT URI of the event to subscribe to and move.
    """
    assert (
        client.post(
            "/api/dev/records", json=subscription_commit(event_uri)
        ).status_code
        == 200
    )
    moved = {
        **RECORD,
        "location": {
            "name": "Sun God Lawn",
            "lat": "32.8785",
            "lng": "-117.2394",
        },
    }
    client.post("/api/dev/records", json=commit("update", moved))


def read_notifications_as_student(client: TestClient) -> list[dict]:
    """
    Read the student's notifications, checking that a request without a
    service auth token is refused first.

    Only the student may read their notifications: their PDS signs a
    service auth token, checked against their published DID document.

    :param client: a client of an app with dev mode on.
    :returns: the notifications, as JSON.
    """
    student = make_test_account(SUBSCRIBER_DID)
    assert client.post(
        "/api/dev/did-documents", json=student.did_document()
    ).json() == {"did": SUBSCRIBER_DID}
    params = {"subscriberId": SUBSCRIBER_DID}
    assert client.get("/api/notifications", params=params).status_code == 401
    return client.get(
        "/api/notifications",
        params=params,
        headers={"Authorization": f"Bearer {student.service_token()}"},
    ).json()


def test_end_to_end(tmp_path):
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"),
        dev_mode=True,
        frontend_dir=str(make_built_frontend(tmp_path)),
    )
    with TestClient(create_app(settings, background=False)) as client:
        assert client.get("/api/health").json()["ok"] is True
        event_uri = publish_and_find_event(client)
        subscribe_then_move_event(client, event_uri)

        notifications = read_notifications_as_student(client)
        assert notifications[0]["kind"] == "updated"
        assert "Sun God Lawn" in notifications[0]["message"]

        page = client.get("/")  # the built frontend is served
        assert page.status_code == 200
        assert BUILT_PAGE_MARKER in page.text


def test_startup_loads_the_campus_building_lists(tmp_path):
    # Every list in CAMPUS_BUILDINGS_DIR is loaded, so GET /api/places
    # understands "WLH 2005" without asking the map search.
    buildings_folder = tmp_path / "campus_buildings"
    buildings_folder.mkdir()
    (buildings_folder / "ucsd.csv").write_text(
        "code,name,lat,lng\nWLH,Warren Lecture Hall,32.880526,-117.234390\n",
        encoding="utf-8",
    )
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"),
        campus_buildings_dir=str(buildings_folder),
        place_search_bounds=BoundingBox(
            west=-117.25, south=32.86, east=-117.215, north=32.895
        ),
    )
    with TestClient(create_app(settings, background=False)) as client:
        response = client.get("/api/places", params={"q": "WLH 2005"})
    assert [place["name"] for place in response.json()] == [
        "Warren Lecture Hall 2005"
    ]


def test_dev_route_disabled_by_default(tmp_path):
    settings = make_test_settings(database_path=str(tmp_path / "t.db"))
    with TestClient(create_app(settings, background=False)) as client:
        assert (
            client.post(
                "/api/dev/records", json=commit("create", RECORD)
            ).status_code
            == 404
        )


def test_the_deprecated_health_check_route_is_gone(tmp_path):
    # /api/health/check had no caller left (frontend, e2e, Dockerfile, CI
    # all use /api/health), so it was removed.
    settings = make_test_settings(database_path=str(tmp_path / "t.db"))
    app = create_app(settings, background=False)
    with TestClient(app) as client:
        assert client.get("/api/health/check").status_code == 404
        assert client.get("/api/health").json() == {"ok": True}
    paths = app.openapi()["paths"]
    assert "/api/health/check" not in paths
    assert "deprecated" not in paths["/api/health"]["get"]


def test_create_app_refuses_a_record_field_that_overwrites_metadata(
    tmp_path, monkeypatch
):
    # The flat EventView check runs when the app is built, not on import.
    monkeypatch.setattr(
        views, "json_field_names", lambda model, exclude: {"uri", "name"}
    )
    settings = make_test_settings(database_path=str(tmp_path / "t.db"))
    with pytest.raises(TypeError, match="uri"):
        create_app(settings, background=False)


def test_create_app_reads_settings_from_the_environment(tmp_path, monkeypatch):
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"), dev_mode=True
    )
    monkeypatch.setattr(
        main, "load_settings_from_environment", lambda: settings
    )
    with TestClient(main.create_app(background=False)) as client:
        assert client.get("/api/config").json()["devMode"] is True


def test_create_app_raises_on_invalid_environment(monkeypatch):
    def invalid_environment():
        """
        Stand in for load_settings with an invalid environment.

        :raises ConfigError: always.
        """
        raise ConfigError(["IS_PROD is required"])

    monkeypatch.setattr(
        main, "load_settings_from_environment", invalid_environment
    )
    with pytest.raises(ConfigError):
        main.create_app(background=False)


def test_cors_allows_only_configured_origins(tmp_path):
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"),
        is_prod=True,
        cors_allowed_origins=["https://events.example.edu"],
    )
    with TestClient(create_app(settings, background=False)) as client:
        allowed = client.get(
            "/api/health", headers={"Origin": "https://events.example.edu"}
        )
        refused = client.get(
            "/api/health", headers={"Origin": "https://evil.example"}
        )
    assert (
        allowed.headers["access-control-allow-origin"]
        == "https://events.example.edu"
    )
    assert "access-control-allow-origin" not in refused.headers


def test_same_origin_only_refuses_every_cross_origin_caller(tmp_path):
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"),
        is_prod=True,
        cors_allowed_origins=[],
    )
    with TestClient(create_app(settings, background=False)) as client:
        same_origin = client.get("/api/health")
        cross_origin = client.get(
            "/api/health", headers={"Origin": "https://other.example"}
        )
    assert same_origin.json() == {"ok": True}
    assert "access-control-allow-origin" not in cross_origin.headers


def test_built_frontend_files_are_served(tmp_path):
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"),
        frontend_dir=str(make_built_frontend(tmp_path)),
    )
    with TestClient(create_app(settings, background=False)) as client:
        worker = client.get("/sw.js")
        hashed_bundle = client.get("/assets/index-abc123.js")
        assert worker.status_code == 200
        assert hashed_bundle.status_code == 200
        # Hashed build files are kept for a year; the rest is revalidated.
        assert "immutable" in hashed_bundle.headers["cache-control"]
        assert worker.headers["cache-control"] == "no-cache"
        assert client.get("/api/health").json() == {"ok": True}


def test_frontend_source_folder_is_never_served(tmp_path, caplog):
    source = tmp_path / "frontend"
    source.mkdir()
    (source / "package.json").write_text("{}", encoding="utf-8")
    (source / "index.html").write_text("<html></html>", encoding="utf-8")
    (source / ".env").write_text("VITE_SECRET=x", encoding="utf-8")
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"), frontend_dir=str(source)
    )
    with caplog.at_level(logging.ERROR, logger="main"):
        app = create_app(settings, background=False)
    assert "is the frontend source, not a build" in caplog.text
    assert "npm run build" in caplog.text
    with TestClient(app) as client:
        assert client.get("/").status_code == 404
        assert client.get("/.env").status_code == 404
        assert client.get("/package.json").status_code == 404
        assert client.get("/api/health").json() == {"ok": True}


def test_is_frontend_source(tmp_path):
    assert main.is_frontend_source(tmp_path) is False
    (tmp_path / "package.json").write_text("{}", encoding="utf-8")
    assert main.is_frontend_source(tmp_path) is True


def test_missing_frontend_dir_logs_how_to_build(tmp_path, caplog):
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"),
        frontend_dir=str(tmp_path / "no-such-folder"),
    )
    with caplog.at_level(logging.WARNING, logger="main"):
        create_app(settings, background=False)
    assert "not found; serving API only" in caplog.text
    assert "npm run build" in caplog.text


def test_missing_frontend_dir_still_serves_the_api(tmp_path):
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"),
        frontend_dir=str(tmp_path / "no-such-folder"),
    )
    with TestClient(create_app(settings, background=False)) as client:
        assert client.get("/api/health").json() == {"ok": True}
        assert client.get("/").status_code == 404


def test_seed_main_fills_the_configured_database(
    tmp_path, monkeypatch, capsys
):
    database_path = str(tmp_path / "seeded.db")
    settings = make_test_settings(database_path=database_path)
    monkeypatch.setattr(
        seed, "load_settings_from_environment", lambda: settings
    )
    seed.main()
    assert f"seeded 12 events into {database_path}" in capsys.readouterr().out
    store = SqliteStore(database_path)
    try:
        page = store.query_events(
            EventQuery(ends_after=EPOCH, limit=100), datetime.now(UTC)
        )
    finally:
        store.close()
    assert len(page.events) == 12


def test_production_without_site_url_warns_that_oauth_cannot_work(caplog):
    settings = make_test_settings(is_prod=True, cors_allowed_origins=[])
    with caplog.at_level(logging.WARNING):
        assert main.warn_about_missing_site_url(settings) is True
    assert "PRODUCTION_SITE_URL" in caplog.text


def test_site_url_or_development_does_not_warn():
    production = make_test_settings(
        is_prod=True, public_site_url="https://events.example.edu"
    )
    assert main.warn_about_missing_site_url(production) is False
    assert main.warn_about_missing_site_url(make_test_settings()) is False


@pytest.mark.parametrize("dev_mode", [False, True])
def test_handles_and_signing_keys_share_one_did_document_cache(
    tmp_path, dev_mode
):
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"), dev_mode=dev_mode
    )
    app = create_app(settings, background=False)
    with TestClient(app):
        state = app.state
        handle_documents = state.processor.handle_resolver.did_documents
        signing_keys = state.signing_keys
        network_resolver = getattr(
            signing_keys, "network_resolver", signing_keys
        )
        assert network_resolver.did_documents is handle_documents


def test_dev_did_documents_route_is_hidden_outside_dev_mode(tmp_path):
    settings = make_test_settings(database_path=str(tmp_path / "t.db"))
    with TestClient(create_app(settings, background=False)) as client:
        response = client.post(
            "/api/dev/did-documents",
            json=make_test_account().did_document(),
        )
    assert response.status_code == 404


def test_dev_did_documents_route_refuses_a_document_without_a_key(tmp_path):
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"), dev_mode=True
    )
    with TestClient(create_app(settings, background=False)) as client:
        response = client.post(
            "/api/dev/did-documents", json={"id": "did:plc:keyless"}
        )
    assert response.status_code == 400


def test_the_site_publishes_its_did_document_only_in_production(tmp_path):
    site = "https://events.example.edu"
    production = make_test_settings(
        database_path=str(tmp_path / "p.db"),
        is_prod=True,
        cors_allowed_origins=[site],
        public_site_url=site,
        service_did="did:web:events.example.edu",
    )
    with TestClient(create_app(production, background=False)) as client:
        document = client.get("/.well-known/did.json").json()
    assert document["id"] == "did:web:events.example.edu"
    assert document["service"] == [
        {
            "id": "#triton_notifications",
            "type": "TritonEventFeedNotifications",
            "serviceEndpoint": site,
        }
    ]
    development = make_test_settings(database_path=str(tmp_path / "d.db"))
    with TestClient(create_app(development, background=False)) as client:
        assert client.get("/.well-known/did.json").status_code == 404


def fixed_clock() -> datetime:
    """
    A clock that always says the epoch.

    :returns: EPOCH.
    """
    return EPOCH


def recording_job(job_arguments: dict, job_name: str):
    """
    Build a stand-in for a job loop that records how it was called.

    :param job_arguments: where the stand-in records its keyword arguments.
    :param job_name: the key its arguments are recorded under.
    :returns: the stand-in coroutine function.
    """

    async def record_arguments(*positional_arguments, **keyword_arguments):
        """
        Record the keyword arguments, then return at once.

        :param positional_arguments: the store and notifier (ignored).
        :param keyword_arguments: the job's settings values and clock.
        """
        job_arguments[job_name] = keyword_arguments

    return record_arguments


def test_background_jobs_get_settings_values_and_the_app_clock(
    tmp_path, monkeypatch
):
    job_arguments: dict[str, dict[str, object]] = {}
    for attribute_name, job_name in (
        ("run_expiry_loop", "expiry"),
        ("run_ical_loop", "ical"),
    ):
        monkeypatch.setattr(
            main, attribute_name, recording_job(job_arguments, job_name)
        )
    settings = make_test_settings(
        database_path=str(tmp_path / "t.db"),
        ical_feed_urls=["https://calendar.example.edu/events.ics"],
        expiry_interval_seconds=5,
        expiry_grace_seconds=30,
        expiry_purge_days=2,
        ical_interval_seconds=60,
    )
    app = main.FastAPI(
        lifespan=main._build_lifespan(settings, True, clock=fixed_clock)
    )
    with TestClient(app):
        assert app.state.clock is fixed_clock
    assert job_arguments["expiry"] == {
        "interval_seconds": 5,
        "grace_seconds": 30,
        "purge_days": 2,
        "clock": fixed_clock,
    }
    assert job_arguments["ical"] == {
        "feed_urls": ["https://calendar.example.edu/events.ics"],
        "interval_seconds": 60,
        "clock": fixed_clock,
    }
