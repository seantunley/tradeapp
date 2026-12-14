"""Optional, per-request reuse of images on authorised dealer list rows (#586).

The Accept parameter contains only opaque content fingerprints. It never selects rows,
grants access or causes an image lookup. Unknown clients receive the original response.
"""
import hashlib
import re


_PREFIX = "application/json; thumbs=v1"
_KEY = re.compile("[0-9a-f]{32}")
_MAX_KEYS = 96
_MAX_IMAGE = 256 * 1024


def reuse_thumbnails(rows: list[dict], field: str, accept: str | None, user_id: str) -> None:
    """Run after scope, pagination and any route-specific image sanitisation."""
    if not isinstance(accept, str) or len(accept) > len(_PREFIX) + 33 * _MAX_KEYS:
        return
    mode, *keys = accept.split(".")
    if mode != _PREFIX or any(not _KEY.fullmatch(key) for key in keys):
        return
    known = set(keys)
    # Only tag a bounded window. Outside it every image keeps travelling inline.
    remaining = 4 * 1024 * 1024
    tagged = 0
    for row in rows:
        image = row.get(field)
        if not isinstance(image, str) or len(image) > min(remaining, _MAX_IMAGE) or not image.startswith("data:image/"):
            continue
        # Different cars or readers need independent keys, even for identical pictures.
        key = hashlib.sha256(f"{user_id}\0{row['id']}\0{image}".encode()).hexdigest()[:32]
        row["thumbnail_key"] = key
        if key in known:
            row[field] = None
        remaining -= len(image)
        tagged += 1
        if tagged == _MAX_KEYS:
            break
