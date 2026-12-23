"""What an uploaded image value may be, and which image links the server may fetch.

A photo arrives as base64 (a data URL, or raw base64 from older clients) and is stored as it is (core/storage.py).
A link is accepted only for a host named in IMAGE_URL_HOSTS (none by default): a photo field must never make the server
call an address the sender chose.
"""
from __future__ import annotations

import os
from typing import Optional
from urllib.parse import urlsplit

MAX_IMAGE_CHARS = int(os.environ.get("MAX_IMAGE_CHARS", str(8 * 1024 * 1024)))  # one photo, as base64 text
MAX_PHOTOS = 12       # main photo slots on one submission (the app sends six)
MAX_RECON_PHOTOS = 5  # per reconditioning item


def image_hosts() -> frozenset[str]:
    """Hosts whose https image links are stored and fetched: IMAGE_URL_HOSTS (comma-separated) only. The old Cloudinary
    host went with #148 (it holds no files, owner, 16 December 2026), so by default no link is accepted or fetched."""
    extra = (h.strip().lower() for h in os.environ.get("IMAGE_URL_HOSTS", "").split(","))
    return frozenset(h for h in extra if h)


def fetchable_image_url(value) -> Optional[str]:
    """`value` if it is an https link to an allowed image host, with no credentials or unusual port; else None."""
    if not isinstance(value, str) or len(value) > 2000:
        return None
    try:
        u = urlsplit(value)
        port = u.port
    except ValueError:
        return None
    if u.scheme != "https" or u.username or u.password or port not in (None, 443):
        return None
    return value if (u.hostname or "").lower() in image_hosts() else None


def listed_photo(value) -> Optional[str]:
    """A list photo as someone who may open the car sees it: image data, or an imported car's link to an allowed image
    host. Any other link is left out. Give Cover passes on no link at all (core.cover_view)."""
    if isinstance(value, str) and value.startswith("data:image/"):
        return value
    return fetchable_image_url(value)


def check_image_value(value, what: str) -> None:
    """Raise ValueError unless `value` is empty, base64 image data within the size limit, or an allowed image link."""
    if value in (None, ""):
        return
    if not isinstance(value, str):
        raise ValueError(f"{what} must be an image")
    if len(value) > MAX_IMAGE_CHARS:
        raise ValueError(f"{what} is too large; please retake it or use a smaller image")
    if value.startswith("data:"):
        if not value.startswith("data:image/"):
            raise ValueError(f"{what} must be an image")
        return
    if "://" in value[:2100] or value.startswith(("//", "\\\\")):
        if not fetchable_image_url(value):
            raise ValueError(f"{what} must be an uploaded image, not a link")
