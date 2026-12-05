"""
Tests for checking service auth tokens (identity/service_auth.py): only a
fresh, unused token signed by the account's own key, for our service and for
reading notifications, proves who is asking.
"""

import time

import pytest

from identity.service_auth import (
    CLOCK_LEEWAY_SECONDS,
    MAX_TOKEN_LIFETIME_SECONDS,
    ReplayGuard,
    ServiceAuthError,
    bearer_token,
    service_audience,
)
from tests.service_auth_fakes import make_test_account, make_verifier

READ_METHOD = "app.communitymap.getNotifications"


async def test_a_valid_token_proves_its_account():
    account = make_test_account()
    verifier = make_verifier(account)
    assert await verifier.verify(account.service_token(), READ_METHOD) == (
        account.did
    )


@pytest.mark.parametrize(
    ("claims", "reason"),
    [
        ({"aud": "did:web:someone-else.test#triton_notifications"}, "invalid"),
        ({"aud": "did:web:localhost"}, "invalid"),  # no service fragment
        ({"lxm": "app.bsky.feed.getFeedSkeleton"}, "not for"),
        ({"lxm": None}, "not for"),
        ({"jti": None}, "jti"),
        ({"iat": None}, "iat and exp"),
        ({"exp": None}, "iat and exp"),
        ({"iss": "not-a-did"}, "issuer"),
    ],
)
async def test_tokens_breaking_a_rule_are_refused(claims, reason):
    account = make_test_account()
    verifier = make_verifier(account)
    with pytest.raises(ServiceAuthError, match=reason):
        await verifier.verify(account.service_token(**claims), READ_METHOD)


async def test_expired_and_long_lived_tokens_are_refused():
    account = make_test_account()
    verifier = make_verifier(account)
    long_ago = int(time.time()) - 600
    with pytest.raises(ServiceAuthError, match="expired"):
        await verifier.verify(
            account.service_token(iat=long_ago, exp=long_ago + 60),
            READ_METHOD,
        )
    now = int(time.time())
    with pytest.raises(ServiceAuthError, match="too long"):
        await verifier.verify(
            account.service_token(
                iat=now, exp=now + MAX_TOKEN_LIFETIME_SECONDS + 1
            ),
            READ_METHOD,
        )


async def test_a_token_works_only_once():
    account = make_test_account()
    verifier = make_verifier(account)
    token = account.service_token()
    await verifier.verify(token, READ_METHOD)
    with pytest.raises(ServiceAuthError, match="already used"):
        await verifier.verify(token, READ_METHOD)


async def test_a_token_signed_by_another_key_is_refused():
    real_account = make_test_account("did:plc:victim")
    impostor = make_test_account("did:plc:victim")  # same DID, other key
    verifier = make_verifier(real_account)
    with pytest.raises(ServiceAuthError, match="signature"):
        await verifier.verify(impostor.service_token(), READ_METHOD)


async def test_an_account_without_a_known_key_is_refused():
    verifier = make_verifier()  # knows nobody; the network is off
    with pytest.raises(ServiceAuthError, match="no signing key"):
        await verifier.verify(make_test_account().service_token(), READ_METHOD)


async def test_garbage_is_refused():
    verifier = make_verifier()
    for token in ("", "abc", "a.b.c", "eyJ.eyJ.sig"):
        with pytest.raises(ServiceAuthError):
            await verifier.verify(token, READ_METHOD)


def test_bearer_header_parsing():
    assert bearer_token("Bearer abc.def.ghi") == "abc.def.ghi"
    for header in (None, "", "Basic abc", "Bearer ", "bearer abc"):
        with pytest.raises(ServiceAuthError):
            bearer_token(header)


def test_service_audience_names_the_notifications_service():
    assert (
        service_audience("did:web:events.ucsd.edu")
        == "did:web:events.ucsd.edu#triton_notifications"
    )


def test_replay_guard_forgets_nonces_after_they_expire():
    now = [1000.0]
    guard = ReplayGuard(clock=lambda: now[0])
    assert guard.accept_once("n1", expires_at=1060) is True
    assert guard.accept_once("n1", expires_at=1060) is False
    now[0] = 2000.0  # long after the token expired
    assert guard.accept_once("other", expires_at=2060) is True
    assert "n1" not in guard._expiry_by_nonce


def test_replay_guard_keeps_a_nonce_through_the_clock_leeway():
    now = [1000.0]
    guard = ReplayGuard(clock=lambda: now[0])
    guard.accept_once("n1", expires_at=1060)
    now[0] = 1060 + CLOCK_LEEWAY_SECONDS - 1  # expired, but within leeway
    assert guard.accept_once("n1", expires_at=1060) is False
    now[0] = 1060 + CLOCK_LEEWAY_SECONDS
    assert guard.accept_once("n1", expires_at=1060) is True


def test_replay_guard_forgets_only_the_nonces_that_expired():
    now = [0.0]
    guard = ReplayGuard(clock=lambda: now[0])
    for index in range(100):
        guard.accept_once(f"nonce-{index}", expires_at=float(index))
    now[0] = 50 + CLOCK_LEEWAY_SECONDS
    guard.accept_once("late", expires_at=1000.0)
    # nonce-0 .. nonce-50 are forgotten; nonce-51 .. nonce-99 and "late" stay.
    assert len(guard) == 50
    assert guard.accept_once("nonce-51", expires_at=51.0) is False
