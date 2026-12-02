"""
When to reconnect to Jetstream, and when to give up on one message.

Background for newcomers: ingest/jetstream.py drops and reopens its
connection both when the network fails and when processing a message fails
(so the message is replayed instead of lost). Backoff spaces those
reconnects out; ProcessingFailures decides when a message that keeps
failing is skipped, so one message that can never be processed cannot
stall the stream forever.
"""

from __future__ import annotations

from typing import Any

BACKOFF_INITIAL_SECONDS = 1.0
BACKOFF_CAP_SECONDS = 60.0
# How many times one message may fail before it is skipped. With the backoff
# above (1s, 2s, 4s, 8s) that rides out roughly 15s of a failing dependency.
MAX_PROCESSING_ATTEMPTS = 5


class Backoff:
    """
    Exponential backoff: 1s, 2s, 4s ... capped at 60s.
    """

    def __init__(
        self,
        initial_delay_seconds: float = BACKOFF_INITIAL_SECONDS,
        max_delay_seconds: float = BACKOFF_CAP_SECONDS,
    ) -> None:
        """
        Start at the initial delay, doubling up to the maximum.

        :param initial_delay_seconds: the first delay.
        :param max_delay_seconds: the longest delay.
        """
        self.initial_delay_seconds, self.max_delay_seconds = (
            initial_delay_seconds,
            max_delay_seconds,
        )
        self.current = initial_delay_seconds

    def next_delay(self) -> float:
        """
        Return the next delay and double the one after it.

        :returns: seconds to wait before the next reconnect.
        """
        delay = self.current
        self.current = min(self.current * 2, self.max_delay_seconds)
        return delay

    def reset(self) -> None:
        """
        Go back to the initial delay (after a healthy connection).
        """
        self.current = self.initial_delay_seconds


class ProcessingFailures:
    """
    Counts how often the same message has failed to process in a row.

    A failed message is retried by reconnecting (the cursor stays before
    it). This decides when to stop retrying: once one message has failed
    max_attempts times, it is skipped. Messages are identified by their
    time_us; messages without one share the key None.
    """

    def __init__(self, max_attempts: int = MAX_PROCESSING_ATTEMPTS) -> None:
        """
        Start with no failures recorded.

        :param max_attempts: failures of one message before it is skipped
            (at least 1).
        :raises ValueError: when max_attempts is less than 1.
        """
        if max_attempts < 1:
            raise ValueError("max_attempts must be at least 1")
        self.max_attempts = max_attempts
        self.failing_time_us: Any = None
        self.failure_count = 0

    def should_retry(self, time_us: Any) -> bool:
        """
        Record one failure of a message and decide whether to retry it.

        :param time_us: the failed message's Jetstream timestamp (untrusted).
        :returns: True to retry it (reconnect without passing it), False to
            give up and skip it (the count is then reset).
        """
        if self.failure_count and time_us == self.failing_time_us:
            self.failure_count += 1
        else:
            self.failing_time_us, self.failure_count = time_us, 1
        if self.failure_count < self.max_attempts:
            return True
        self.succeeded(time_us)
        return False

    def succeeded(self, time_us: Any) -> None:
        """
        Forget the failures of a message once it has been processed.

        :param time_us: the processed message's Jetstream timestamp.
        """
        if time_us == self.failing_time_us:
            self.failing_time_us, self.failure_count = None, 0
