"""The file references shared by live storage, its sweep and offline recovery checks. No storage clients."""
import hashlib

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

MEDIA = "submission_media"
USER_MEDIA = "user_media"
UPLOADS = "photo_uploads"
# A photo_uploads row with this id prefix holds files for a write in progress (#923), not a dealer's upload: the sweep
# keeps its files, but they may not be stored yet, so recovery checks don't require them. Never an `upload:` ref.
HOLD_PREFIX = "hold-"
# Only server-controlled references on these rows. Draft text can contain arbitrary dictionaries.
ROW_REFS = {"submission_drafts": "media", "advertising_slots": "image_ref", "helpdesk_images": "image_ref"}


def open_file(sealed: bytes, field: str, keys: list[bytes], prefix: str = "fe1") -> bytes:
    """Authenticate using the complete object name. The caller supplies its own keyring."""
    try:
        version, kid, body = sealed.split(b":", 2)
        if version != prefix.encode() or len(body) < 28:
            raise ValueError()
        key = next(k for k in keys if hashlib.sha256(k).hexdigest()[:8].encode() == kid)
        return AESGCM(key).decrypt(body[:12], body[12:], field.encode())
    except (StopIteration, ValueError, InvalidTag):
        raise ValueError(f"a sealed {field.split('/', 1)[0]} file can't be opened") from None


def is_hold(doc: dict) -> bool:
    return isinstance(doc, dict) and str(doc.get("id") or "").startswith(HOLD_PREFIX)


def blob_key(kind: str, data: bytes) -> str:
    return f"{kind}/{hashlib.sha256(data).hexdigest()[:40]}"


def keys(doc, *, strict: bool = False) -> set:
    """Originals, display copies and pending thumbnails, including nested inspection and reconditioning photos."""
    out = set()
    if isinstance(doc, list):
        for item in doc:
            out |= keys(item, strict=strict)
    elif isinstance(doc, dict):
        if strict:
            for kind in ("original", "display", "thumb_key"):
                if kind not in doc:
                    continue
                value = doc.get(kind) if kind == "thumb_key" else (doc.get(kind) or {}).get("key")
                folder = "thumb" if kind == "thumb_key" else kind
                if not isinstance(value, str) or not value.startswith(folder + "/"):
                    raise ValueError()
        out |= {doc[k]["key"] for k in ("original", "display") if isinstance(doc.get(k), dict) and doc[k].get("key")}
        if isinstance(doc.get("thumb_key"), str):
            out.add(doc["thumb_key"])
        for item in doc.values():
            out |= keys(item, strict=strict)
    return out
