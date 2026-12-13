"""Signing and reading TradeAPP's own tokens (SEC-05). Every token names the key that signed it (the `kid` header),
so JWT_SECRET can be rotated without signing everyone out:
1. move the old value into JWT_PREVIOUS_SECRETS and set a new JWT_SECRET; tokens the old key signed keep working;
2. once they have expired (JWT_EXPIRES_IN), remove it from JWT_PREVIOUS_SECRETS.
After a leak, skip step 1's overlap: leaving the old key out ends every token it signed at once."""
import hashlib

import jwt as pyjwt

from core.config import JWT_PREVIOUS_SECRETS, JWT_SECRET


def kid(secret: str) -> str:
    """A key's public name: 8 hex characters of its SHA-256 (32 bits, nothing usable about the key itself)."""
    return hashlib.sha256(secret.encode()).hexdigest()[:8]


KEYS = {kid(s): s for s in (*JWT_PREVIOUS_SECRETS, JWT_SECRET)}  # the current key last, so it wins a name clash


def encode(payload: dict) -> str:
    return pyjwt.encode(payload, JWT_SECRET, algorithm="HS256", headers={"kid": kid(JWT_SECRET)})


def decode(token: str, *, verify_exp: bool = True) -> dict:
    """pyjwt.decode with the key the token names; raises pyjwt's errors the same way. A token without a key id
    (issued before key ids) is checked against the current key only, so a rotation ends it."""
    name = pyjwt.get_unverified_header(token).get("kid")
    key = KEYS.get(name) if name else JWT_SECRET
    if key is None:
        raise pyjwt.InvalidTokenError("signed with a key that is no longer accepted")
    return pyjwt.decode(token, key, algorithms=["HS256"], options={"verify_exp": verify_exp})
