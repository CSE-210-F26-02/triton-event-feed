"""
FastAPI dependencies. main.py puts the concrete objects on app.state.
"""

from fastapi import Request

from config import Settings
from identity.service_auth import ServiceAuthVerifier
from identity.stream_tickets import StreamTickets
from notify.base import LiveNotifier, Notifier
from store.base import EventStore


def get_store(request: Request) -> EventStore:
    """
    Return the event store that main.py placed on app.state.

    :param request: the current HTTP request, whose app.state holds it.
    :returns: the event index shared by every request.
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
