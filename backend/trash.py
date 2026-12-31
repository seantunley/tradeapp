"""Trash: deleting a record moves it here instead of destroying it, and an admin can restore it.

A trash entry holds the exact documents removed (the record itself plus anything deleted with it, such as a
submission's report orders and cover offers), who deleted them, when and why. Restoring puts the same
documents back with the same internal ids, so references to them keep working. Moving, restoring and
purging each run as one database transaction with their audit entry, on locked rows: a failure part-way
leaves everything as it was, and a concurrent edit or restore waits instead of being lost or doubled.

Entries stay in the trash until an admin deletes them permanently (with a reason, which is audited), or,
if TRASH_RETENTION_DAYS is set above 0, until they are older than that. The default, 0, keeps them
indefinitely.

Not routed through the trash, by design: housekeeping rows (device push tokens, rate-limit windows,
counters), state toggles that are reversed by toggling again
(a cover decline), and the Kredo vehicle catalogue reload, which replaces vendor reference data from the
bundled file. Those writes are still on the audit trail.
"""
from __future__ import annotations

import asyncio
import copy
from collections import Counter

from core import economy  # the shared wake-up in economy mode
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from pymongo.errors import DuplicateKeyError

import docstore
import governance

logger = logging.getLogger("trash")
TRASH = governance.TRASH_COLLECTION
TRASH_RETENTION_DAYS = int(os.environ.get("TRASH_RETENTION_DAYS", "0"))


_MEDIA_OF = {"submissions": "submission_media", "users": "user_media"}  # core.photo_store.MEDIA / USER_MEDIA
_ROW_REFS = {"submission_drafts", "advertising_slots"}  # core.photo_store.ROW_REFS: rows naming photo bytes themselves


async def _hold_photo_sweep() -> None:
    """Hold the photo store's sweep lock until this transaction ends (#552 review): moving a photo manifest between
    live and the trash is a reference transfer, so it is ordered with the sweep (which reads live and trash under the
    same lock) and never seen half done. Taken after the rows are locked, as every photo write takes it."""
    from core.photo_store import SWEEP_LOCK
    await docstore.lock(SWEEP_LOCK)


def _holders() -> set:
    """The collections whose records name photo store files, so moving one between live and the trash is a reference
    transfer: a car (its manifest goes with it, and it names its CarTrust supplier PDFs, #588), a person, their photo
    manifests, a draft or an ad slot (the row names its photos itself, #590, #592), and every record holding CarTrust
    PDFs by key (services.cartrust_store.HOLDERS)."""
    from services.cartrust_store import HOLDERS
    return {*_MEDIA_OF, *_MEDIA_OF.values(), *_ROW_REFS, *HOLDERS}


class RestoreConflict(Exception):
    """A document with the same id (or a unique field such as an email) already exists."""


async def move_to_trash(db, collection: str, filter: dict, *, label: str, reason: str,
                        related: Optional[list[tuple[str, dict]]] = None,
                        dealership_id: Optional[str] = None, drop: tuple[str, ...] = ()) -> Optional[dict]:
    """Move the documents matching `filter` (plus each `related` (collection, filter)) into one trash entry.
    `drop`: fields of those documents that are deleted for good instead of kept in the trash.
    Returns the entry (without the documents), or None when nothing matched."""
    async with docstore.transaction(db):
        docs = await db[collection].find_locked(filter)  # locked: a concurrent edit waits, then finds it gone
        if not docs:
            return None
        # A car's photos and a person's pictures go with them, whoever deletes them (core.photo_store's manifests,
        # #546/#585): never left behind, and restored with them.
        media = _MEDIA_OF.get(collection)
        ids = [d["id"] for d in docs if d.get("id")]
        if media:
            related = [*(related or []), (media, {"id": {"$in": ids}})]
        if collection == "users":
            related = [*(related or []), ("cover_preferences", {"_id": {"$in": ids}})]
        bundle = [{"collection": collection, "documents": [{k: v for k, v in d.items() if k not in drop} for d in docs]}]
        for coll, flt in related or []:
            rel = await db[coll].find_locked(flt)
            if rel:
                bundle.append({"collection": coll, "documents": rel})
        if any(p["collection"] in _holders() for p in bundle):
            await _hold_photo_sweep()  # after every row is locked, as every photo store write takes it
        actor = governance._actor()
        entry = {
            "id": str(uuid.uuid4()),
            "collection": collection,
            "entity_id": docs[0].get("id") or str(docs[0].get("_id")),
            "label": label,
            "reason": reason,
            "dealership_id": dealership_id or docs[0].get("dealership_id"),
            "deleted_at": governance.now_iso(),
            "deleted_by": {k: actor.get(k) for k in ("type", "id", "name", "email")},
            "request_id": (governance._request.get() or {}).get("request_id"),
            "counts": {part["collection"]: len(part["documents"]) for part in bundle},
            "bundle": bundle,
        }
        await db[TRASH].insert_one(entry)
        for part in bundle:
            ids = [d["_id"] for d in part["documents"]]
            await db[part["collection"]].delete_many({"_id": {"$in": ids}})
        await governance.record("trash.moved", f"{label} moved to trash: {reason}", entity_type=collection,
                                entity_id=entry["entity_id"], dealership_id=entry["dealership_id"],
                                details={"trash_id": entry["id"], "counts": entry["counts"]}, db=db)
    return summary(entry)


def summary(entry: dict) -> dict:
    return {k: v for k, v in entry.items() if k not in ("bundle", "_id")}


async def restore(db, trash_id: str) -> Optional[dict]:
    """Put a trash entry's documents back, all or nothing. Raises RestoreConflict if any of them would collide
    with a record that exists now; in that case (or any other failure) nothing is restored. A restored dealer group
    changes who its dealerships are billed with: `billing` on the answer says what that did (billing/groups.py)."""
    from billing import groups as group_billing
    await docstore.prepare(db, group_billing.tables())
    async with docstore.transaction(db):
        found = await db[TRASH].find_locked({"id": trash_id})  # a second restore or a purge waits for this one
        if not found:
            return None
        entry = found[0]
        # Validate the whole bundle before the first insert. Any conflict keeps the original in the trash.
        from core.key_rotation import upgrade, Unreadable
        sealed = copy.deepcopy(entry["bundle"])
        try:
            await asyncio.to_thread(upgrade, TRASH, entry, Counter())
        except Unreadable:
            logger.error("trash: protected content failed verification. Restore cancelled.")
            raise RestoreConflict("Protected content could not be verified. Nothing was restored.") from None
        from services import cartrust_files
        await cartrust_files.restamp_trashed(sealed, entry["bundle"])  # sealed with another key just now, or not
        if any(p["collection"] in _holders() for p in entry["bundle"]):
            await _hold_photo_sweep()  # a reference to photo store files moves from the trash to live: never mid-sweep
        members = sorted({i for p in entry["bundle"] if p["collection"] == "dealer_groups"
                          for g in p["documents"] for i in g.get("dealership_ids") or []})
        was = await group_billing.before(members) if members else {}
        for part in entry["bundle"]:
            ids = [d["_id"] for d in part["documents"]]
            if await db[part["collection"]].find_one({"_id": {"$in": ids}}, {"_id": 1}):
                raise RestoreConflict(f"A {part['collection']} record from this entry already exists again.")
            if part["collection"] == "submission_drafts" and entry.get("dealership_id"):
                # A draft belongs to a person, who may work elsewhere by now (#1612): it opens only at the dealership it
                # was put in the trash from, as one with recordings does (inspection_recordings.draft_scope).
                for d in part["documents"]:
                    d["recording_dealership_id"] = d.get("recording_dealership_id") or entry["dealership_id"]
            if part["collection"] == "advertising_slots":  # one advert a slot; no unique index holds that (#1499)
                for n in sorted({d.get("slot_number") for d in part["documents"]}):
                    await docstore.lock(f"ad-slot:{n}")  # as a save of the slot takes it (routes/ads.py)
                    if await db.advertising_slots.find_one({"slot_number": n}, {"_id": 1}):
                        raise RestoreConflict(f"Advertising slot {n} holds another advert now. Clear that slot first, then restore this one.")
        try:
            for part in entry["bundle"]:
                await db[part["collection"]].insert_many(part["documents"])
        except DuplicateKeyError as e:  # rolled back with the transaction
            raise RestoreConflict(f"Restoring would duplicate a unique value ({e}).") from None
        billing = await group_billing.changed(was) if members else []
        for part in entry["bundle"]:  # stored PDFs come back within their bounds, never more (core/stored_documents)
            if part["collection"] == "stored_documents":
                from core import stored_documents as sd
                await docstore.lock(sd.TOTAL_LOCK)  # counted with every store, never raced
                for sub_id in {d.get("submission_id") for d in part["documents"]}:
                    await sd.prune(sub_id)
                total = await sd.total_footprint()
                if total > sd.MAX_TOTAL_BYTES:  # a restore is never refused for this; new copies are, until room
                    logger.error("trash: CAPACITY: restoring %s takes stored PDFs to %d bytes, over the %d limit; new "
                                 "PDFs are served without storing until there is room", trash_id, total,
                                 sd.MAX_TOTAL_BYTES)
        await db[TRASH].delete_one({"id": trash_id})
        await governance.record("trash.restored", f"{entry['label']} restored from trash", entity_type=entry["collection"],
                                entity_id=entry["entity_id"], dealership_id=entry.get("dealership_id"),
                                details={"trash_id": trash_id, "counts": entry["counts"]}, db=db)
    return {**summary(entry), **({"billing": billing} if billing else {})}


async def purge(db, trash_id: str, reason: str) -> Optional[dict]:
    """Delete a trash entry permanently. The audit trail keeps the record of what it was."""
    async with docstore.transaction(db):
        found = await db[TRASH].find_locked({"id": trash_id})
        if not found:
            return None
        entry = summary(found[0])
        await db[TRASH].delete_one({"id": trash_id})
        await governance.record("trash.purged", f"{entry['label']} permanently deleted: {reason}", entity_type=entry["collection"],
                                entity_id=entry["entity_id"], dealership_id=entry.get("dealership_id"),
                                details={"trash_id": trash_id, "counts": entry["counts"], "reason": reason}, db=db)
    return entry


async def retention_loop(db) -> None:
    """Daily: permanently delete entries older than TRASH_RETENTION_DAYS (only when it is above 0)."""
    from core import ops_jobs
    while TRASH_RETENTION_DAYS > 0:
        ops_jobs.start('trash_retention', 24 * 3600)
        error = None
        backlog = None
        try:
            cutoff = (datetime.now(timezone.utc) - timedelta(days=TRASH_RETENTION_DAYS)).isoformat()
            with governance.system_actor("trash-retention"):
                async for e in db[TRASH].find({"deleted_at": {"$lt": cutoff}}, {"id": 1}):
                    await purge(db, e["id"], f"older than the {TRASH_RETENTION_DAYS}-day retention period")
            try:
                backlog = await asyncio.wait_for(db[TRASH].count_documents({"deleted_at": {"$lt": cutoff}}), timeout=2)
            except Exception:  # silent-ok: a missing backlog measurement doesn't fail a successful sweep
                pass  # a missing measurement does not make a successful sweep fail
        except Exception as exc:
            error = type(exc).__name__
            logger.exception("Trash retention sweep failed; entries were left in place and are retried tomorrow")
        wait = economy.interval(24 * 3600)  # the real next run, so the cockpit's next_run and overdue mark hold
        ops_jobs.finish('trash_retention', wait, error=error, backlog=backlog)
        await asyncio.sleep(wait)
