"""Legacy Cloudinary photos (#148, part 1): copy every one into our own photo store and point its record there.

Records imported from the original app can still name a photo by a public, permanent https://res.cloudinary.com link.
The photo store keeps such a link as an entry of its own, {"url": link} (core/photo_store._entry), and shows it as it
is: on car pages, in PDFs, and through the cover view's pass-through (core/cover_view._image). This module ends that:

* `inventory` counts, per table and top-level field, every row whose text still contains a Cloudinary link, inside
  Postgres (a LIKE over each table's stored text; only names and counts come back, never a value). Run before and
  after an import, it shows what is left and where.
* `import_all` downloads each linked photo once, from Cloudinary only (https, the legacy path shape, no redirects, a
  size limit), keeps it only if it decodes as an image, makes the same entry a fresh upload gets (an original and a
  WebP display copy, through core.storage.BLOBS, so R2 when MEDIA_STORE=r2, sealed), and swaps the entry in place on
  the row, under the row's lock and then the sweep lock (as every photo write takes them), only if the row still
  holds exactly what was read. Other keys on the entry (a panel photo's `capture`) are kept.

Holders: car photo manifests (submission_media: photos, disc, panel and reconditioning photos), people's pictures
(user_media), advertising slots (image_ref, AD_EDGE display copy), and the same manifests and rows inside trash
entries, so a restored car brings our copy back, not the link. A car whose list `thumbnail` is a Cloudinary link gets
a fresh one from its imported photos. Drafts keep a link in the dealer's own form data (draft_photos.spots never
stores one), and any record not yet moved off its row holds links the photo move hasn't reached: both show in the
inventory and are left to the photo move or the draft's own next save.

A link Cloudinary answers 404 or 410 for is gone for good: it is left as it is and counted, so nothing is lost
silently. Any other failure is counted as failed and tried again on the next run. Nothing here deletes anything,
on Cloudinary or here. Removing the pass-through, the image host and the privacy-policy row comes after an import
that leaves the inventory empty (a later change), and deleting the Cloudinary account's files is the owner's step.

Cost: one download per distinct link per run (Cloudinary bandwidth), one display copy each (CPU, off the event loop),
one write per row changed. The inventory reads each table's text once, in Postgres. Nothing runs at start-up or on a
request: only scripts/cloudinary_import.py calls this.
"""
from __future__ import annotations

import asyncio
import base64
import copy
import io
import logging
import re
from collections import Counter
from typing import Awaitable, Callable, Optional
from urllib.parse import urlsplit

import httpx
from PIL import Image

from core import photo_store
from core.db import db
from core.media_refs import MEDIA, USER_MEDIA

logger = logging.getLogger(__name__)

HOST = "res.cloudinary.com"
MARK = "%res.cloudinary.com%"
_PATH = re.compile(r"/[\w-]+/image/upload/[\w\-./,%]+")  # core/cover_view._LEGACY_CLOUDINARY: the shape shown today
MAX_BYTES = 25 * 1024 * 1024  # one legacy photo at most; anything larger is refused, not truncated
MAX_PIXELS = photo_store.MAX_PIXELS
FETCHES = 4  # downloads at once
_KEEP = {"JPEG": "jpeg", "PNG": "png", "WEBP": "webp"}  # stored as they came; any other image is saved as JPEG
ADS = "advertising_slots"
AD_FIELD = "image_ref"


class Gone(Exception):
    """Cloudinary no longer has the file (404 or 410): definitive, not retried."""


class NotImage(Exception):
    """The file isn't an image this store keeps."""


def legacy_link(value) -> Optional[str]:
    """`value` if it is a Cloudinary image link of the shape the app shows (https, no credentials, port or query),
    else None. Only these are ever fetched."""
    if not isinstance(value, str) or len(value) > 1000:
        return None
    try:
        u = urlsplit(value.strip())
        port = u.port
    except ValueError:
        return None
    if u.scheme != "https" or (u.hostname or "").lower() != HOST or u.username or u.password or port not in (None, 443):
        return None
    return value if _PATH.fullmatch(u.path) and not u.query and not u.fragment else None


def _is_link_entry(v) -> bool:
    return isinstance(v, dict) and "original" not in v and legacy_link(v.get("url")) is not None


def links_in(doc) -> set:
    """Every legacy link named by a {"url": link} photo entry anywhere in `doc`."""
    out = set()
    if isinstance(doc, list):
        for item in doc:
            out |= links_in(item)
    elif isinstance(doc, dict):
        if _is_link_entry(doc):
            out.add(doc["url"])
        else:
            for item in doc.values():
                out |= links_in(item)
    return out


def swapped(doc, entries: dict):
    """A copy of `doc` with each {"url": link} entry whose link is in `entries` replaced by our entry for it (keeping
    the entry's other keys). Anything else is left exactly as it is."""
    if isinstance(doc, list):
        return [swapped(item, entries) for item in doc]
    if isinstance(doc, dict):
        if _is_link_entry(doc) and doc["url"] in entries:
            return {**{k: v for k, v in doc.items() if k != "url"}, **copy.deepcopy(entries[doc["url"]])}
        return {k: swapped(v, entries) for k, v in doc.items()}
    return doc


# ----------------------------------------------------------------------------- what is left, inside Postgres

async def inventory() -> dict:
    """{table: {"rows": n, "fields": {top-level field: rows}}} for every table holding a Cloudinary link anywhere in its
    stored text. Counts only, computed in Postgres."""
    import docstore
    pool = await db.client._pool.get()
    await db._ensure_schema(pool)
    schema = db._schema
    out = {}
    async with docstore._acquire(pool) as conn:
        tables = [r["table_name"] for r in await conn.fetch(
            "SELECT t.table_name FROM information_schema.tables t JOIN information_schema.columns c "
            "ON c.table_schema = t.table_schema AND c.table_name = t.table_name AND c.column_name = 'raw' "
            "WHERE t.table_schema = $1 AND t.table_type = 'BASE TABLE' ORDER BY t.table_name", schema)]
        for t in tables:
            tbl = f"{docstore._ident(schema)}.{docstore._ident(t)}"
            rows = await conn.fetch(
                f"SELECT e.key AS field, count(*) AS n FROM {tbl} s, jsonb_each(s.doc) e "
                f"WHERE s.raw LIKE $1 AND e.value::text LIKE $1 GROUP BY e.key ORDER BY e.key", MARK)
            if rows:
                total = await conn.fetchval(f"SELECT count(*) FROM {tbl} WHERE raw LIKE $1", MARK)
                out[t] = {"rows": total, "fields": {r["field"]: r["n"] for r in rows}}
    return out


# ----------------------------------------------------------------------------- fetching, once per link

def _decoded(raw: bytes) -> str:
    """A data URL for `raw` if it is an image this store keeps (JPEG, PNG and WebP as they came, other images as
    JPEG), else NotImage. Checked before any full decode (pixel limit)."""
    try:
        with Image.open(io.BytesIO(raw)) as im:
            if im.width * im.height > MAX_PIXELS:
                raise NotImage("too many pixels")
            fmt = im.format
            if fmt in _KEEP:
                im.verify()
                return f"data:image/{_KEEP[fmt]};base64," + base64.b64encode(raw).decode("ascii")
            im.seek(0)
            out = io.BytesIO()
            im.convert("RGB").save(out, "JPEG", quality=90)
            return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode("ascii")
    except NotImage:
        raise
    except Exception as e:  # noqa: BLE001  (a PDF, HTML, a truncated file: anything PIL can't read)
        raise NotImage(type(e).__name__) from None


async def _only_cloudinary(request: httpx.Request) -> None:
    if not legacy_link(str(request.url)):
        raise httpx.UnsupportedProtocol("only Cloudinary image links are fetched")


def http_fetcher() -> tuple[Callable[[str], Awaitable[bytes]], Callable[[], Awaitable[None]]]:
    """(fetch, close): fetch(link) -> bytes from Cloudinary, or Gone / an exception."""
    client = httpx.AsyncClient(timeout=httpx.Timeout(20.0), follow_redirects=False,
                               limits=httpx.Limits(max_connections=FETCHES),
                               event_hooks={"request": [_only_cloudinary]})

    async def fetch(link: str) -> bytes:
        async with client.stream("GET", link) as r:
            if r.status_code in (404, 410):
                raise Gone()
            r.raise_for_status()
            if int(r.headers.get("content-length") or 0) > MAX_BYTES:
                raise NotImage("too large")
            body = bytearray()
            async for chunk in r.aiter_bytes():
                body += chunk
                if len(body) > MAX_BYTES:
                    raise NotImage("too large")
            return bytes(body)

    return fetch, client.aclose


class _Run:
    """One import. A link that failed is not tried again in the same run; the bytes of one that imported are held
    only until its row is written (one row's photos in memory at once), so a link two rows share (a car and its
    thumbnail's trash copy, say) is downloaded again for the second."""

    def __init__(self, fetch):
        self.fetch, self.gate = fetch, asyncio.Semaphore(FETCHES)
        self.values: dict = {}   # link -> data URL, for the row being written
        self.outcome: dict = {}  # link -> "imported" | "gone" | "not_image" | "failed"

    async def _one(self, link: str) -> None:
        if self.outcome.get(link, "imported") != "imported" or link in self.values:
            return
        try:
            async with self.gate:
                raw = await self.fetch(link)
            self.values[link] = await asyncio.to_thread(_decoded, raw)
            self.outcome[link] = "imported"
        except Gone:
            self.outcome[link] = "gone"
        except NotImage:
            self.outcome[link] = "not_image"
        except Exception as e:  # noqa: BLE001  (network, 5xx: counted, tried again next run; never the link in a log)
            logger.warning("legacy image import: a download failed (%s)", type(e).__name__)
            self.outcome[link] = "failed"

    async def entries(self, links: set, edge: Optional[int] = None) -> tuple[dict, dict]:
        """({link: entry}, blobs) for the links that imported."""
        await asyncio.gather(*(self._one(link) for link in links))
        ok = {link: self.values.pop(link) for link in links if link in self.values}
        if not ok:
            return {}, {}
        prepared = await photo_store.prepare_values(ok, edge=edge)
        return prepared["set"], prepared["blobs"]


# ----------------------------------------------------------------------------- swapping, one row at a time

async def _swap_row(run: _Run, coll: str, key: str, row_id, fields: tuple, edge: Optional[int] = None,
                    thumbnail: bool = False) -> int:
    """Import the links in `fields` of one row (`key` = `row_id`) and swap them in, if the row still holds what was
    read. Returns the number of entries swapped (0 when nothing imported or the row changed meanwhile: the next run
    tries again)."""
    import docstore
    before = await db[coll].find_one({key: row_id}, {"_id": 0, **{f: 1 for f in fields}})
    if not before:
        return 0
    links = set().union(*(links_in(before.get(f)) for f in fields))
    entries, blobs = await run.entries(links, edge)
    if not entries:
        return 0
    sets = {f: swapped(before[f], entries) for f in fields if f in before and links_in(before[f]) & entries.keys()}
    await docstore.prepare(db, [coll, "submissions"])
    async with docstore.transaction(db):
        locked = (await db[coll].find_locked({key: row_id}) or [None])[0]
        if not locked or any(locked.get(f) != before.get(f) for f in fields):
            return 0
        await photo_store.store_blobs(blobs)  # after the row lock, as every photo write orders them
        await db[coll].update_one({key: row_id}, {"$set": sets})
        if thumbnail:
            await _fresh_thumbnail(row_id)
    return len(set().union(*(links_in(before[f]) for f in sets)) & entries.keys())


async def _fresh_thumbnail(sub_id: str) -> None:
    """A car whose list thumbnail is a Cloudinary link gets one made from its photos, now in the store."""
    from core.storage import thumbnail
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "thumbnail": 1})
    if not sub or not legacy_link(sub.get("thumbnail")):
        return
    photos = (await photo_store.originals(sub_id, ("photos",))).get("photos")
    thumb = await asyncio.to_thread(thumbnail, photos)
    if thumb and not legacy_link(thumb):
        await db.submissions.update_one({"id": sub_id, "thumbnail": sub["thumbnail"]}, {"$set": {"thumbnail": thumb}})


def _trash_part_fields(part: dict) -> Optional[tuple]:
    if part.get("collection") in (MEDIA, USER_MEDIA):
        return ("*",)
    if part.get("collection") == ADS:
        return (AD_FIELD,)
    return None


def _trash_swapped(bundle: list, entries: dict) -> list:
    out = []
    for part in bundle:
        fields = _trash_part_fields(part)
        if fields is None:
            out.append(part)
        elif fields == ("*",):
            out.append({**part, "documents": swapped(part.get("documents") or [], entries)})
        else:
            docs = [{**d, AD_FIELD: swapped(d.get(AD_FIELD), entries)} if isinstance(d, dict) else d
                    for d in part.get("documents") or []]
            out.append({**part, "documents": docs})
    return out


def _trash_links(bundle: list) -> set:
    out = set()
    for part in bundle or []:
        fields = _trash_part_fields(part)
        if fields == ("*",):
            out |= links_in(part.get("documents"))
        elif fields:
            out |= set().union(*(links_in(d.get(AD_FIELD)) for d in part.get("documents") or [] if isinstance(d, dict)))
    return out


async def _swap_trash(run: _Run, entry_id: str) -> int:
    import docstore
    import governance
    trash = governance.TRASH_COLLECTION
    before = await db[trash].find_one({"id": entry_id}, {"_id": 0, "bundle": 1})
    links = _trash_links((before or {}).get("bundle"))
    if not links:
        return 0
    entries, blobs = await run.entries(links)
    if not entries:
        return 0
    await docstore.prepare(db, [trash])
    async with docstore.transaction(db):
        locked = (await db[trash].find_locked({"id": entry_id}) or [None])[0]
        if not locked or locked.get("bundle") != before["bundle"]:
            return 0
        await photo_store.store_blobs(blobs)
        await db[trash].update_one({"id": entry_id}, {"$set": {"bundle": _trash_swapped(before["bundle"], entries)}})
    return len(links & entries.keys())


async def _ids(coll: str) -> list:
    """Ids of the rows whose stored text mentions Cloudinary (a jsonb_path_ops index can't help a substring; one
    pass over the table, ids only)."""
    import docstore
    pool = await db.client._pool.get()
    await db._ensure_schema(pool)
    tbl = f"{docstore._ident(db._schema)}.{docstore._ident(docstore._table_name(coll))}"
    async with docstore._acquire(pool) as conn:
        if not await conn.fetchval("SELECT to_regclass($1)", tbl):
            return []
        return [r["id"] for r in await conn.fetch(
            f"SELECT doc->>'id' AS id FROM {tbl} WHERE raw LIKE $1 AND doc ? 'id' ORDER BY 1", MARK)]


async def import_all(fetch: Optional[Callable[[str], Awaitable[bytes]]] = None) -> dict:
    """Import every legacy link the holders name; {"entries": swapped, "rows": changed, "links": {outcome: n}}.
    Idempotent and resumable: a row already swapped names no link any more."""
    import governance
    close = None
    if fetch is None:
        fetch, close = http_fetcher()
    run = _Run(fetch)
    swaps, rows = Counter(), Counter()
    from core.ad_images import AD_EDGE
    holders = [(MEDIA, "id", (), None, True),
               (USER_MEDIA, "id", ("profile_pic", "cover_photo"), None, False),
               (ADS, "slot_number", (AD_FIELD,), AD_EDGE, False)]  # ten rows at most, keyed by their number
    try:
        for coll, key, fields, edge, thumb in holders:
            ids = (await _ids(coll) if key == "id" else
                   [s[key] for s in await db[coll].find({}, {"_id": 0, key: 1}).to_list(None) if key in s])
            for row_id in ids:
                try:
                    n = await _swap_row(run, coll, key, row_id, await _fields(coll, row_id, fields), edge, thumb)
                except Exception:  # noqa: BLE001  (one row never stops the rest; it is tried again next run)
                    logger.exception("legacy image import: %s %s left as it is", coll, row_id)
                    n = 0
                swaps[coll] += n
                rows[coll] += bool(n)
        for entry_id in await _ids(governance.TRASH_COLLECTION):
            try:
                n = await _swap_trash(run, entry_id)
            except Exception:  # noqa: BLE001
                logger.exception("legacy image import: trash entry %s left as it is", entry_id)
                n = 0
            swaps["trash"] += n
            rows["trash"] += bool(n)
    finally:
        if close:
            await close()
    tally = Counter(run.outcome.values())
    return {"entries": {k: v for k, v in swaps.items() if v}, "rows": {k: v for k, v in rows.items() if v},
            "links": dict(tally)}


async def _fields(coll: str, row_id: str, default: tuple) -> tuple:
    """A car manifest's fields are whatever it holds (photos, disc, panel photos, reconditioning lines, and any added
    later), so no holder of a link is missed; the other holders name theirs."""
    if coll != MEDIA:
        return default
    doc = await db[coll].find_one({"id": row_id}, {"_id": 0}) or {}
    return tuple(k for k in doc if k not in ("id", "updated_at"))
