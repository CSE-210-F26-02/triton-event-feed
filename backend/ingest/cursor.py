"""
Remembers how far through a Jetstream stream we are, so a restart resumes
there instead of missing what happened while we were down.

Background for newcomers (full glossary:
docs/projects/triton-event-feed/AT_PROTOCOL_GLOSSARY.md): every Jetstream
message carries a timestamp in microseconds ("time_us"). The latest one we
processed is saved as a "cursor"; after a restart ingest/jetstream.py asks
Jetstream to replay from a little before it (resume_cursor), which is
harmless because processing a change twice gives the same result.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from typing import Any

from store.base import CursorStore

# Replay the last 5s on resume; processing is idempotent.
REWIND_MICROSECONDS = 5_000_000
CURSOR_SAVE_EVERY_MESSAGES = 100
CURSOR_SAVE_INTERVAL_SECONDS = 5.0


def resume_cursor(stored: int | None) -> int | None:
    """
    Where in the stream to resume after a restart.

    :param stored: the saved cursor (a Jetstream time_us, in microseconds
        since 1970), or None when nothing has been saved yet.
    :returns: a time a few seconds before the saved cursor, so nothing is
        missed (replaying a change twice is harmless), or None to start
        from the live end of the stream.
    """
    return None if stored is None else max(stored - REWIND_MICROSECONDS, 0)


class CursorSaver:
    """
    Remembers how far through the stream we are, so a restart resumes there.

    Tracks the latest message timestamp (time_us) and saves it to the store
    every `every` messages or every `interval_seconds`, whichever is first.
    """

    def __init__(
        self,
        store: CursorStore,
        name: str,
        every: int = CURSOR_SAVE_EVERY_MESSAGES,
        interval_seconds: float = CURSOR_SAVE_INTERVAL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """
        Create a saver for one named cursor.

        :param store: where the cursor is saved.
        :param name: the cursor's name, e.g. "jetstream".
        :param every: save after this many messages.
        :param interval_seconds: or after this many seconds, whichever is
            first.
        :param clock: returns monotonic seconds (injected for tests).
        """
        self.store, self.name = store, name
        self.every, self.interval_seconds = every, interval_seconds
        self.clock = clock
        self.latest: int | None = None
        self._pending = 0
        self._last_save = clock()

    def seen(self, time_us: Any) -> None:
        """
        Note one processed message; save the cursor if it is time to.

        :param time_us: the message's Jetstream timestamp, in microseconds
            (untrusted; anything but an int is ignored).
        """
        if not isinstance(time_us, int):
            return
        self.latest = max(time_us, self.latest or 0)
        self._pending += 1
        seconds_since_save = self.clock() - self._last_save
        if (
            self._pending >= self.every
            or seconds_since_save >= self.interval_seconds
        ):
            self.flush()

    def flush(self) -> None:
        """
        Save the latest cursor now, if anything new was seen.
        """
        if self.latest is not None and self._pending:
            self.store.set_cursor(self.name, self.latest)
        self._pending = 0
        self._last_save = self.clock()
