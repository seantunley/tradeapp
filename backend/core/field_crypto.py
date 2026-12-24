"""Field encryption for the most sensitive values (SEC-03, decision SD-3): SA ID numbers and dealership bank account
numbers, with AES-256-GCM under a key held outside the database (FIELD_ENCRYPTION_KEY; SD-4: Railway's secret store,
with an offline escrow copy). With version two enabled, identity and bank values authenticate their collection,
id, tenant and field. The default writer retains version one compatibility for new values.
Stored as "fe1" or "fe2", the key id and base64 of nonce + ciphertext in `<field>_enc`, never in the plain
field; bank account numbers also keep `<field>_last4` for a masked display. Several keys rotate: the first seals,
every listed key opens.

ponytail: no keyed hash for look-ups, because nothing searches by these values. Add an HMAC under a derived key when a
duplicate-ID check is built."""
from __future__ import annotations

import base64
import hashlib
import json
import os
from typing import Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from core.config import FIELD_ENCRYPTION_KEYS, JWT_SECRET, logger
from core.keyrings import Unreadable, decode, write_v2
from core.media_refs import open_file

PREFIX = "fe1"
RECORD_PREFIX = "fe2"
MASK = "••••"


# Local runs only derive one (production refuses to start without FIELD_ENCRYPTION_KEY, core.config).
KEYS = [decode(k) for k in FIELD_ENCRYPTION_KEYS] or [
    HKDF(hashes.SHA256(), 32, salt=None, info=b"tradeapp field encryption v1").derive(JWT_SECRET.encode())]


def _kid(key: bytes) -> str:
    return hashlib.sha256(key).hexdigest()[:8]


if len({_kid(k) for k in KEYS}) != len(KEYS):
    raise RuntimeError("FIELD_ENCRYPTION_KEY contains duplicate key ids.")


def _seal(value: str, aad: bytes, version: str) -> str:
    nonce = os.urandom(12)
    sealed = AESGCM(KEYS[0]).encrypt(nonce, value.encode(), aad)
    return f"{version}:{_kid(KEYS[0])}:{base64.b64encode(nonce + sealed).decode()}"


def seal(value: str, field: str) -> str:
    """Existing file and report contracts use a separate name as their context."""
    return _seal(value, field.encode(), PREFIX)


def _open(sealed: str, aad: bytes, version: str) -> str:
    try:
        prefix, kid, body = sealed.split(":")
        if prefix != version:
            raise ValueError()
        key = next(k for k in KEYS if _kid(k) == kid)
        raw = base64.b64decode(body, validate=True)
        if len(raw) < 28:
            raise ValueError()
        return AESGCM(key).decrypt(raw[:12], raw[12:], aad).decode()
    except (AttributeError, StopIteration, TypeError, ValueError, InvalidTag):
        logger.error("field_crypto: stored value failed verification")
        raise Unreadable() from None


def _context(collection: str, doc: dict, field: str) -> bytes:
    identifier = doc.get("id")
    tenant = identifier if collection == "dealerships" else doc.get("dealership_id")
    if not isinstance(identifier, str) or not identifier or (tenant is not None and not isinstance(tenant, str)):
        raise Unreadable("Missing record context")
    # A fixed, typed sequence prevents collisions even when an identifier contains delimiters.
    return json.dumps([RECORD_PREFIX, collection, identifier, tenant, field], separators=(",", ":")).encode()


def seal_record(value: str, collection: str, doc: dict, field: str) -> str:
    context = _context(collection, doc, field)
    current = get(doc, field + "_enc")
    if write_v2() or (isinstance(current, str) and current.startswith(RECORD_PREFIX + ":")):
        return _seal(value, context, RECORD_PREFIX)
    return seal(value, field)


def reveal_record(sealed: str, collection: str, doc: dict, field: str) -> str:
    """Legacy reads are selected only by their version. A failed record check never retries another context."""
    context = _context(collection, doc, field)
    if isinstance(sealed, str) and sealed.startswith(PREFIX + ":"):
        return _open(sealed, field.encode(), PREFIX)
    return _open(sealed, context, RECORD_PREFIX)


def rebind(collection: str, doc: dict, moved: dict) -> dict:
    """A legitimate move (#363): the `$set` that re-seals each record-bound value of `doc` under the record's new
    identity or dealership in `moved`. A version one value is bound only to its field and stays as it is. Raises
    Unreadable when a value fails verification under its current context; nothing is re-sealed then."""
    updates = {}
    for owner, field, _ in FIELDS:
        sealed = get(doc, field + "_enc") if owner == collection else None
        if isinstance(sealed, str) and sealed.startswith(RECORD_PREFIX + ":"):
            text = reveal_record(sealed, collection, doc, field)
            updates[field + "_enc"] = _seal(text, _context(collection, moved, field), RECORD_PREFIX)
    return updates


def reveal(sealed: Optional[str], field: str) -> Optional[str]:
    """The plain value, or None (nothing stored, or it can't be opened: logged, never raised)."""
    if not sealed:
        return None
    try:
        return _open(sealed, field.encode(), PREFIX)
    except Unreadable:  # _open logged the error. Report readers handle an unavailable document.
        return None


def seal_bytes(data: bytes, field: str) -> bytes:
    """`seal` for a file (#148: every file in R2): b"fe1:<key id>:" + nonce + ciphertext, no base64. `field` names the
    object, so a sealed file moved to another name won't open there."""
    nonce = os.urandom(12)
    return f"{PREFIX}:{_kid(KEYS[0])}:".encode() + nonce + AESGCM(KEYS[0]).encrypt(nonce, data, field.encode())


LABEL = len(PREFIX) + 1 + 8 + 1  # the bytes in front of a sealed file that name its key


def label_kid(label: bytes) -> Optional[str]:
    """The id of the key a sealed file's first bytes name, or None when they are not a sealed file's."""
    prefix, _, rest = label[:LABEL].partition(b":")
    return rest[:8].decode("ascii", "replace") if prefix == PREFIX.encode() and rest[8:9] == b":" else None


def open_bytes(sealed: bytes, field: str) -> bytes:
    """The file sealed by seal_bytes. Raises ValueError when it can't be opened (another name, a changed byte, an
    unknown key): a file is never half-trusted."""
    return open_file(sealed, field, KEYS, PREFIX)


# Supplier documents sealed in place (#466, services/cartrust_store): the field keeps its name and holds "fe1:…".
CARTRUST_PDF = "cartrust.pdf_b64"          # the supplier's own report PDF, base64
CARTRUST_CERT = "cartrust.certificate_b64"  # the supplier's certificate PDF, base64 (#471)


def open_text(value, field: str):
    """A value sealed in place: its plain text (None when it can't be opened). A plain value (stored before sealing)
    as it is."""
    if isinstance(value, str) and value.startswith(PREFIX + ":"):
        return reveal(value, field)
    return value


def take(updates: dict, field: str, *, collection: str, doc: dict, last4: bool = False) -> dict:
    """Moves a plain value out of a `$set` before it is written: sealed into `<field>_enc` (and `<field>_last4`), and
    returns the `$unset` for the plain field. A masked value sent back unchanged (a form pre-filled by `present`) is
    dropped; an empty one clears the stored value."""
    if field not in updates:
        return {}
    value = str(updates.pop(field) or "").strip()
    if value.startswith(MASK):
        return {}
    updates[f"{field}_enc"] = seal_record(value, collection, doc, field) if value else None
    if last4:
        updates[f"{field}_last4"] = value[-4:] if value else None
    return {field: ""}


def present(doc: dict, field: str) -> dict:
    """For a response: the sealed value removed, the plain field showing only the last 4 characters."""
    doc.pop(f"{field}_enc", None)
    last4 = doc.get(f"{field}_last4")
    doc[field] = f"{MASK} {last4}" if last4 else None
    return doc


async def bank_change(db, dealership_id: str, updates: dict, stored: Optional[dict] = None) -> tuple[dict, dict]:
    """Return the update filter and unset patch. Only a real number replacement in compatibility mode needs
    the previous ciphertext. Match that exact value so a concurrent upgrade can never be downgraded."""
    match = {"id": dealership_id}
    value = str(updates.get("bank_account_no") or "").strip()
    if value and not value.startswith(MASK) and not write_v2():
        if stored is None:
            stored = await db.dealerships.find_one(match, {"_id": 0, "bank_account_no_enc": 1})
        match["bank_account_no_enc"] = (stored or {}).get("bank_account_no_enc")
    return match, take(updates, "bank_account_no", collection="dealerships", doc=match, last4=True)


# Plain values written before SEC-03 (or imported): (collection, field, keep the last 4 for display)
FIELDS = (("users", "sa_id_number", False), ("users", "dealer_info.id_number", False),
          ("dealerships", "bank_account_no", True))


def get(doc: dict, path: str):
    for part in path.split("."):
        if doc is None:
            return None
        if not isinstance(doc, dict):
            raise Unreadable("Invalid stored field")
        doc = doc.get(part)
    return doc


def legacy_value(value) -> str:
    """Migration never interprets a mask, malformed value or whitespace as an instruction to erase."""
    if isinstance(value, bool) or not isinstance(value, (str, int)) or not str(value).strip() or str(value).strip().startswith(MASK):
        raise Unreadable("Invalid plain field")
    return str(value).strip()


async def migrate(db) -> int:
    """At start-up, under the start-up lock: seals every plain value still stored. Idempotent (a sealed row no longer
    matches), so it is safe on every start. Returns how many values it sealed."""
    done = 0
    for coll, field, last4 in FIELDS:
        encrypted = field + "_enc"
        projection = {"id": 1, "dealership_id": 1, field: 1, encrypted: 1}
        async for doc in db[coll].find({field: {"$nin": [None, ""]}}, projection):
            try:
                value = get(doc, field)
                text = legacy_value(value)
                if get(doc, encrypted) is not None:
                    raise Unreadable("Conflicting copies")
                updates = {field: text}
                unset = take(updates, field, collection=coll, doc=doc, last4=last4)
            except Unreadable:
                logger.error("field_crypto: plain value needs manual verification")
                continue
            match = {"_id": doc["_id"], "id": doc["id"], "dealership_id": doc.get("dealership_id"),
                     field: value, encrypted: None}
            result = await db[coll].update_one(match, {"$set": updates, "$unset": unset})
            done += result.modified_count
    if done:
        logger.info("field_crypto: sealed %d plain values (SEC-03)", done)
    return done
