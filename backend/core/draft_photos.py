"""A submission draft's photos (#590): in the photo store (core/photo_store), not inside the draft row.

A draft's `data` is the submit form as the dealer left it: up to six car photos, the licence disc (`license_disk_data`
when it is an image, or a `license_disk_photo`) and each recon line's photos, base64, about 3-4 MB, rewritten on every
save and read whole by every drafts list. Now the row keeps `media`, a list of {"at": path in data, "entry": the photo
store's original-only entry} written by the server (the dealer's own `data` never names bytes), and `media_at`, the
`updated_at` of the save that wrote it. The bytes are content-hashed blobs (`original/<hash>`), stored once whatever
the number of saves, through core.storage.BLOBS like a car's photos. No display copies: only the drafting dealer's
form reads a draft, and it sends the photos back as they were.

* Opening a draft (GET /drafts/{id}) gives `data` exactly as it was saved, photos rebuilt from the store: every app,
  old or new, reads it as before. The list gives no photos at all (no screen shows them).
* The disc is sensitive, as a car's disc photo is: it only ever goes back to the dealer who drafted it, never into a
  list, and has no display copy.
* Staged: nothing names the store until stage 2 is recorded (photo_store.refs_on: the cutover recorded by a build whose
  sweep knows drafts, every older server drained), so no older sweep can delete a draft's bytes; until then a save is
  exactly as before. After it, in the compatible phase (photo_store.off_record unset), a save keeps the photos in
  `data` too; a save by an older server changes `updated_at` but not `media_at`, so its `media` is stale and never
  used. Off-record, `data` keeps None where a photo was, and move_existing takes them out of rows saved before.
  restore_inline is the way back: data whole again and the references dropped, as an older server writes the row."""
from __future__ import annotations

import copy
import logging

from core import photo_store
from core.db import db

logger = logging.getLogger(__name__)

DRAFTS = "submission_drafts"
DISC = ("license_disk_data", "license_disk_photo")
# What a drafts list leaves out: the photos, the disc and the recon lines (which hold photos); no list screen shows them.
# And where the car was loaded, which no answer to a dealer holds (#1563).
LIST_PROJECTION = {"_id": 0, "loaded_location": 0, "media": 0, "media_at": 0, "recording_dealership_id": 0, "save_mark": 0, "data.inspection_recording_ids": 0,
                   "data.photos": 0, "data.recon_items": 0, "data.license_disk_info": 0,
                   "data.panel_photos": 0, **{f"data.{k}": 0 for k in DISC}}


def spots(data, *, reuse=False) -> list:
    """[(path, value)] of every place in a draft's data that can hold a photo, with a value long enough to be one."""
    if not isinstance(data, dict):
        return []
    out = [([field, k], v) for field in ("photos", photo_store.PANEL_PHOTOS)
           if isinstance(data.get(field), dict) for k, v in data[field].items()]
    out += [([k], data[k]) for k in DISC if k in data]
    for i, item in enumerate(data["recon_items"] if isinstance(data.get("recon_items"), list) else []):
        if isinstance(item, dict):
            if "photo" in item:
                out.append((["recon_items", i, "photo"], item["photo"]))
            if isinstance(item.get("photos"), list):
                out += [(["recon_items", i, "photos", j], v) for j, v in enumerate(item["photos"])]
    if reuse:
        return [(p, v) for p, v in out if v == {"keep_photo": True}]
    return [(p, v) for p, v in out if isinstance(v, str) and len(v) > 64]


def keep_photos(data: dict, previous: dict) -> tuple[dict, list]:
    """A checkpoint can reuse the same slot in the same dealer's row only. Carry forward server-written
    references directly without reading stored bytes or creating another blob. Preserve old inline copies too."""
    original = previous.get("data", {})
    inline = {tuple(p): v for p, v in spots(original)}
    refs = {tuple(m["at"]): m for m in _fresh(previous)}
    values, retained = [], []
    for path, _ in spots(data, reuse=True):
        key = tuple(path)
        if key not in inline and key not in refs:
            raise ValueError("No saved photo in this position")
        if key in refs:
            retained.append(refs[key])
        values.append((path, inline.get(key)))
    return _with(data, values), retained


def _at(data, path):
    for step in path:
        data = data[step]
    return data


def _with(data: dict, values: list) -> dict:
    """A copy of `data` with each (path, value) set (strings are shared, not copied)."""
    out = copy.deepcopy(data)
    for path, value in values:
        parent = _at(out, path[:-1])
        parent[path[-1]] = value
    return out


async def prepare(data: dict) -> dict:
    """{"media": [...], "blobs": {...}} for a draft's data: its photos stored as originals, made off the event loop."""
    found = spots(data)
    prepared = await photo_store.prepare_values({str(i): v for i, (_, v) in enumerate(found)}, display=False)
    media = [{"at": p, "entry": prepared["set"][str(i)]} for i, (p, _) in enumerate(found)
             if "original" in prepared["set"][str(i)]]
    return {"media": media, "blobs": prepared["blobs"]}


def stripped(data: dict, media: list) -> dict:
    """`data` without the photos `media` names (None where each was): what the row keeps after the cutover."""
    return _with(data, [(m["at"], None) for m in media])


def without_photos(data: dict) -> dict:
    """`data` with None wherever a photo is: what a save answers (the app has the photos)."""
    return _with(data, [(p, None) for p, _ in spots(data)])


def _fresh(draft: dict) -> list:
    """The draft's media, if the last save wrote it (one by an older server didn't: its data is its own)."""
    if draft.get("media_at") != draft.get("updated_at"):
        return []
    # A recording uses the same private manifest and sweep but is never a photo or a form value.
    return [m for m in draft.get("media") or [] if "recording" not in m]


def _missing(draft: dict, media: list) -> list:
    """The media whose place in data is empty (a photo the row doesn't hold itself)."""
    out = []
    for m in media:
        try:
            if not _at(draft.get("data"), m["at"]):
                out.append(m)
        except (KeyError, IndexError, TypeError):  # the place itself is gone: data changed shape since
            continue
    return out


async def with_photos(draft: dict, strict: bool = False) -> dict:
    """`draft` with its data as saved: each photo the row doesn't hold rebuilt from the store; `media` left out.
    `strict`: raise photo_store.Incomplete if any bytes are missing (the way back never half restores)."""
    out = {k: v for k, v in draft.items() if k not in ("media", "media_at", "recording_dealership_id")}
    missing = _missing(draft, _fresh(draft))
    if not missing:
        return out
    values = await photo_store.rebuild_values({str(i): m["entry"] for i, m in enumerate(missing)}, strict=strict)
    lost = [i for i, v in values.items() if v is None]
    if lost:
        logger.warning("draft %s: %d photo(s) missing from the store", draft.get("id"), len(lost))
    out["data"] = _with(draft["data"], [(m["at"], values[str(i)]) for i, m in enumerate(missing)])
    return out


# ----------------------------------------------------------------------------- moving photos off existing drafts

async def _move_one(draft_id: str) -> bool:
    """Copy one draft's photos to the store, verify, then take them out of its data, in one transaction on the locked
    row (row lock first, then the sweep lock). Changed meanwhile: left for the next run."""
    import docstore
    d = await db[DRAFTS].find_one({"id": draft_id}, {"_id": 0, "data": 1, "updated_at": 1})
    prepared = await prepare((d or {}).get("data"))
    if not prepared["media"]:
        return False
    await docstore.prepare(db, [DRAFTS])
    async with docstore.transaction(db):
        locked = (await db[DRAFTS].find_locked({"id": draft_id}) or [None])[0]
        if not locked or locked.get("data") != d["data"] or locked.get("updated_at") != d.get("updated_at"):
            return False
        recordings = [m for m in locked.get("media") or [] if "recording" in m]
        await db[DRAFTS].update_one({"id": draft_id}, {"$set": {
            "data": stripped(d["data"], prepared["media"]), "media": prepared["media"] + recordings,
            "media_at": d.get("updated_at")}})
        await photo_store.store_blobs(prepared["blobs"])
        after = await db[DRAFTS].find_one({"id": draft_id}, {"_id": 0})
        if (await with_photos(after, strict=True)).get("data") != d["data"]:
            raise RuntimeError(f"draft photo move: {draft_id} did not verify")  # rolled back; the row keeps them
    return True


async def move_existing(batch: int = photo_store.MOVE_BATCH) -> int:
    """Take the photos out of every draft that still holds them, `batch` ids at a time. Idempotent; called by
    photo_store.move_existing, so only after the recorded cutover, before its sweep."""
    moved, last = 0, ""
    while ids := [r["id"] for r in await db[DRAFTS].find({"id": {"$gt": last}}, {"_id": 0, "id": 1})
                  .sort("id", 1).limit(batch).to_list(batch)]:
        for draft_id in ids:
            try:
                moved += await _move_one(draft_id)
            except Exception:
                logger.exception("draft photo move: %s left as it is; the next start tries again", draft_id)
        last = ids[-1]
    if moved:
        logger.info("Photos moved out of %d drafts (#590)", moved)
    return moved


# ----------------------------------------------------------------------------- the way back (rollback)

async def _restore_one(draft_id: str) -> bool:
    import docstore
    await docstore.prepare(db, [DRAFTS])
    async with docstore.transaction(db):
        d = (await db[DRAFTS].find_locked({"id": draft_id}) or [None])[0]
        if not d or not _missing(d, _fresh(d)):
            return False
        back = (await with_photos(d, strict=True))["data"]
        # Rolling photos back must never remove private audio references.
        recordings = [m for m in d.get("media") or [] if "recording" in m]
        update = ({"$set": {"data": back, "media": recordings}} if recordings else
                  {"$set": {"data": back}, "$unset": {"media": "", "media_at": ""}})
        await db[DRAFTS].update_one({"id": draft_id}, update)
        after = await db[DRAFTS].find_one({"id": draft_id}, {"_id": 0, "data": 1})
        if after.get("data") != back:
            raise RuntimeError(f"draft photo restore: {draft_id} did not verify")  # rolled back
    return True


async def _restore_trashed() -> tuple[int, list]:
    """Drafts in the trash get their photos back in the trash entry, so an older server restores them whole."""
    import docstore
    import governance
    trash = governance.TRASH_COLLECTION
    fixed, failed = 0, []
    for entry in await db[trash].find({"collection": DRAFTS}, {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        try:
            bundle, changed = entry["bundle"], False
            for part in bundle:
                if part.get("collection") == DRAFTS:
                    for doc in part.get("documents") or []:
                        if _missing(doc, _fresh(doc)):
                            doc["data"] = (await with_photos(doc, strict=True))["data"]
                            doc["media"] = [m for m in doc.get("media") or [] if "recording" in m]
                            if not doc["media"]:
                                doc.pop("media")
                                doc.pop("media_at", None)
                            changed = True
            if changed:
                await docstore.prepare(db, [trash])
                await db[trash].update_one({"id": entry["id"]}, {"$set": {"bundle": bundle}})
                fixed += 1
        except Exception:
            logger.exception("draft photo restore: trash entry %s not restored", entry.get("id"))
            failed.append(f"trash:{entry.get('id')}")
    return fixed, failed


async def uncovered() -> list:
    """Every draft, live or in the trash, with a stored photo its data doesn't hold: what an older server would open
    without it. Empty: safe to deploy an older server."""
    import governance
    out = [f"draft:{d['id']}" for d in await db[DRAFTS].find({"media": {"$exists": True}}, {"_id": 0}).to_list(None)
           if _missing(d, _fresh(d))]
    for entry in await db[governance.TRASH_COLLECTION].find({"collection": DRAFTS}, {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        if any(_missing(doc, _fresh(doc)) for p in entry.get("bundle") or [] if p.get("collection") == DRAFTS
               for doc in p.get("documents") or []):
            out.append(f"trash:{entry['id']}")
    return out


async def restore_inline(batch: int = photo_store.MOVE_BATCH) -> dict:
    """Rollback: every draft's photos back in its data, live and in the trash, verified. Never changes the store.
    Called by photo_store.restore_inline (scripts/photos_back_on_records.py)."""
    restored, failed, last = 0, [], ""
    while ids := [r["id"] for r in await db[DRAFTS].find({"id": {"$gt": last}, "media": {"$exists": True}},
                                                          {"_id": 0, "id": 1}).sort("id", 1).limit(batch).to_list(batch)]:
        for draft_id in ids:
            try:
                restored += await _restore_one(draft_id)
            except Exception:
                logger.exception("draft photo restore: %s not restored", draft_id)
                failed.append(f"draft:{draft_id}")
        last = ids[-1]
    trash, trash_failed = await _restore_trashed()
    return {"restored": restored, "trash": trash, "failed": failed + trash_failed, "uncovered": await uncovered()}
