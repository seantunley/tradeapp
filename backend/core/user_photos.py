"""A person's own pictures, their profile picture and cover photo (#585), kept in the photo store like car photos.

They used to sit in the user's record as base64 (about 0.7 MB for one dealer), so every read of the record moved them,
and every car page sent them again inside /media. Now the record keeps neither: a small manifest per person
(`user_media`, `id` = the user's id) names the original and a display copy of each (core/photo_store's entries and
blobs), and car pages and cover lists show them as cached photo links, like the car's own photos. The Profile screen,
the admin's photo editor and the valuation PDF get the originals back exactly (`originals`, `with_originals`).
"""
from __future__ import annotations

import base64
import binascii
import logging
from typing import Optional

from core import photo_store as ps
from core.db import db
from core.media_execution import images as image_pool

logger = logging.getLogger(__name__)

COLL = ps.USER_MEDIA
FIELDS = ("profile_pic", "cover_photo")


def _prepare(media: dict) -> dict:
    sets, blobs = {}, {}
    for f, v in media.items():
        sets[f] = None if v in (None, "") else ps._entry(v, blobs)
    return {"set": sets, "blobs": blobs}


async def save(user_id: str, **media) -> None:
    """Store a person's pictures (a data URL, or None/"" to clear), inside the caller's transaction if there is one."""
    import docstore
    from core.util import now_utc
    media = {f: v for f, v in media.items() if f in FIELDS}
    if not media:
        return
    # Only a whole image, or a web link kept as a reference, becomes a stored original (#587 review): the way back
    # restores and certifies what is stored, so nothing else may ever be stored.
    bad = await image_pool.run(lambda: [f for f, v in media.items() if v not in (None, "") and not _storable(v)])
    if bad:
        raise ValueError(f"not a picture that can be stored: {', '.join(bad)}")
    await ps.tables()
    prepared = await image_pool.run(_prepare, media)
    async with docstore.transaction(db):
        await docstore.lock(ps.SWEEP_LOCK)  # a sweep never sees these blobs without the manifest naming them
        for key, (data, typ) in prepared["blobs"].items():
            await ps.BLOBS.put(key, data, typ)
        await db[COLL].update_one({"id": user_id}, {"$set": {**prepared["set"], "updated_at": now_utc()}}, upsert=True)


async def _manifest(user_id: str, fields) -> dict:
    return await db[COLL].find_one({"id": user_id}, {"_id": 0, **{f: 1 for f in fields}}) or {}


async def originals(user_id: str, fields=FIELDS) -> dict:
    """The pictures as uploaded ({"profile_pic": data URL, ...}, only those set)."""
    return await _rebuild(await _manifest(user_id, fields), fields)


async def _rebuild(doc: Optional[dict], fields=FIELDS, strict: bool = False) -> dict:
    """The pictures a manifest names, as uploaded. `strict`: raise photo_store.Incomplete if any bytes are missing."""
    doc = doc or {}
    keys = {doc[f]["original"]["key"] for f in fields if isinstance(doc.get(f), dict) and "original" in doc[f]}
    blobs = await ps.BLOBS.get_many(keys)
    if strict and keys - set(blobs):
        raise ps.Incomplete(f"{len(keys - set(blobs))} picture(s) missing from the store")
    return {f: v for f in fields if (v := ps._rebuilt(doc.get(f), blobs))}


IMAGE_FORMATS = {"JPEG", "PNG", "WEBP", "GIF"}
MAX_SIDE, MAX_PIXELS = 20_000, 80_000_000  # a profile or cover picture is far smaller; past this it isn't one


def _image_ok(v: str) -> bool:
    """An image data URL whose bytes open as a supported image of a bounded size and decode whole (a truncated file
    fails). CPU-bound: callers run it in a worker thread."""
    import io

    from PIL import Image
    head, sep, data = v.partition(",")
    if not (sep and head.startswith("data:image/") and head.endswith(";base64")):
        return False
    try:
        raw = base64.b64decode(data, validate=True)
        with Image.open(io.BytesIO(raw)) as img:
            w, h = img.size
            if img.format not in IMAGE_FORMATS or not (0 < w <= MAX_SIDE and 0 < h <= MAX_SIDE) or w * h > MAX_PIXELS:
                return False
            img.load()  # decodes every byte: a truncated or damaged file raises here
        return True
    except (binascii.Error, ValueError, OSError, SyntaxError, Image.DecompressionBombError):
        return False  # not a whole image: the caller treats it as damaged (restores the original, never certifies it)


def _is_link(v) -> bool:
    return isinstance(v, str) and v.startswith(("https://", "http://"))


def _storable(v) -> bool:
    """What may be a stored original: a whole image, or a web link kept as a reference (a legacy picture hosted
    elsewhere: preserved as the reference it is, never certified as image bytes)."""
    return _is_link(v) or _image_ok(v)


OK, REPLACE, UNVERIFIABLE = "ok", "replace", "unverifiable"


def judge(value, original) -> str:
    """What a picture value on a user record is, against the stored original (#587 review):
    OK, the original itself or a whole image (it may be newer); REPLACE, missing, empty or damaged (the stored original
    goes back in its place, never the other way); UNVERIFIABLE, a web link that isn't the original (it can't be
    checked here, so the way back fails closed for it rather than certify or overwrite it). CPU-bound for a data URL
    that isn't the original: run it in a worker thread."""
    if original and value == original:
        return OK  # the original is checked where it is relied on: stored_ok (the way back) and save (every write)
    if not isinstance(value, str) or not value:
        return REPLACE
    if _is_link(value):
        return UNVERIFIABLE
    return OK if _image_ok(value) else REPLACE


def stored_ok(originals_: dict) -> list:
    """The stored originals that aren't storable (a damaged image, or anything but a whole image or a link): the way
    back fails closed on them rather than restore or certify them (#587 review). CPU-bound: run it in a thread."""
    return [f for f, v in originals_.items() if not _storable(v)]


async def judged(values: dict, originals_: dict, fields=FIELDS) -> dict:
    """{field: judge(...)} for `fields`, off the event loop."""
    return await image_pool.run(lambda: {f: judge(values.get(f), originals_.get(f)) for f in fields})


async def with_originals(user: dict, fields=FIELDS) -> dict:
    """`user` (a record or part of one) with its pictures as uploaded. A value still on the record wins when it is the
    original or a whole image (one not moved yet, or one an older server wrote during a deploy's overlap or after a
    rollback) or a web link; a missing, empty or damaged one never hides the stored original."""
    # Only a missing or broken value needs a fallback. Check inline pictures off the event loop
    # before asking for blobs. With no overlap between record and manifest there is no decoding.
    fields = tuple(fields)
    manifest = await _manifest(user["id"], fields)
    held = tuple(f for f in fields if manifest.get(f))
    inline = tuple(f for f in held if user.get(f))
    verdict = await judged(user, {}, inline) if inline else {}
    needed = tuple(f for f in held if verdict.get(f, REPLACE) == REPLACE)
    return {**user, **(await _rebuild(manifest, needed) if needed else {})}


def photo_path(sub_id: str, user_id: str, digest: str) -> str:
    """A person's picture is always shown in a car's context: the car's access rules decide who may load it."""
    return f"/api/submissions/{sub_id}/people/{user_id}/photos/{digest}"


async def links(user_id: str, sub_id: str, sign, fields=FIELDS, agent: bool = False) -> dict:
    """{field: link to the picture's display copy (signed by `sign(path)`)} for the pictures set. For a cover agent
    (`agent`): real images only (the WebP copies), and an older https link only as cover_view's allowlist cleans it,
    exactly as the record's allowlist treats these pictures. A record not moved yet is the caller's to read."""
    doc = await db[COLL].find_one({"id": user_id}, {"_id": 0, **{f: 1 for f in fields}}) or {}
    return _picture_links(doc, user_id, sub_id, sign, fields, agent)


async def cover_profiles(user_ids: list[str], sub_id: str, sign) -> dict:
    """One manifest read for a page of authorised covers. Every grant still names its car and person."""
    if not user_ids:
        return {}
    fields = {"_id": 0, "id": 1, "profile_pic.display.key": 1, "profile_pic.url": 1}
    return {row["id"]: _picture_links(row, row["id"], sub_id, sign, ("profile_pic",), False).get("profile_pic")
            async for row in db[COLL].find({"id": {"$in": user_ids}}, fields)}


def _picture_links(doc: dict, user_id: str, sub_id: str, sign, fields, agent: bool) -> dict:
    from core.cover_view import _image
    out = {}
    for f in fields:
        e = doc.get(f)
        if not isinstance(e, dict):
            continue
        if "display" in e:
            if agent and e["display"]["type"] != "image/webp":
                continue
            path = photo_path(sub_id, user_id, e["display"]["key"].split("/", 1)[1])
            out[f] = f"{path}?access_token={sign(path)}"
        elif "url" in e and (url := _image(e["url"]) if agent else e["url"]):
            out[f] = url
    return out


async def display_ref(user_id: str, digest: str, fields=FIELDS, agent: bool = False) -> Optional[dict]:
    """{"key", "field"} if one of the person's `fields` has the display copy `digest` (for a cover agent: a WebP copy)."""
    doc = await db[COLL].find_one({"id": user_id}, {"_id": 0, **{f"{f}.display": 1 for f in fields}}) or {}
    for f in fields:
        d = (doc.get(f) or {}).get("display") if isinstance(doc.get(f), dict) else None
        if d and d["key"] == f"display/{digest}" and (not agent or d["type"] == "image/webp"):
            return {"key": d["key"], "field": f}
    return None


# ----------------------------------------------------------------------------- moving pictures off user records

async def _move_one(user_id: str) -> bool:
    """Copy, verify, then remove one person's pictures from their record, in one transaction on the locked row.

    The record is the newer source, but never at the cost of a good stored original (#587 review: a restart or a
    second cutover after a rollback): a whole image (or a web link) on the record is stored; the original itself or a
    missing, empty or damaged value leaves the stored original as it is (a clear in the compatible phase clears the
    store too, admin_dealers, so a record-only blank is not a clear); and a damaged value with no original to fall back
    on stays on the record, logged, rather than be stored as a picture."""
    import docstore
    rec = await db.users.find_one({"id": user_id}, {"_id": 0, **{f: 1 for f in FIELDS}})
    media = {f: rec[f] for f in FIELDS if rec and f in rec}
    if not media:
        return False
    await ps.tables()
    before = await originals(user_id)
    verdict = await judged(media, before, tuple(media))
    # A web link that isn't the stored picture can't be checked: it never replaces a stored original; it stays on the
    # record, flagged, for someone to reconcile. With no original it is stored, as the reference it is.
    conflict = [f for f, v in media.items() if verdict[f] == UNVERIFIABLE and before.get(f)]
    keep = {f: v for f, v in media.items()
            if verdict[f] != REPLACE and v != before.get(f) and f not in conflict}  # a whole newer picture: stored
    stays = [f for f, v in media.items() if verdict[f] == REPLACE and v not in (None, "") and not before.get(f)]
    if stays:
        logger.warning("picture move: %s keeps %s on the record (damaged, and no stored original)", user_id, stays)
    if conflict:
        logger.warning("picture move: %s keeps %s on the record: a web link that isn't the stored picture; "
                       "reconcile it by hand", user_id, conflict)
    stays += conflict
    gone = [f for f in media if f not in stays]
    if not gone:
        return False
    await docstore.prepare(db, ["users"])
    async with docstore.transaction(db):
        locked = (await db.users.find_locked({"id": user_id}) or [None])[0]
        if not locked or {f: locked[f] for f in FIELDS if f in locked} != media:
            return False  # changed meanwhile: the next run moves what is there then
        if keep:
            await save(user_id, **keep)
        stored = await originals(user_id)
        if any(stored.get(f) != keep.get(f, before.get(f)) for f in gone):
            raise RuntimeError(f"picture move: the copy for {user_id} did not verify")  # rolled back
        await db.users.update_one({"id": user_id}, {"$unset": {f: "" for f in gone}})
    return True


async def move_existing(batch: int = 50) -> int:
    """Move every person's pictures off their record (idempotent, safe to re-run, `batch` at a time). An undecodable
    picture is kept as it is; a person whose pictures can't be moved is logged and left as they are."""
    moved, last = 0, ""
    holds = {"$or": [{f: {"$exists": True}} for f in FIELDS]}
    while ids := [r["id"] for r in await db.users.find({**holds, "id": {"$gt": last}}, {"_id": 0, "id": 1})
                  .sort("id", 1).limit(batch).to_list(batch)]:
        for user_id in ids:
            try:
                moved += await _move_one(user_id)
            except Exception:
                logger.exception("picture move: %s left on its record; the next start tries again", user_id)
        last = ids[-1]
    if moved:
        logger.info("Pictures moved off %d user records (#585)", moved)
    return moved


async def restore_inline(batch: int = 50) -> dict:
    """Rollback, fail closed like photo_store.restore_inline: every person's pictures back on their record, live and
    in the trash, all of them or none (missing bytes: failed), each verified; then `uncovered` lists anyone whose
    stored picture isn't on their record. {"restored", "trash", "failed", "uncovered"}."""
    import docstore
    import governance
    restored, failed, last = 0, [], ""
    while ids := [r["id"] for r in await db[COLL].find({"id": {"$gt": last}}, {"_id": 0, "id": 1})
                  .sort("id", 1).limit(batch).to_list(batch)]:
        for user_id in ids:
            try:
                stored = await _rebuild(await db[COLL].find_one({"id": user_id}, {"_id": 0}), strict=True)
                if bad := await image_pool.run(stored_ok, stored):  # never restore or certify a damaged original
                    raise RuntimeError(f"picture restore: {user_id}'s stored {bad} isn't a whole picture")
                await docstore.prepare(db, ["users"])
                async with docstore.transaction(db):
                    rec = (await db.users.find_locked({"id": user_id}) or [None])[0]
                    # The original or a whole image on the record is kept (it may be newer); a missing, empty or
                    # damaged one gets the stored original back; a web link that isn't the original can't be checked
                    # here, so this person fails closed (nothing written). A picture cleared in the store (its
                    # manifest entry None) has no original: nothing comes back for it.
                    verdict = await judged(rec or {}, stored, tuple(stored))
                    if UNVERIFIABLE in verdict.values():
                        raise RuntimeError(f"picture restore: {user_id} holds a web link that isn't its stored picture")
                    back = {f: v for f, v in stored.items() if rec and verdict[f] == REPLACE}
                    if back:
                        await db.users.update_one({"id": user_id}, {"$set": back})
                        after = await db.users.find_one({"id": user_id}, {"_id": 0, **{f: 1 for f in back}})
                        if after != back:
                            raise RuntimeError(f"picture restore: {user_id} did not verify")
                        restored += 1
            except Exception:
                logger.exception("picture restore: %s not restored", user_id)
                failed.append(f"user:{user_id}")
        last = ids[-1]
    trash, trash_name = 0, governance.TRASH_COLLECTION
    for entry in await db[trash_name].find({"collection": "users"}, {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        manifests = {d.get("id"): d for p in entry.get("bundle") or [] if p.get("collection") == COLL
                     for d in p.get("documents") or []}
        if not manifests:
            continue
        try:
            changed = False
            for part in entry["bundle"]:
                for doc in part.get("documents") or [] if part.get("collection") == "users" else []:
                    stored = await _rebuild(manifests.get(doc.get("id")), strict=True)
                    if bad := await image_pool.run(stored_ok, stored):
                        raise RuntimeError(f"picture restore: a trashed user's stored {bad} isn't a whole picture")
                    verdict = await judged(doc, stored, tuple(stored))  # as live
                    if UNVERIFIABLE in verdict.values():
                        raise RuntimeError("picture restore: a trashed user holds a web link that isn't its picture")
                    back = {f: v for f, v in stored.items() if verdict[f] == REPLACE}
                    doc.update(back)
                    changed |= bool(back)
            if changed:
                await db[trash_name].update_one({"id": entry["id"]}, {"$set": {"bundle": entry["bundle"]}})
                after = await db[trash_name].find_one({"id": entry["id"]}, {"_id": 0, "bundle": 1})
                if (after or {}).get("bundle") != entry["bundle"]:  # read back, as the live records are
                    raise RuntimeError(f"picture restore: trash entry {entry['id']} did not verify")
                trash += 1
        except Exception:
            logger.exception("picture restore: trash entry %s not restored", entry.get("id"))
            failed.append(f"trash:{entry.get('id')}")
    return {"restored": restored, "trash": trash, "failed": failed, "uncovered": await uncovered()}


async def uncovered() -> list:
    """Anyone, live or in the trash, with a stored picture their record doesn't show: missing, empty, damaged, or a
    web link that isn't it (an older server wouldn't show the picture, or it can't be checked). Bytes, not presence."""
    import governance

    async def short(rec: dict, m: dict) -> bool:
        named = tuple(f for f in FIELDS if m.get(f))
        stored = await _rebuild(m, named)
        if await image_pool.run(stored_ok, stored):  # a damaged stored original certifies nothing
            return True
        verdict = await judged(rec, stored, named)
        return any(v != OK for v in verdict.values())
    out = []
    for m in await db[COLL].find({}, {"_id": 0}).to_list(None):
        rec = await db.users.find_one({"id": m["id"]}, {"_id": 0, "id": 1, **{f: 1 for f in FIELDS}})
        if rec is not None and await short(rec, m):
            out.append(f"user:{m['id']}")
    for entry in await db[governance.TRASH_COLLECTION].find({"collection": "users"},
                                                            {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        parts = {p.get("collection"): p.get("documents") or [] for p in entry.get("bundle") or []}
        recs = {d.get("id"): d for d in parts.get("users", [])}
        for m in parts.get(COLL, []):
            if await short(recs.get(m.get("id")) or {}, m):
                out.append(f"trash:{entry['id']}")
                break
    return out
