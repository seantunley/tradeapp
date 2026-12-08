"""A person's own pictures, their profile picture and cover photo (#585), kept in the photo store like car photos.

They used to sit in the user's record as base64 (about 0.7 MB for one dealer), so every read of the record moved them,
and every car page sent them again inside /media. Now the record keeps neither: a small manifest per person
(`user_media`, `id` = the user's id) names the original and a display copy of each (core/photo_store's entries and
blobs), and car pages and cover lists show them as cached photo links, like the car's own photos. The Profile screen,
the admin's photo editor and the valuation PDF get the originals back exactly (`originals`, `with_originals`).
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import logging
from typing import Optional

from core import photo_store as ps
from core.db import db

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
    await ps.tables()
    prepared = await asyncio.to_thread(_prepare, media)
    async with docstore.transaction(db):
        await docstore.lock(ps.SWEEP_LOCK)  # a sweep never sees these blobs without the manifest naming them
        for key, (data, typ) in prepared["blobs"].items():
            await ps.BLOBS.put(key, data, typ)
        await db[COLL].update_one({"id": user_id}, {"$set": {**prepared["set"], "updated_at": now_utc()}}, upsert=True)


async def originals(user_id: str, fields=FIELDS) -> dict:
    """The pictures as uploaded ({"profile_pic": data URL, ...}, only those set)."""
    return await _rebuild(await db[COLL].find_one({"id": user_id}, {"_id": 0, **{f: 1 for f in fields}}), fields)


async def _rebuild(doc: Optional[dict], fields=FIELDS, strict: bool = False) -> dict:
    """The pictures a manifest names, as uploaded. `strict`: raise photo_store.Incomplete if any bytes are missing."""
    doc = doc or {}
    keys = {doc[f]["original"]["key"] for f in fields if isinstance(doc.get(f), dict) and "original" in doc[f]}
    blobs = await ps.BLOBS.get_many(keys)
    if strict and keys - set(blobs):
        raise ps.Incomplete(f"{len(keys - set(blobs))} picture(s) missing from the store")
    return {f: v for f in fields if (v := ps._rebuilt(doc.get(f), blobs))}


def usable(v) -> bool:
    """A picture value on a user record that an older server can show: a web link, or an image data URL whose base64
    decodes to bytes. None, "" or a damaged value isn't (#587 review: the way back certifies bytes, not presence)."""
    if not isinstance(v, str) or not v:
        return False
    if v.startswith(("https://", "http://")):
        return True
    head, sep, data = v.partition(",")
    if not (sep and head.startswith("data:image/") and head.endswith(";base64")):
        return False
    try:
        return bool(base64.b64decode(data, validate=True))
    except (binascii.Error, ValueError):
        return False


async def with_originals(user: dict, fields=FIELDS) -> dict:
    """`user` (a record or part of one) with its pictures as uploaded. A usable value still on the record wins (one not
    moved yet, or one an older server wrote during a deploy's overlap or after a rollback); a damaged one never hides
    the stored original."""
    stored = await originals(user["id"], fields)
    return {**user, **{f: v for f, v in stored.items() if not usable(user.get(f))}}


def photo_path(sub_id: str, user_id: str, digest: str) -> str:
    """A person's picture is always shown in a car's context: the car's access rules decide who may load it."""
    return f"/api/submissions/{sub_id}/people/{user_id}/photos/{digest}"


async def links(user_id: str, sub_id: str, sign, fields=FIELDS, agent: bool = False) -> dict:
    """{field: link to the picture's display copy (signed by `sign(path)`)} for the pictures set. For a cover agent
    (`agent`): real images only (the WebP copies), and an older https link only as cover_view's allowlist cleans it,
    exactly as the record's allowlist treats these pictures. A record not moved yet is the caller's to read."""
    from core.cover_view import _image
    doc = await db[COLL].find_one({"id": user_id}, {"_id": 0, **{f: 1 for f in fields}}) or {}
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
    doc = await db[COLL].find_one({"id": user_id}, {"_id": 0, **{f: 1 for f in fields}}) or {}
    for f in fields:
        d = (doc.get(f) or {}).get("display") if isinstance(doc.get(f), dict) else None
        if d and d["key"] == f"display/{digest}" and (not agent or d["type"] == "image/webp"):
            return {"key": d["key"], "field": f}
    return None


# ----------------------------------------------------------------------------- moving pictures off user records

async def _move_one(user_id: str) -> bool:
    """Copy, verify, then remove one person's pictures from their record, in one transaction on the locked row."""
    import docstore
    rec = await db.users.find_one({"id": user_id}, {"_id": 0, **{f: 1 for f in FIELDS}})
    media = {f: rec[f] for f in FIELDS if rec and f in rec}
    if not media:
        return False
    await ps.tables()
    await docstore.prepare(db, ["users"])
    async with docstore.transaction(db):
        locked = (await db.users.find_locked({"id": user_id}) or [None])[0]
        if not locked or {f: locked[f] for f in FIELDS if f in locked} != media:
            return False  # changed meanwhile: the next run moves what is there then
        await save(user_id, **media)
        stored = await originals(user_id)
        if any(stored.get(f) != v for f, v in media.items() if v not in (None, "")):
            raise RuntimeError(f"picture move: the copy for {user_id} did not verify")  # rolled back
        await db.users.update_one({"id": user_id}, {"$unset": {f: "" for f in media}})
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
                await docstore.prepare(db, ["users"])
                async with docstore.transaction(db):
                    rec = (await db.users.find_locked({"id": user_id}) or [None])[0]
                    # A usable value on the record is kept (it may be newer); a missing, empty or damaged one gets the
                    # stored original back. A picture cleared in the store (its manifest entry None) has no original:
                    # nothing comes back for it.
                    back = {f: v for f, v in stored.items() if rec and not usable(rec.get(f))}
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
                    back = {f: v for f, v in (await _rebuild(manifests.get(doc.get("id")), strict=True)).items()
                            if not usable(doc.get(f))}  # as live: missing, empty or damaged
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
    """Anyone, live or in the trash, with a stored picture their record doesn't hold (an older server wouldn't show it)."""
    import governance
    out = []
    for m in await db[COLL].find({}, {"_id": 0}).to_list(None):
        rec = await db.users.find_one({"id": m["id"]}, {"_id": 0, "id": 1, **{f: 1 for f in FIELDS}})
        if rec is not None and any(m.get(f) and not usable(rec.get(f)) for f in FIELDS):  # bytes, not presence
            out.append(f"user:{m['id']}")
    for entry in await db[governance.TRASH_COLLECTION].find({"collection": "users"},
                                                            {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        parts = {p.get("collection"): p.get("documents") or [] for p in entry.get("bundle") or []}
        recs = {d.get("id"): d for d in parts.get("users", [])}
        if any(m.get(f) and not usable((recs.get(m.get("id")) or {}).get(f))
               for m in parts.get(COLL, []) for f in FIELDS):
            out.append(f"trash:{entry['id']}")
    return out
