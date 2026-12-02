"""
Real signing keys and real service auth tokens for the tests, made with the
AT Protocol SDK (atproto_crypto), so the verifier is tested against exactly
what a PDS would send. Nothing here touches the network.
"""

from __future__ import annotations

import secrets
import time
from dataclasses import dataclass
from typing import Any

from atproto_crypto.did import format_multikey
from atproto_crypto.jwk import generate_p256_jwk, load_private_jwk
from atproto_crypto.jws import sign_jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec

from identity.did_document_fetcher import DidDocumentFetcher
from identity.did_documents import DevSigningKeyResolver, SigningKeyResolver
from identity.service_auth import (
    GET_NOTIFICATIONS_METHOD,
    ServiceAuthVerifier,
    service_audience,
)

P256_JWT_ALG = "ES256"
TEST_SERVICE_DID = "did:web:localhost"
TEST_AUDIENCE = service_audience(TEST_SERVICE_DID)
TOKEN_LIFETIME_SECONDS = 60


@dataclass
class FakeAccount:
    """
    An account with its own signing key, like one on a real PDS.

    :ivar did: the account's DID.
    :ivar private_key: the key the account's PDS signs with.
    """

    did: str
    private_key: ec.EllipticCurvePrivateKey

    @property
    def public_multikey(self) -> str:
        """
        The public key as it appears in the account's DID document.

        :returns: the multibase "Multikey" string (z...).
        """
        public_bytes = self.private_key.public_key().public_bytes(
            serialization.Encoding.X962,
            serialization.PublicFormat.UncompressedPoint,
        )
        return format_multikey(P256_JWT_ALG, public_bytes)

    def did_document(self) -> dict[str, Any]:
        """
        The account's DID document, naming its #atproto signing key.

        :returns: the document.
        """
        return {
            "@context": ["https://www.w3.org/ns/did/v1"],
            "id": self.did,
            "verificationMethod": [
                {
                    "id": f"{self.did}#atproto",
                    "type": "Multikey",
                    "controller": self.did,
                    "publicKeyMultibase": self.public_multikey,
                }
            ],
        }

    def service_token(self, **claim_overrides: Any) -> str:
        """
        A service auth token, as the account's PDS would issue it.

        :param claim_overrides: claims to replace (None removes a claim).
        :returns: the signed JWT.
        """
        now = int(time.time())
        claims: dict[str, Any] = {
            "iss": self.did,
            "aud": TEST_AUDIENCE,
            "lxm": GET_NOTIFICATIONS_METHOD,
            "iat": now,
            "exp": now + TOKEN_LIFETIME_SECONDS,
            "jti": secrets.token_hex(16),
        }
        claims.update(claim_overrides)
        claims = {
            name: value for name, value in claims.items() if value is not None
        }
        return sign_jwt({"typ": "JWT"}, claims, self.private_key)


def make_test_account(did: str = "did:plc:testsubscriber") -> FakeAccount:
    """
    Create an account with a fresh P-256 signing key.

    :param did: the account's DID.
    :returns: the account.
    """
    return FakeAccount(did, load_private_jwk(generate_p256_jwk()))


async def no_public_hosts(url: str) -> bool:
    """
    Treat every host as private, so no test ever reaches the network.

    :param url: the URL that would be fetched.
    :returns: False.
    """
    return False


def make_verifier(*accounts: FakeAccount) -> ServiceAuthVerifier:
    """
    A verifier that knows these accounts' DID documents (and no others).

    :param accounts: the accounts whose tokens it can check.
    :returns: the verifier, addressed to TEST_AUDIENCE.
    """
    network_resolver = SigningKeyResolver(
        DidDocumentFetcher(
            plc_url="https://plc.invalid", is_public=no_public_hosts
        )
    )
    signing_keys = DevSigningKeyResolver(network_resolver)
    for account in accounts:
        signing_keys.register_document(account.did_document())
    return ServiceAuthVerifier(TEST_AUDIENCE, signing_keys)
