"""Key overlap and checks shared by the service and the offline maintenance job."""
from __future__ import annotations

import base64
import hashlib
import os

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF


class Unreadable(ValueError):
    """A stored value failed verification. Never include its contents or its key in this error."""


def write_v2() -> bool:
    # A rolling upgrade can first run the dual reader with old writers. Never downgrade existing v2 data.
    mode = os.environ.get("RECORD_ENCRYPTION_V2", "").strip().lower() or "off"
    if mode not in ("on", "off"):
        raise RuntimeError("RECORD_ENCRYPTION_V2 must be on or off")
    return mode == "on"


def decode(key: str) -> bytes:
    try:
        raw = base64.b64decode(key, altchars=b"-_", validate=True)
        if len(raw) == 32:
            return raw
    except ValueError:
        pass  # silent-ok: every malformed key gets the same error below, without the value
    raise RuntimeError("Invalid encryption key. Expected a Fernet key (32 random bytes in base64).")


def _parts(value: str) -> list[str]:
    return [part.strip() for part in value.split(",") if part.strip()]


def _derive(secret: bytes, label: bytes) -> bytes:
    return HKDF(hashes.SHA256(), 32, salt=None, info=label).derive(secret)


def validate_keys() -> None:
    """Before serving traffic or running maintenance, refuse reuse across all current and overlap keys.
    Recognise plain and encoded values and the application's local derivations. Randomness is an operator duty."""
    from core import config
    write_v2()
    if not config.IS_PRODUCTION:
        return
    env = os.environ
    encoded = [*config.FIELD_ENCRYPTION_KEYS, *_parts(config.MFA_ENCRYPTION_KEY),
               *_parts(env.get("AI_TOKEN_ENCRYPTION_KEY", ""))]
    if not _parts(config.MFA_ENCRYPTION_KEY):
        raise RuntimeError("MFA_ENCRYPTION_KEY must contain a Fernet key.")
    for key in encoded:
        decode(key)
    plain = [config.JWT_SECRET, *config.JWT_PREVIOUS_SECRETS, env.get("TRADEAPP_ORIGIN_SECRET"),
             env.get("PUBLIC_PDF_SECRET") or env.get("SECRET_KEY")]
    seen, derived = set(), set()
    for value in filter(None, [*plain, *encoded]):
        forms = {value.encode()}
        try:
            forms.add(base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True))
        except ValueError:  # silent-ok: a text signing or origin key need not be base64
            pass
        if len(value) == 64 and all(c in "0123456789abcdefABCDEF" for c in value):
            forms.add(bytes.fromhex(value))
        children = {digest for form in forms for digest in (
            _derive(form, b"tradeapp totp secret v1"), _derive(form, b"tradeapp field encryption v1"),
            hashlib.sha256(b"tradeapp-ai-tokens:" + form).digest(), hashlib.sha256(form).digest())}
        if forms & (seen | derived) or children & seen:
            raise RuntimeError("Production keys must be independent, including previous keys and local derivations.")
        seen.update(forms)
        derived.update(children)


class FactorKeys:
    """The first key writes. Earlier '1:token' records have no key id, so verify against each key."""
    def __init__(self, values: str, local_secret: str):
        keys = [decode(k) for k in _parts(values)]
        if values and not keys:
            raise RuntimeError("MFA_ENCRYPTION_KEY must contain a Fernet key.")
        keys = keys or [_derive(local_secret.encode(), b"tradeapp totp secret v1")]
        self.keys = {hashlib.sha256(k).hexdigest()[:16]: Fernet(base64.urlsafe_b64encode(k)) for k in keys}
        if len(self.keys) != len(keys):
            raise RuntimeError("MFA_ENCRYPTION_KEY contains duplicate key ids.")
        self.current = next(iter(self.keys))

    def seal(self, raw: bytes, *existing: str | None) -> str:
        token = self.keys[self.current].encrypt(raw).decode()
        versioned = write_v2() or any(isinstance(v, str) and v.startswith("2:") for v in existing)
        return f"2:{self.current}:{token}" if versioned else f"1:{token}"

    def read(self, sealed: str) -> tuple[bytes, str]:
        """Verified bytes and the key id that actually opened them, including for version one."""
        if isinstance(sealed, str):
            version, _, body = sealed.partition(":")
            kid, _, token = body.partition(":")
            if version == "1" and ":" not in body:
                token, candidates = body, self.keys
            elif version == "2" and kid in self.keys:
                candidates = (kid,)
            else:
                raise Unreadable()
            for candidate in candidates:
                try:
                    return self.keys[candidate].decrypt(token.encode()), candidate
                except InvalidToken:
                    continue
        raise Unreadable()
