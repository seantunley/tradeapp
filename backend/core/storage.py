"""Image and PDF storage on Cloudinary: photo checks and uploads."""
from __future__ import annotations

import logging
from typing import Optional

import cloudinary.uploader

from server import CLOUDINARY_ENABLED  # late import: loaded after server is defined


def _looks_like_base64_image(value) -> bool:
    """True if value is a base64 data URL (data:image/...;base64,....) that
    should be uploaded to Cloudinary. Ignores http(s) URLs and empty values."""
    if not value or not isinstance(value, str):
        return False
    if value.startswith("http://") or value.startswith("https://"):
        return False
    return value.startswith("data:image") or len(value) > 500


def _valid_front_photo(value):
    """Return `value` if it looks like a renderable photo (Cloudinary/https
    URL, or a base64 data URL big enough to be a real image), else None."""
    if not value or not isinstance(value, str):
        return None
    if value.startswith("http://") or value.startswith("https://"):
        return value
    # base64 payload — must be big enough to not be a 1x1 placeholder pixel
    return value if len(value) > 500 else None


def upload_image_to_cloudinary(
    value: Optional[str],
    folder: str,
    public_id: Optional[str] = None,
) -> Optional[str]:
    """Upload a base64 data-URL to Cloudinary and return the secure_url.

    - Returns the value unchanged if it is empty, already an https URL, or
      too small to be a real photo.
    - Returns None on upload failure (logs the error) so callers can decide
      to fall back to the original base64 payload if desired.
    """
    if not CLOUDINARY_ENABLED:
        return value
    if not _looks_like_base64_image(value):
        return value
    payload = value if value.startswith("data:") else f"data:image/jpeg;base64,{value}"
    try:
        params = {
            "folder": folder,
            "resource_type": "image",
            "overwrite": True,
            "unique_filename": public_id is None,
        }
        if public_id:
            params["public_id"] = public_id
        res = cloudinary.uploader.upload(payload, **params)
        return res.get("secure_url") or value
    except Exception as e:
        logging.getLogger(__name__).error(
            "Cloudinary upload failed (folder=%s, public_id=%s): %s",
            folder, public_id, e,
        )
        # Fall back to keeping the base64 payload so nothing is lost.
        return value


def upload_photos_dict_to_cloudinary(
    photos: Optional[dict],
    sub_id: str,
    folder: Optional[str] = None,
) -> Optional[dict]:
    """Upload every base64 photo in a submission's photos dict to Cloudinary
    and return a new dict with the same keys mapped to secure URLs."""
    if not photos or not isinstance(photos, dict):
        return photos
    if not CLOUDINARY_ENABLED:
        return photos
    out: dict = {}
    folder = folder or f"fourbuy/submissions/{sub_id}"
    for key, val in photos.items():
        if _looks_like_base64_image(val):
            out[key] = upload_image_to_cloudinary(val, folder, public_id=str(key))
        else:
            out[key] = val
    return out


def upload_pdf_bytes_to_cloudinary(
    pdf_bytes: bytes,
    folder: str,
    public_id: Optional[str] = None,
) -> Optional[str]:
    """Upload a PDF (raw bytes) to Cloudinary and return the secure_url.

    Used by the billing module (deposit request PDFs, invoice PDFs,
    statement PDFs). Returns None if Cloudinary isn't configured or the
    upload fails — the caller keeps a copy of the bytes so nothing is
    lost.
    """
    if not CLOUDINARY_ENABLED or not pdf_bytes:
        return None
    import base64
    data_url = "data:application/pdf;base64," + base64.b64encode(pdf_bytes).decode("ascii")
    try:
        params = {
            "folder": folder,
            "resource_type": "raw",
            "overwrite": True,
            "unique_filename": public_id is None,
        }
        if public_id:
            params["public_id"] = f"{public_id}.pdf"
        res = cloudinary.uploader.upload(data_url, **params)
        return res.get("secure_url")
    except Exception as e:
        logging.getLogger(__name__).error(
            "Cloudinary PDF upload failed (folder=%s, public_id=%s): %s",
            folder, public_id, e,
        )
        return None
