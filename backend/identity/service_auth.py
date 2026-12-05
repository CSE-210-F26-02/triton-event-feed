"""
Check an AT Protocol "service auth" token: proof that a request comes from
the account (DID) it claims.

Background for newcomers (spec: https://atproto.com/specs/xrpc, section
"Inter-Service Authentication"): a logged-in user asks their own account
server (PDS) for a token with com.atproto.server.getServiceAuth. The PDS
signs a short JWT with the account's signing key:

  * iss: the account's DID (who the request is from);
  * aud: our service, "<our DID>#triton_notifications" (who it is for);
  * lxm: the one method it may be used for, e.g.
    "app.communitymap.getNotifications";
  * iat / exp: when it was issued and when it expires (about a minute);
  * jti: a random nonce, so each token is used once.

Check the signature against the signing key in the issuer's DID document
(the SDK's verify_jwt_async does the cryptography), then every rule above.
Nobody but the account's owner can obtain such a token, so a valid one
proves the caller is that DID.
"""

from __future__ import annotations

import heapq
import time
from abc import abstractmethod
from collections.abc import Callable
from typing import Any, Protocol

from atproto_server.auth.jwt import parse_jwt, verify_jwt_async
from atproto_server.exceptions import InvalidTokenError

from atproto_ids import is_valid_did
from identity.did_documents import SigningKeyUnavailable

# The fragment naming our service in token audiences and in our DID
# document (did:web:<site>#triton_notifications).
NOTIFICATIONS_SERVICE_ID = "triton_notifications"
# The method a token must be bound to (its lxm) to read notifications. The
# OAuth scope in shared/oauth-client-metadata.json allows exactly this one.
GET_NOTIFICATIONS_METHOD = "app.communitymap.getNotifications"

# Allowance for clocks that differ a little between the PDS and us.
CLOCK_LEEWAY_SECONDS = 30
# Longest token lifetime accepted; PDSes issue 60-second tokens by default.
MAX_TOKEN_LIFETIME_SECONDS = 300
# The only signing key a token may name (its header's "kid", if present).
ATPROTO_KEY_ID = "#atproto"

BEARER_PREFIX = "Bearer "


class ServiceAuthError(Exception):
    """
    A token was missing, malformed, expired, replayed or not ours.
    """


class SigningKeyLookup(Protocol):
    """
    Anything that can find an account's signing key (see did_documents.py).
    """

    @abstractmethod
    async def signing_key(self, did: str, force_refresh: bool) -> str:
        """
        Return an account's signing key as a did:key string.

        :param did: the account's permanent id.
        :param force_refresh: True skips any cache.
        :returns: the key.
        """
        pass


def service_audience(service_did: str) -> str:
    """
    The "aud" a token for our notifications must carry.

    :param service_did: this backend's DID, e.g. "did:web:events.ucsd.edu".
    :returns: e.g. "did:web:events.ucsd.edu#triton_notifications".
    """
    return f"{service_did}#{NOTIFICATIONS_SERVICE_ID}"


def bearer_token(authorization_header: str | None) -> str:
    """
    Pull the token out of an "Authorization: Bearer <token>" header.

    :param authorization_header: the header's value, or None.
    :returns: the token.
    :raises ServiceAuthError: when the header is missing or not Bearer.
    """
    if not authorization_header or not authorization_header.startswith(
        BEARER_PREFIX
    ):
        raise ServiceAuthError("an Authorization: Bearer token is required")
    token = authorization_header.removeprefix(BEARER_PREFIX).strip()
    if not token:
        raise ServiceAuthError("the Bearer token is empty")
    return token


class ReplayGuard:
    """
    Remembers the nonces (jti) of accepted tokens until they expire.

    Expired nonces are forgotten lazily: a min-heap keeps them ordered by
    expiry, so each check pops only the ones that have just expired instead
    of rescanning every nonce (O(log n) per check, not O(n)).
    """

    def __init__(self, clock: Callable[[], float] = time.time) -> None:
        """
        Start with no nonces seen.

        :param clock: returns UNIX seconds (injected for tests).
        """
        self.clock = clock
        self._expiry_by_nonce: dict[str, float] = {}
        self._expiry_heap: list[tuple[float, str]] = []

    def _forget_expired(self, now: float) -> None:
        """
        Drop every nonce whose token expired (plus the clock leeway).

        :param now: the current UNIX time.
        """
        while (
            self._expiry_heap
            and self._expiry_heap[0][0] + CLOCK_LEEWAY_SECONDS <= now
        ):
            _expiry, nonce = heapq.heappop(self._expiry_heap)
            self._expiry_by_nonce.pop(nonce, None)

    def __len__(self) -> int:
        """
        Count the nonces still remembered.

        :returns: how many unexpired nonces are kept.
        """
        return len(self._expiry_by_nonce)

    def accept_once(self, nonce: str, expires_at: float) -> bool:
        """
        Accept a nonce the first time only.

        :param nonce: the token's jti.
        :param expires_at: the token's exp; after it the nonce is forgotten.
        :returns: True the first time, False for a replay.
        """
        self._forget_expired(self.clock())
        if nonce in self._expiry_by_nonce:
            return False
        self._expiry_by_nonce[nonce] = expires_at
        heapq.heappush(self._expiry_heap, (expires_at, nonce))
        return True


def _check_header(token: str) -> None:
    """
    Refuse tokens signed with any key but the account's "#atproto" key.

    :param token: the JWT.
    :raises ServiceAuthError: for another "kid".
    """
    try:
        _payload, _signing_input, header, _signature = parse_jwt(token)
    except InvalidTokenError as error:
        raise ServiceAuthError(f"malformed token: {error}") from error
    key_id = header.get("kid")
    if key_id is not None and key_id != ATPROTO_KEY_ID:
        raise ServiceAuthError(f"unsupported signing key {key_id!r}")


def _check_claims(claims: dict[str, Any], method: str) -> None:
    """
    Check the rules verify_jwt_async does not: required times, a short
    lifetime, the bound method and the nonce.

    :param claims: the verified token's payload.
    :param method: the method this request needs (the lxm).
    :raises ServiceAuthError: naming the first broken rule.
    """
    issued_at, expires_at = claims.get("iat"), claims.get("exp")
    if not isinstance(issued_at, int) or not isinstance(expires_at, int):
        raise ServiceAuthError("the token needs iat and exp")
    if expires_at - issued_at > MAX_TOKEN_LIFETIME_SECONDS:
        raise ServiceAuthError("the token lives too long")
    if claims.get("lxm") != method:
        raise ServiceAuthError(f"the token is not for {method}")
    nonce = claims.get("jti")
    if not isinstance(nonce, str) or not nonce:
        raise ServiceAuthError("the token needs a jti nonce")


class ServiceAuthVerifier:
    """
    Verifies service auth tokens addressed to this backend.
    """

    def __init__(
        self,
        audience: str,
        signing_keys: SigningKeyLookup,
        replay_guard: ReplayGuard | None = None,
    ) -> None:
        """
        Create a verifier.

        :param audience: the aud a token must carry (see service_audience).
        :param signing_keys: finds the issuer's signing key.
        :param replay_guard: remembers used nonces; None creates one.
        """
        self.audience = audience
        self.signing_keys = signing_keys
        self.replay_guard = replay_guard or ReplayGuard()

    async def _signing_key(self, did: str, force_refresh: bool) -> str:
        """
        The issuer's key, for verify_jwt_async (only for well-formed DIDs).

        :param did: the token's iss.
        :param force_refresh: True skips the key cache.
        :returns: the key as a did:key string.
        :raises ServiceAuthError: when iss is not a DID or has no key.
        """
        if not is_valid_did(did):
            raise ServiceAuthError("the token's issuer is not a DID")
        try:
            return await self.signing_keys.signing_key(did, force_refresh)
        except SigningKeyUnavailable as error:
            raise ServiceAuthError(str(error)) from error

    async def verify(self, token: str, method: str) -> str:
        """
        Verify a token and return the account it proves.

        :param token: the JWT from the Authorization header.
        :param method: the method this request needs (the token's lxm).
        :returns: the issuer's DID.
        :raises ServiceAuthError: when the token is not acceptable.
        """
        _check_header(token)
        try:
            payload = await verify_jwt_async(
                token,
                self._signing_key,
                own_did=self.audience,
                leeway=CLOCK_LEEWAY_SECONDS,
            )
        except InvalidTokenError as error:
            raise ServiceAuthError(f"invalid token: {error}") from error
        claims = payload.model_dump()
        _check_claims(claims, method)
        if not self.replay_guard.accept_once(claims["jti"], claims["exp"]):
            raise ServiceAuthError("the token was already used")
        return claims["iss"]
