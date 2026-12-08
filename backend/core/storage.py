"""Where uploaded photos, scans and generated PDFs live.

Owner decision (2 December 2026): Cloudinary is not used. In development, files stay in the database (base64 in the
document, as before when no host was configured); private Cloudflare R2 storage with short-lived links comes later
(SEC-04). These three functions are the only seam: R2 replaces their bodies, and no caller changes. List screens read
the small `thumbnail` made at submission time, never the photos themselves (#160).
"""
from __future__ import annotations

import base64
import io
from typing import Optional

from PIL import Image, ImageOps


def _looks_like_base64_image(value) -> bool:
    """True if value is a base64 image (a data URL, or long raw base64), not an http(s) link or empty."""
    if not value or not isinstance(value, str):
        return False
    if value.startswith("http://") or value.startswith("https://"):
        return False
    return value.startswith("data:image") or len(value) > 500


def _valid_front_photo(value):
    """`value` if it looks like a renderable photo (an https link, or base64 big enough to be a real image)."""
    if not value or not isinstance(value, str):
        return None
    if value.startswith("http://") or value.startswith("https://"):
        return value
    return value if len(value) > 500 else None  # not a 1x1 placeholder pixel


def store_image(value: Optional[str], folder: str, public_id: Optional[str] = None) -> Optional[str]:
    """The stored form of an image: for now the value itself, kept in the database. `folder` and `public_id` name
    where R2 will put it."""
    return value


def store_photos(photos: Optional[dict], sub_id: str, folder: Optional[str] = None) -> Optional[dict]:
    """A submission's photos dict, stored: for now kept in the database as it is."""
    return photos


def store_pdf(pdf: bytes, key: str) -> dict:
    """The stored form of a generated PDF (core/stored_documents, #383): for now the bytes themselves, base64, kept
    in its stored_documents row. `key` names where private storage (#148) will put it; then this returns a pointer."""
    return {"pdf_b64": base64.b64encode(pdf).decode("ascii")}


def load_pdf(stored: dict) -> bytes:
    """The bytes of a PDF stored by store_pdf."""
    return base64.b64decode(stored["pdf_b64"])


# The photo a list row shows, in order of preference.
THUMBNAIL_SLOTS = ("front", "front_quarter", "driver_side", "passenger_side", "rear", "interior")
THUMBNAIL_EDGE = 480  # px, long edge: sharp on the largest list card (the phone row's hero image)


def _shrink(value: str) -> str:
    """A base64 photo as a small JPEG data URL."""
    with Image.open(io.BytesIO(base64.b64decode(value.split(",", 1)[-1], validate=False))) as im:
        im.draft("RGB", (THUMBNAIL_EDGE, THUMBNAIL_EDGE))  # JPEGs decode straight at a reduced size
        small = ImageOps.exif_transpose(im).convert("RGB")
        small.thumbnail((THUMBNAIL_EDGE, THUMBNAIL_EDGE))
        out = io.BytesIO()
        small.save(out, "JPEG", quality=72, optimize=True)
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode()


def thumbnail(photos) -> Optional[str]:
    """The `thumbnail` list rows show instead of reading every photo (#160): the first real photo, as a small JPEG.
    An https link (imported data) is kept as it is. None when there is no usable photo."""
    if not isinstance(photos, dict):
        return None
    for slot in THUMBNAIL_SLOTS:
        value = _valid_front_photo(photos.get(slot))
        if not value:
            continue
        if value.startswith(("http://", "https://")):
            return value
        try:
            return _shrink(value)
        except (OSError, ValueError, Image.DecompressionBombError):
            continue  # not a decodable image: try the next slot
    return None
