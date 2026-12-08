"""Field encryption for the most sensitive values (SEC-03, decision SD-3): SA ID numbers and dealership bank account
numbers, with AES-256-GCM under a key held outside the database (FIELD_ENCRYPTION_KEY; SD-4: Railway's secret store,
with an offline escrow copy). A value is bound to its field (associated data), so a sealed value moved into another
field won't open there. Stored as "fe1:<key id>:<base64 of nonce + ciphertext>" in `<field>_enc`, never in the plain
field; bank account numbers also keep `<field>_last4` for a masked display. Several keys rotate: the first seals,
every listed key opens.

ponytail: no keyed hash for look-ups, because nothing searches by these values. Add an HMAC under a derived key when a
duplicate-ID check is built."""
from __future__ import annotations

import base64
import hashlib
import os
from typing import Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from core.config import FIELD_ENCRYPTION_KEYS, JWT_SECRET, logger

PREFIX = "fe1"
MASK = "••••"


def _decode(key: str) -> bytes:
    raw = base64.urlsafe_b64decode(key.replace("+", "-").replace("/", "_"))
    if len(raw) != 32:
        raise RuntimeError("FIELD_ENCRYPTION_KEY must be base64 of 32 random bytes.")
    return raw


# Local runs only derive one (production refuses to start without FIELD_ENCRYPTION_KEY, core.config).
KEYS = [_decode(k) for k in FIELD_ENCRYPTION_KEYS] or [
    HKDF(hashes.SHA256(), 32, salt=None, info=b"tradeapp field encryption v1").derive(JWT_SECRET.encode())]


def _kid(key: bytes) -> str:
    return hashlib.sha256(key).hexdigest()[:8]


def seal(value: str, field: str) -> str:
    nonce = os.urandom(12)
    sealed = AESGCM(KEYS[0]).encrypt(nonce, value.encode(), field.encode())
    return f"{PREFIX}:{_kid(KEYS[0])}:{base64.b64encode(nonce + sealed).decode()}"


def reveal(sealed: Optional[str], field: str) -> Optional[str]:
    """The plain value, or None (nothing stored, or it can't be opened: logged, never raised)."""
    if not sealed:
        return None
    try:
        prefix, kid, body = sealed.split(":")
        key = next(k for k in KEYS if _kid(k) == kid)
        if prefix != PREFIX:
            raise ValueError(prefix)
        raw = base64.b64decode(body)
        return AESGCM(key).decrypt(raw[:12], raw[12:], field.encode()).decode()
    except (StopIteration, ValueError, InvalidTag):
        logger.error("field_crypto: a %s value can't be decrypted (was FIELD_ENCRYPTION_KEY changed?)", field)
        return None


def seal_bytes(data: bytes, field: str) -> bytes:
    """`seal` for a file (#148: stored PDFs in R2): b"fe1:<key id>:" + nonce + ciphertext, no base64. `field` names the
    object, so a sealed file moved to another name won't open there."""
    nonce = os.urandom(12)
    return f"{PREFIX}:{_kid(KEYS[0])}:".encode() + nonce + AESGCM(KEYS[0]).encrypt(nonce, data, field.encode())


def open_bytes(sealed: bytes, field: str) -> bytes:
    """The file sealed by seal_bytes. Raises ValueError when it can't be opened (another name, a changed byte, an
    unknown key): a file is never half-trusted."""
    try:
        prefix, kid, body = sealed.split(b":", 2)
        key = next(k for k in KEYS if _kid(k) == kid.decode())
        if prefix != PREFIX.encode():
            raise ValueError("not sealed")
        return AESGCM(key).decrypt(body[:12], body[12:], field.encode())
    except (StopIteration, ValueError, UnicodeDecodeError, InvalidTag):
        raise ValueError(f"a sealed {field.split('/', 1)[0]} file can't be opened") from None


# Supplier documents sealed in place (#466, services/cartrust_store): the field keeps its name and holds "fe1:…".
CARTRUST_PDF = "cartrust.pdf_b64"          # the supplier's own report PDF, base64
CARTRUST_CERT = "cartrust.certificate_b64"  # the supplier's certificate PDF, base64 (#471)


def open_text(value, field: str):
    """A value sealed in place: its plain text (None when it can't be opened). A plain value (stored before sealing)
    as it is."""
    if isinstance(value, str) and value.startswith(PREFIX + ":"):
        return reveal(value, field)
    return value


def take(updates: dict, field: str, last4: bool = False) -> dict:
    """Moves a plain value out of a `$set` before it is written: sealed into `<field>_enc` (and `<field>_last4`), and
    returns the `$unset` for the plain field. A masked value sent back unchanged (a form pre-filled by `present`) is
    dropped; an empty one clears the stored value."""
    if field not in updates:
        return {}
    value = str(updates.pop(field) or "").strip()
    if value.startswith(MASK):
        return {}
    updates[f"{field}_enc"] = seal(value, field) if value else None
    if last4:
        updates[f"{field}_last4"] = value[-4:] if value else None
    return {field: ""}


def present(doc: dict, field: str) -> dict:
    """For a response: the sealed value removed, the plain field showing only the last 4 characters."""
    doc.pop(f"{field}_enc", None)
    last4 = doc.get(f"{field}_last4")
    doc[field] = f"{MASK} {last4}" if last4 else None
    return doc


# Plain values written before SEC-03 (or imported): (collection, field, keep the last 4 for display)
_PLAIN = (("users", "sa_id_number", False), ("users", "dealer_info.id_number", False),
          ("dealerships", "bank_account_no", True))


async def migrate(db) -> int:
    """At start-up, under the start-up lock: seals every plain value still stored. Idempotent (a sealed row no longer
    matches), so it is safe on every start. Returns how many values it sealed."""
    done = 0
    for coll, field, last4 in _PLAIN:
        for doc in await db[coll].find({field: {"$nin": [None, ""]}}, {"_id": 0}).to_list(100000):
            value = doc
            for part in field.split("."):
                value = (value or {}).get(part)
            updates = {field: value}
            unset = take(updates, field, last4)
            await db[coll].update_one({"id": doc["id"]}, {"$set": updates, "$unset": unset})
            done += 1
    if done:
        logger.info("field_crypto: sealed %d plain values (SEC-03)", done)
    return done
