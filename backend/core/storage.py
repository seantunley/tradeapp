"""Where uploaded photos, scans and generated PDFs live.

Owner decision (2 December 2026): Cloudinary is not used. In development, files stay in the database (base64 in the
document, as before when no host was configured); private Cloudflare R2 storage with short-lived links comes later
(SEC-04). These three functions are the only seam: R2 replaces their bodies, and no caller changes.
"""
from __future__ import annotations

from typing import Optional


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


def store_pdf(pdf_bytes: bytes, folder: str, public_id: Optional[str] = None) -> Optional[str]:
    """A link to a stored PDF, or None when PDFs aren't stored (now: they are re-rendered on request)."""
    return None
