"""
One-time tickets for opening a live notification stream.

Browsers open Server-Sent Events streams with EventSource, which cannot send
an Authorization header. So the browser first proves who it is with a
service auth token on a normal request (POST
/api/notifications/stream-ticket), gets a random ticket back, and opens the
stream with ?ticket=. A ticket works once, for one account, for a few
seconds, so one that ends up in a log or browser history is useless.
"""

from __future__ import annotations

import secrets
import time
from collections.abc import Callable

# How long a ticket can wait before the stream is opened.
TICKET_LIFETIME_SECONDS = 30
# Random bytes per ticket (encoded as about 43 URL-safe characters).
TICKET_RANDOM_BYTES = 32
# Most unused tickets kept; the oldest are dropped beyond this.
MAX_OUTSTANDING_TICKETS = 10_000


class StreamTickets:
    """
    Issues and redeems one-time stream tickets.
    """

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        """
        Start with no tickets.

        :param clock: returns monotonic seconds (injected for tests).
        """
        self.clock = clock
        # ticket -> (account DID, expiry time); dicts keep insertion order.
        self._tickets: dict[str, tuple[str, float]] = {}

    def issue(self, subscriber_did: str) -> str:
        """
        Create a ticket for one account.

        :param subscriber_did: the account the ticket opens a stream for.
        :returns: the ticket.
        """
        self._drop_expired()
        while len(self._tickets) >= MAX_OUTSTANDING_TICKETS:
            del self._tickets[next(iter(self._tickets))]
        ticket = secrets.token_urlsafe(TICKET_RANDOM_BYTES)
        self._tickets[ticket] = (
            subscriber_did,
            self.clock() + TICKET_LIFETIME_SECONDS,
        )
        return ticket

    def redeem(self, ticket: str, subscriber_did: str) -> bool:
        """
        Use a ticket up: it works once, before it expires, for its account.

        :param ticket: the ticket from the stream URL.
        :param subscriber_did: the account the stream is for.
        :returns: True when the ticket was valid for that account.
        """
        self._drop_expired()
        issued = self._tickets.pop(ticket, None)
        return issued is not None and secrets.compare_digest(
            issued[0], subscriber_did
        )

    def _drop_expired(self) -> None:
        """
        Forget tickets whose time is up.
        """
        now = self.clock()
        self._tickets = {
            ticket: issued
            for ticket, issued in self._tickets.items()
            if issued[1] > now
        }
