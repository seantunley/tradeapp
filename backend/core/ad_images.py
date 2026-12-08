"""An advertising slot's image (#592): in the photo store (core/photo_store), not inside the advertising_slots row.

Each of the ten slots held its image as base64 (up to 3 MB, about 4 MB as text), and every list call sent all of
them. Now the slot keeps `image_ref`, the photo store's entry: the original as uploaded (`original/<hash>`) and a
display copy (`display/<hash>`, WebP, AD_EDGE px on the long edge, re-encoded from pixels, so without metadata). The
bytes go through core.storage.BLOBS, so they reach R2 with the car photos. A list names the display copy by its own
content-hashed route (routes/ads.py), which a browser keeps; the admin's editor still gets the original, to re-save.

Staged: nothing names the store until stage 2 is recorded (photo_store.refs_on: the cutover recorded by a build whose
sweep knows ad slots, every older server drained); until then a save is exactly as before. After it, in the compatible
phase, a save keeps `image_base64` on the row too; move_existing takes it off rows saved before, and restore_inline
is the way back. `image_ref_at` is the `updated_at` of the save that wrote `image_ref`: a save by an older server
changes the image and `updated_at` but not the reference, which is then stale and never used (`ref`)."""
from __future__ import annotations

import logging

from core import photo_store
from core.db import db

logger = logging.getLogger(__name__)

SLOTS = "advertising_slots"
AD_EDGE = 1600  # px, long edge: routes/ads.AD_RECOMMENDED_WIDTH, sharp on the web home's hero
REF_FIELDS = ("image_ref", "image_ref_at", "updated_at")  # what `ref` reads


async def prepare(image_data_url: str) -> dict:
    """{"ref": entry, "blobs": {...}} for an uploaded image (a data URL), its display copy made off the event loop."""
    prepared = await photo_store.prepare_values({"image": image_data_url}, edge=AD_EDGE)
    return {"ref": prepared["set"]["image"], "blobs": prepared["blobs"]}


def ref(slot: dict):
    """The slot's photo store entry, if the last save wrote it (an older server's save leaves it stale), else None."""
    if slot.get("image_ref") and slot.get("image_ref_at") == slot.get("updated_at"):
        return slot["image_ref"]
    return None


def display_hash(slot: dict):
    """The content hash naming the slot's display copy (its image route), or None."""
    key = ((ref(slot) or {}).get("display") or {}).get("key") or ""
    return key.split("/", 1)[1] if key.startswith("display/") else None


async def original(slot: dict):
    """The image exactly as uploaded: the row's own copy (not moved yet, or written by an older server), or the store's."""
    if slot.get("image_base64") or not ref(slot):
        return slot.get("image_base64")
    return (await photo_store.rebuild_values({"i": ref(slot)}))["i"]


async def shown(slot: dict):
    """The image as an older app reads it from a list (a data URL): the row's own copy, else the display copy."""
    if slot.get("image_base64") or not ref(slot):
        return slot.get("image_base64")
    return (await photo_store.display_values({"i": ref(slot)}))["i"]


async def display_bytes(key: str):
    """(bytes, type) of a stored display copy, or None: through the photo store's bounded cache (#561), so repeat views
    don't read Neon."""
    return await photo_store.display_bytes(key)


# ----------------------------------------------------------------------------- moving images off existing slots

async def _move_one(slot_number: int) -> bool:
    """Copy one slot's image to the store, verify, then unset it, in one transaction on the locked row (row lock first,
    then the sweep lock). Changed meanwhile: left for the next run."""
    import docstore
    s = await db[SLOTS].find_one({"slot_number": slot_number}, {"_id": 0, "image_base64": 1, "updated_at": 1})
    if not (s or {}).get("image_base64"):
        return False
    prepared = await prepare(s["image_base64"])
    if "original" not in prepared["ref"]:  # not plain base64: left on the row as it is
        return False
    await docstore.prepare(db, [SLOTS])
    async with docstore.transaction(db):
        locked = (await db[SLOTS].find_locked({"slot_number": slot_number}) or [None])[0]
        if not locked or locked.get("image_base64") != s["image_base64"] or locked.get("updated_at") != s.get("updated_at"):
            return False
        await db[SLOTS].update_one({"slot_number": slot_number}, {
            "$set": {"image_ref": prepared["ref"], "image_ref_at": locked.get("updated_at")},
            "$unset": {"image_base64": ""}})
        await photo_store.store_blobs(prepared["blobs"])
        after = await db[SLOTS].find_one({"slot_number": slot_number}, {"_id": 0})
        if await original(after) != s["image_base64"]:
            raise RuntimeError(f"ad image move: slot {slot_number} did not verify")  # rolled back; the row keeps it
    return True


async def move_existing() -> int:
    """Take the image off every slot that still holds one (ten rows at most). Idempotent; called by
    photo_store.move_existing, so only after the recorded cutover, before its sweep."""
    moved = 0
    for s in await db[SLOTS].find({"image_base64": {"$exists": True}}, {"_id": 0, "slot_number": 1}).to_list(None):
        try:
            moved += await _move_one(s["slot_number"])
        except Exception:
            logger.exception("ad image move: slot %s left as it is; the next start tries again", s.get("slot_number"))
    if moved:
        logger.info("Images moved off %d advertising slots (#592)", moved)
    return moved


# ----------------------------------------------------------------------------- the way back (rollback)

async def _back(slot: dict) -> dict:
    """The image_base64 to put back on a slot that has only its reference: exactly as uploaded, all bytes or raise."""
    if slot.get("image_base64") or not ref(slot):
        return {}
    return {"image_base64": (await photo_store.rebuild_values({"i": ref(slot)}, strict=True))["i"]}


_NO_REF = {"image_ref": "", "image_ref_at": ""}


async def restore_inline() -> dict:
    """Rollback: every slot's image back on its row, live and in the trash, verified, and the references dropped, so
    each row is as an older server writes it (a sweep from before stage 2, which doesn't know them, leaves none
    dangling). Never changes the store."""
    import docstore
    import governance
    restored, trash_fixed, failed = 0, 0, []
    await docstore.prepare(db, [SLOTS, governance.TRASH_COLLECTION])
    for s in await db[SLOTS].find({"image_ref": {"$exists": True}}, {"_id": 0, "slot_number": 1}).to_list(None):
        try:
            async with docstore.transaction(db):
                locked = (await db[SLOTS].find_locked({"slot_number": s["slot_number"]}) or [None])[0]
                if not locked:
                    continue
                back = await _back(locked)
                await db[SLOTS].update_one({"slot_number": s["slot_number"]},
                                           {"$unset": _NO_REF, **({"$set": back} if back else {})})
                after = await db[SLOTS].find_one({"slot_number": s["slot_number"]}, {"_id": 0, "image_base64": 1})
                if back and after.get("image_base64") != back["image_base64"]:
                    raise RuntimeError("did not verify")  # rolled back
                restored += bool(back)
        except Exception:
            logger.exception("ad image restore: slot %s not restored", s.get("slot_number"))
            failed.append(f"ad:{s.get('slot_number')}")
    for entry in await db[governance.TRASH_COLLECTION].find({"collection": SLOTS}, {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        try:
            changed = False
            for part in [p for p in entry.get("bundle") or [] if p.get("collection") == SLOTS]:
                for doc in part.get("documents") or []:
                    back = await _back(doc)
                    doc.update(back)
                    if "image_ref" in doc:
                        doc.pop("image_ref")
                        doc.pop("image_ref_at", None)
                        changed = True
            if changed:
                await db[governance.TRASH_COLLECTION].update_one({"id": entry["id"]}, {"$set": {"bundle": entry["bundle"]}})
                trash_fixed += 1
        except Exception:
            logger.exception("ad image restore: trash entry %s not restored", entry.get("id"))
            failed.append(f"trash:{entry.get('id')}")
    return {"restored": restored, "trash": trash_fixed, "failed": failed, "uncovered": await uncovered()}


async def uncovered() -> list:
    """Every slot, live or in the trash, with a stored image its row doesn't hold. Empty: safe for an older server."""
    import governance
    out = [f"ad:{s['slot_number']}" for s in await db[SLOTS].find({}, {"_id": 0, "slot_number": 1, "image_ref": 1,
                                                                      "image_base64": 1}).to_list(None)
           if s.get("image_ref") and not s.get("image_base64")]
    for entry in await db[governance.TRASH_COLLECTION].find({"collection": SLOTS}, {"_id": 0, "id": 1, "bundle": 1}).to_list(None):
        if any(d.get("image_ref") and not d.get("image_base64") for p in entry.get("bundle") or []
               if p.get("collection") == SLOTS for d in p.get("documents") or []):
            out.append(f"trash:{entry['id']}")
    return out
