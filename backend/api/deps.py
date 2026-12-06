"""
FastAPI dependencies: the only place routes read the services main.py puts
on app.state. A route that needs a service depends on one of these functions,
so no router reaches into app.state itself.
"""

from fastapi import Request

from config import Settings
from identity.did_documents import (
    DevDidDocumentRegistry,
    SigningKeyProvider,
)
from identity.service_auth import ServiceAuthVerifier
from identity.stream_tickets import StreamTickets
from ingest.commit import MessageHandler
from notify.base import LiveNotifier, Notifier
from store.base import CampusBuildingDirectory, EventStore
from utils.clock import Clock


def get_store(request: Request) -> EventStore:
    """
    Return the event store that main.py placed on app.state.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: the event index shared by every request.
    """
    return request.app.state.store


def get_campus_building_directory(
    request: Request,
) -> CampusBuildingDirectory:
    """
    Return the campus building directory: the store main.py placed on
    app.state, which also holds the campus building lists.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: the campus buildings, by code and name.
    """
    return request.app.state.store


def get_notifier(request: Request) -> Notifier:
    """
    Return the notifier that main.py placed on app.state.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: the notifier that tells subscribers about changes.
    """
    return request.app.state.notifier


def get_live_notifier(request: Request) -> LiveNotifier | None:
    """
    Return the notifier when it can push live updates, else None.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: the notifier as a LiveNotifier, or None when the configured
        notifier can only store notifications (no live stream possible).
    """
    notifier = request.app.state.notifier
    return notifier if isinstance(notifier, LiveNotifier) else None


def get_app_settings(request: Request) -> Settings:
    """
    Return the validated settings that main.py placed on app.state.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: the backend settings.
    """
    return request.app.state.settings


def get_service_auth(request: Request) -> ServiceAuthVerifier:
    """
    Return the service auth verifier that main.py placed on app.state.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: checks who (which DID) sent a request.
    """
    return request.app.state.service_auth


def get_stream_tickets(request: Request) -> StreamTickets:
    """
    Return the stream ticket store that main.py placed on app.state.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: the one-time tickets for opening live streams.
    """
    return request.app.state.stream_tickets


def get_processor(request: Request) -> MessageHandler:
    """
    Return the commit processor that main.py placed on app.state.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: the processor that applies record changes to the index.
    """
    return request.app.state.processor


def get_signing_keys(request: Request) -> SigningKeyProvider:
    """
    Return the signing key resolver that main.py placed on app.state.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: finds accounts' signing keys from their DID documents.
    """
    return request.app.state.signing_keys


def get_dev_document_registry(
    request: Request,
) -> DevDidDocumentRegistry | None:
    """
    Return the registry DID documents can be handed to, if the signing key
    resolver main.py built has one (only the dev-mode resolver does).

    :param request: the current HTTP request, whose app.state holds it.
    :returns: the registry, or None when keys only come from the network.
    """
    return get_signing_keys(request).dev_document_registry


def get_clock(request: Request) -> Clock:
    """
    Return the clock that main.py placed on app.state.

    Routes ask it for "now" instead of calling datetime.now, so tests can
    fix the time that decides which events are visible or ended.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: a function returning the current time in UTC.
    """
    return request.app.state.clock
