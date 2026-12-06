"""
The signal that the set of hosts with a listener has changed.

Background for newcomers: a host's listener record says "show my Bluesky
posts with this hashtag on my event". The CommitProcessor
(ingest/processor.py) stores those records; the JetstreamClient
(ingest/jetstream.py) follows the posts of exactly the hosts that have one,
so it must restart its posts connection whenever that set changes. This
signal connects the two without either importing the other.
"""

from __future__ import annotations

import asyncio


class ListenerChangeSignal:
    """
    Tells the posts connection that the set of hosts with a listener changed.

    The CommitProcessor notices the change (it stores listener records) and
    the JetstreamClient acts on it (it restarts the posts connection), but
    neither should know about the other. main.py creates one signal and
    hands its notify method to the processor and the signal itself to the
    client.
    """

    def __init__(self) -> None:
        """
        Create a signal that has not fired yet.
        """
        self._changed = asyncio.Event()

    def notify(self, dids: list[str]) -> None:
        """
        Fire the signal (the processor's on_listeners_changed callback).

        :param dids: the account ids of every host that now has a listener;
            the client re-reads them from the store, so only the fact that
            they changed matters here.
        """
        self._changed.set()

    def clear(self) -> None:
        """
        Forget earlier changes, before reading the current set of hosts.
        """
        self._changed.clear()

    async def wait(self) -> None:
        """
        Wait until the set of hosts with a listener changes again.
        """
        await self._changed.wait()
