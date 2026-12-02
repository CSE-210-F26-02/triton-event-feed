"""
Tests for the one-time live-stream tickets (identity/stream_tickets.py).
"""

from identity.stream_tickets import (
    MAX_OUTSTANDING_TICKETS,
    TICKET_LIFETIME_SECONDS,
    StreamTickets,
)

ALICE, BOB = "did:plc:alice", "did:plc:bob"


def test_a_ticket_opens_one_stream_for_its_account():
    tickets = StreamTickets()
    ticket = tickets.issue(ALICE)
    assert len(ticket) >= 40
    assert tickets.redeem(ticket, ALICE) is True
    assert tickets.redeem(ticket, ALICE) is False  # used up


def test_a_ticket_is_useless_for_another_account():
    tickets = StreamTickets()
    ticket = tickets.issue(ALICE)
    assert tickets.redeem(ticket, BOB) is False
    assert tickets.redeem(ticket, ALICE) is False  # a wrong try uses it up


def test_tickets_expire_and_unknown_ones_fail():
    now = [0.0]
    tickets = StreamTickets(clock=lambda: now[0])
    ticket = tickets.issue(ALICE)
    now[0] = TICKET_LIFETIME_SECONDS + 1
    assert tickets.redeem(ticket, ALICE) is False
    assert tickets.redeem("made-up", ALICE) is False


def test_old_unused_tickets_are_dropped_beyond_the_cap():
    tickets = StreamTickets()
    first = tickets.issue(ALICE)
    for _extra_ticket_number in range(MAX_OUTSTANDING_TICKETS):
        tickets.issue(BOB)
    assert tickets.redeem(first, ALICE) is False
