"""
FastAPI entry point and composition root.

This is the only module that knows the concrete classes: it builds the
store, notifier and ingest pipeline, starts the background loops and mounts
every API router. Everything else depends only on the interfaces in
store/base.py and notify/base.py.

All deployment-specific values come from environment variables (backend/.env
in development; see backend/.env.example and backend/config.py).

Run from the backend/ folder:
    python main.py                                   # uses API_HOST/API_PORT
    uv run main.py
    uvicorn main:create_app --factory --reload       # auto-reload for dev
"""

import asyncio
import contextlib
import logging
from collections.abc import AsyncGenerator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from pathlib import Path

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from api import (
    addresses,
    dev,
    events,
    groups,
    imports,
    meta,
    oauth,
    places,
    service_identity,
    subscriptions,
)
from api.views import ensure_view_keys_are_distinct
from config import Settings, configure_logging, load_settings_from_environment
from identity.did_document_fetcher import DidDocumentFetcher
from identity.did_documents import (
    DevSigningKeyResolver,
    SigningKeyProvider,
    SigningKeyResolver,
)
from identity.service_auth import ServiceAuthVerifier, service_audience
from identity.stream_tickets import StreamTickets
from ingest.handles import HandleResolver
from ingest.jetstream import JetstreamClient, ListenerChangeSignal
from ingest.processor import CommitProcessor
from jobs.expiry import run_expiry_loop
from jobs.ical_poll import run_ical_loop
from notify.base import Notifier
from notify.service import SubscriptionNotifier
from places.campus_building_lists import load_campus_buildings
from store.base import EventStore
from store.sqlite import SqliteStore
from utils.clock import Clock, utcnow
from utils.security_headers import SecurityHeadersMiddleware
from utils.static_files import FrontendStaticFiles

logger = logging.getLogger(__name__)

# "AppView" is the AT Protocol name for a server that collects records
# from users' accounts and serves an app's view of them: our events index.
APP_TITLE = "Triton Event Feed AppView"
APP_VERSION = "0.1.0"

# Responses smaller than this are sent uncompressed.
GZIP_MINIMUM_SIZE_BYTES = 1024

CORS_ALLOWED_METHODS = ["GET", "POST", "PUT", "DELETE", "OPTIONS"]
CORS_ALLOWED_HEADERS = ["*"]

# Static frontend mount point and name.
FRONTEND_MOUNT_PATH = "/"
FRONTEND_MOUNT_NAME = "frontend"

# Files that exist only in the frontend source folder, never in its build.
FRONTEND_SOURCE_MARKERS = ("package.json",)
FRONTEND_BUILD_HINT = (
    "Build it with `npm run build` in frontend/ and set FRONTEND_DIR to "
    "frontend/dist (see backend/.env.example)."
)

NO_PUBLIC_SITE_URL_WARNING = (
    "IS_PROD is true but PRODUCTION_SITE_URL is unset: GET "
    "/oauth-client-metadata.json will answer 404, so 'Log in with Bluesky' "
    "(OAuth) cannot work. Set PRODUCTION_SITE_URL to the site's public "
    "address."
)

# Every router the app serves, in the order they are mounted.
API_ROUTERS = (
    meta.router,
    events.router,
    groups.router,
    subscriptions.router,
    imports.router,
    places.router,
    addresses.router,
    dev.router,
    # Before the frontend mount, which would otherwise serve every path.
    oauth.router,
    service_identity.router,
)

type Lifespan = Callable[[FastAPI], AbstractAsyncContextManager[None]]


def _start_background_tasks(
    settings: Settings,
    store: EventStore,
    notifier: Notifier,
    processor: CommitProcessor,
    listener_changes: ListenerChangeSignal,
    clock: Clock,
) -> list[asyncio.Task]:
    """
    Start the expiry sweep, the iCal poller and (if enabled) Jetstream.

    Each job gets plain values from settings, plus the app's clock.

    :param settings: the validated settings.
    :param store: the event store the loops read and write.
    :param notifier: tells subscribers about expired or changed events.
    :param processor: turns record changes from the network (Jetstream
        commits) into index changes.
    :param listener_changes: fired by the processor when the hosts with a
        listener change, so Jetstream re-filters the posts it follows.
    :param clock: returns the current time; the same clock as app.state.
    :returns: The started tasks, so the caller can cancel them on shutdown.
    """
    tasks = [
        asyncio.create_task(
            run_expiry_loop(
                store,
                notifier,
                interval_seconds=settings.expiry_interval_seconds,
                grace_seconds=settings.expiry_grace_seconds,
                purge_days=settings.expiry_purge_days,
                clock=clock,
            )
        ),
        asyncio.create_task(
            run_ical_loop(
                store,
                notifier,
                feed_urls=settings.ical_feed_urls,
                interval_seconds=settings.ical_interval_seconds,
                clock=clock,
            )
        ),
    ]
    if settings.jetstream_enabled:
        jetstream_client = JetstreamClient(
            settings.jetstream_url, processor, store, listener_changes
        )
        tasks.append(asyncio.create_task(jetstream_client.run_forever()))
    return tasks


async def _cancel_tasks(tasks: list[asyncio.Task]) -> None:
    """
    Cancel every task and wait until each one has stopped.

    :param tasks: the background tasks to stop.
    """
    for task in tasks:
        task.cancel()
    for task in tasks:
        with contextlib.suppress(asyncio.CancelledError):
            await task


def _build_signing_key_resolver(
    settings: Settings, did_documents: DidDocumentFetcher | None = None
) -> SigningKeyProvider:
    """
    Choose the signing key resolver: in dev mode, the network resolver
    wrapped by the dev one, which also accepts DID documents through
    POST /api/dev/did-documents; otherwise the network resolver alone.

    :param settings: the validated settings; dev_mode is used.
    :param did_documents: the DID document fetcher to share with the
        handle lookup; None gives the resolver its own.
    :returns: a DevSigningKeyResolver in dev mode, else SigningKeyResolver.
    """
    network_resolver = SigningKeyResolver(did_documents)
    if settings.dev_mode:
        return DevSigningKeyResolver(network_resolver)
    return network_resolver


def _build_lifespan(
    settings: Settings, background: bool, clock: Clock = utcnow
) -> Lifespan:
    """
    Build the startup/shutdown handler that owns every service.

    :param settings: the validated settings.
    :param background: False skips the background loops (used by tests).
    :param clock: returns the current time, for the API (app.state.clock)
        and the background jobs alike.
    :returns: A FastAPI lifespan function.
    """

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        """
        Create the services on startup and release them on shutdown.

        :param app: the FastAPI app; the services are placed on app.state.
        :yields: once startup is done; shutdown runs when the app stops.
        """
        store = SqliteStore(settings.database_path)
        load_campus_buildings(store, settings.campus_buildings_dir)
        notifier = SubscriptionNotifier(store)
        # One DID-document cache for both handle lookup and service auth,
        # so an account's document is downloaded once, not twice.
        did_documents = DidDocumentFetcher()
        resolver = HandleResolver(did_documents)
        listener_changes = ListenerChangeSignal()
        processor = CommitProcessor(
            store,
            notifier,
            resolver,
            on_listeners_changed=listener_changes.notify,
        )
        signing_keys = _build_signing_key_resolver(settings, did_documents)
        app.state.settings, app.state.store = settings, store
        app.state.notifier, app.state.processor = notifier, processor
        app.state.signing_keys = signing_keys
        app.state.service_auth = ServiceAuthVerifier(
            service_audience(settings.service_did), signing_keys
        )
        app.state.stream_tickets = StreamTickets()
        app.state.clock = clock
        tasks = []
        if background:
            tasks = _start_background_tasks(
                settings,
                store,
                notifier,
                processor,
                listener_changes,
                clock,
            )
        try:
            yield
        finally:
            await _cancel_tasks(tasks)
            await resolver.aclose()
            await signing_keys.aclose()
            store.close()

    return lifespan


def warn_about_missing_site_url(settings: Settings) -> bool:
    """
    Log a warning when production has no public site address.

    :param settings: the validated settings.
    :returns: True when the warning was logged.
    """
    if settings.is_prod and settings.public_site_url is None:
        logger.warning(NO_PUBLIC_SITE_URL_WARNING)
        return True
    return False


def _add_middleware(app: FastAPI, settings: Settings) -> None:
    """
    Add response compression, CORS and the security headers.

    :param app: the application to configure.
    :param settings: the validated settings; cors_allowed_origins is used.
    """
    # Added first, so it wraps closest to the app: every response gets the
    # headers, whatever the other middleware do (utils/security_headers.py).
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(GZipMiddleware, minimum_size=GZIP_MINIMUM_SIZE_BYTES)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_allowed_origins,
        allow_credentials=True,
        allow_methods=CORS_ALLOWED_METHODS,
        allow_headers=CORS_ALLOWED_HEADERS,
    )


def is_frontend_source(folder: Path) -> bool:
    """
    True when folder is the frontend's source (frontend/), not its build.

    The source cannot run in a browser as-is (Vite must resolve its npm
    imports and VITE_* settings), and serving it would also publish files
    such as frontend/.env and package.json.

    :param folder: the folder FRONTEND_DIR points at.
    :returns: Whether a source-only marker file (package.json) is present.
    """
    return any(
        (folder / marker).is_file() for marker in FRONTEND_SOURCE_MARKERS
    )


def _mount_frontend(app: FastAPI, frontend_dir: str) -> None:
    """
    Serve the built frontend at "/" when its folder exists.

    A missing folder, or the unbuilt source folder, is logged and skipped:
    the API keeps working either way.

    :param app: the application to configure.
    :param frontend_dir: folder holding the built frontend (frontend/dist).
    """
    frontend = Path(frontend_dir)
    if not frontend.is_dir():
        logger.warning(
            f"frontend dir {frontend} not found; serving API only. "
            f"{FRONTEND_BUILD_HINT}"
        )
        return
    if is_frontend_source(frontend):
        logger.error(
            f"FRONTEND_DIR {frontend} is the frontend source, not a build; "
            f"serving API only. {FRONTEND_BUILD_HINT}"
        )
        return
    app.mount(
        FRONTEND_MOUNT_PATH,
        FrontendStaticFiles(directory=frontend, html=True),
        name=FRONTEND_MOUNT_NAME,
    )


def create_app(
    settings: Settings | None = None, *, background: bool = True
) -> FastAPI:
    """
    Build the FastAPI application.

    :param settings: the validated settings; None reads them from backend/.env
        and the environment (and sets up logging).
    :param background: False skips the expiry, iCal and Jetstream loops.
    :returns: The configured application.
    :raises ConfigError: when settings is None and the environment is invalid.
    :raises TypeError: when a record field would overwrite index metadata in
        the flat event JSON (api/views.ensure_view_keys_are_distinct).
    """
    if settings is None:
        settings = load_settings_from_environment()
        configure_logging(settings)
    warn_about_missing_site_url(settings)
    ensure_view_keys_are_distinct()
    app = FastAPI(
        title=APP_TITLE,
        version=APP_VERSION,
        lifespan=_build_lifespan(settings, background),
    )
    _add_middleware(app, settings)
    for router in API_ROUTERS:
        app.include_router(router)
    _mount_frontend(app, settings.frontend_dir)
    return app


def run_server() -> None:
    """
    Read settings from the environment and serve the app with uvicorn.
    """
    settings = load_settings_from_environment()
    configure_logging(settings)
    uvicorn.run(
        create_app(settings), host=settings.api_host, port=settings.api_port
    )


if __name__ == "__main__":
    run_server()
