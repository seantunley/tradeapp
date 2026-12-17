"""Where uploaded photos, scans and generated PDFs live.

Owner decision (2 December 2026): Cloudinary is not used. Car photos (BLOBS) and stored PDFs (store_pdf/load_pdf)
go to private Cloudflare R2 when MEDIA_STORE=r2 (#148, core/r2.py), otherwise to the database as before; every
reader goes through this module, so no caller knows which. Drafts, dealer pictures, ad images and supplier PDFs go
through BLOBS too (core/photo_store and its holders). List screens read the small `thumbnail` made at submission time,
never the photos themselves (#160).
"""
from __future__ import annotations

import base64
import hashlib
import io
import os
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


async def store_pdf(pdf: bytes) -> dict:
    """The stored form of a generated PDF (core/stored_documents, #383), kept in its stored_documents row. With
    MEDIA_STORE=r2: a pointer, {"r2": "pdf/<sha256>"}, to the PDF sealed in R2 (#148). Otherwise the bytes themselves,
    base64: {"pdf_b64": ...}."""
    if pdfs_in_r2():
        from core.r2 import pdf_key
        key = pdf_key(hashlib.sha256(pdf).hexdigest())
        await documents().put(key, pdf, "application/pdf")
        return {"r2": key}
    return {"pdf_b64": base64.b64encode(pdf).decode("ascii")}


async def load_pdf(stored: dict) -> bytes:
    """The bytes of a PDF stored by store_pdf, wherever it was stored (whatever MEDIA_STORE says now). Raises when
    they can't be read; the caller builds the PDF again."""
    if "r2" in stored:
        docs = documents()
        got = docs and await docs.get(stored["r2"])
        if not got:
            raise LookupError("a stored PDF is in R2, which isn't configured or doesn't have it")
        return got[0]
    return base64.b64decode(stored["pdf_b64"])


# The photo a list row shows, in order of preference: the app's photo order (PHOTO_ORDER), so a card and the car it
# opens start on the same photo (#1275).
THUMBNAIL_SLOTS = ("front_quarter", "front", "driver_side", "passenger_side", "rear", "interior")
THUMBNAIL_EDGE = 480  # px, long edge: sharp on the largest list card (the phone row's hero image)


def _shrink(value: str) -> str:
    """A base64 photo as a small JPEG data URL."""
    return list_photo(base64.b64decode(value.split(",", 1)[-1], validate=False))


def list_photo(raw: bytes) -> str:
    """A photo's bytes as the small JPEG data URL list rows show."""
    with Image.open(io.BytesIO(raw)) as im:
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


class PostgresBlobs:
    """Photo bytes by key (#546), today in the database: one `photo_blobs` row per blob, base64 in JSON.

    The key is `<kind>/<content hash>` (kind: original, display), so the same bytes are stored once and a changed
    photo always has a new key. core.r2.R2Blobs (#148) has these same calls; core.photo_store is the only caller."""
    COLL = "photo_blobs"

    @property
    def _c(self):
        from core.db import db
        return db[self.COLL]

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        """Store `data` under `key` (content-addressed: a key already stored holds the same bytes, so it is kept)."""
        await self.put_many({key: (data, content_type)})

    async def put_many(self, blobs: dict) -> None:
        """One lookup for existing keys. Keep writes serial on the transaction's single connection."""
        if not blobs:
            return
        rows = await self._c.find({"id": {"$in": list(blobs)}}, {"_id": 0, "id": 1}).to_list(len(blobs))
        present = {r["id"] for r in rows}
        for key, (data, content_type) in blobs.items():
            if key not in present:
                await self._c.update_one({"id": key}, {"$set": {"type": content_type, "size": len(data),
                                                                "data": base64.b64encode(data).decode("ascii")}},
                                         upsert=True)

    async def get_many(self, keys) -> dict:
        """{key: (bytes, content type)} for the keys stored."""
        keys = sorted(set(keys))
        if not keys:
            return {}
        rows = await self._c.find({"id": {"$in": keys}}, {"_id": 0, "id": 1, "type": 1, "data": 1}).to_list(len(keys))
        return {r["id"]: (base64.b64decode(r["data"]), r["type"]) for r in rows}

    async def get(self, key: str):
        return (await self.get_many([key])).get(key)

    async def delete(self, keys) -> None:
        if keys:
            await self._c.delete_many({"id": {"$in": sorted(set(keys))}})

    async def keys(self) -> set:
        return {r["id"] for r in await self._c.find({}, {"_id": 0, "id": 1}).to_list(None)}

    async def exists(self, key: str) -> bool:
        return bool(await self._c.find_one({"id": key}, {"_id": 0, "id": 1}))


class Tiered:
    """Two stores as one, while files move between them (#148): writes go to `first`; a read tries `first`, then
    `then` for what `first` hasn't got. So the switch can be flipped either way at any time and every file stays
    readable: before the copy has finished, and after a switch back (rollback). Deletes and listings cover both."""
    COLL = PostgresBlobs.COLL

    def __init__(self, first, then):
        self.first, self.then = first, then

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        await self.first.put(key, data, content_type)

    async def put_many(self, blobs: dict) -> None:
        await self.first.put_many(blobs)

    async def get_many(self, keys) -> dict:
        keys = set(keys)
        got = await self.first.get_many(keys)
        if rest := keys - got.keys():
            got |= await self.then.get_many(rest)
        return got

    async def get(self, key: str):
        return (await self.get_many([key])).get(key)

    async def exists(self, key: str) -> bool:
        return await self.first.exists(key) or await self.then.exists(key)

    async def delete(self, keys) -> None:
        keys = set(keys or ())
        await self.first.delete(keys)
        await self.then.delete(keys)

    async def keys(self) -> set:
        return await self.first.keys() | await self.then.keys()


# Where files are written (#148): "postgres" (the default; Neon) or "r2" (private Cloudflare R2, core/r2.py). Read once
# at start-up. With R2 configured, files are read from both whichever is chosen (Tiered).
MEDIA_STORE = (os.environ.get("MEDIA_STORE") or "postgres").strip().lower()
_R2: dict = {}


def r2_problem() -> Optional[str]:
    """What stops R2 being used, or None when it is configured."""
    from core import r2
    if miss := r2.missing():
        return ", ".join(miss) + " not set"
    return r2.endpoint_problem()


def r2_store(namespace: str):
    """The R2 store for one file type (one per namespace and process, so its connections are reused), or None when
    R2 isn't configured. A later file type is one more namespace here (#148, stage 2). Every file in R2 is sealed."""
    if r2_problem():
        return None
    if namespace not in _R2:
        from core.r2 import R2Blobs
        _R2[namespace] = R2Blobs(namespace)
    return _R2[namespace]


def documents():
    """Stored PDFs in R2, or None without R2."""
    return r2_store("documents")


def pdfs_in_r2() -> bool:
    """Whether new stored PDFs go to R2: MEDIA_STORE=r2 and R2 configured."""
    return MEDIA_STORE == "r2" and documents() is not None


def configuration_problem() -> Optional[str]:
    """For the start-up report (System Log): why files are not where MEDIA_STORE asks, or None."""
    if MEDIA_STORE not in ("postgres", "r2"):
        return "MEDIA_STORE must be postgres or r2; files stay in Postgres"
    if MEDIA_STORE == "r2" and (why := r2_problem()):
        return f"MEDIA_STORE=r2 but R2 can't be used ({why}): files stay in Postgres"
    return None


def _photo_store():
    pg, r2 = PostgresBlobs(), r2_store("photos")
    if r2 is None:
        return pg
    return Tiered(r2, pg) if MEDIA_STORE == "r2" else Tiered(pg, r2)


BLOBS = _photo_store()
