"""Trash: deleting a record moves it here instead of destroying it, and an admin can restore it.

A trash entry holds the exact documents removed (the record itself plus anything deleted with it, such as a
submission's report orders and cover offers), who deleted them, when and why. Restoring puts the same
documents back with the same internal ids, so references to them keep working. The copy is written
before anything is removed, so a failure part-way through can leave a record in both places but never
in neither.

Entries stay in the trash until an admin deletes them permanently (with a reason, which is audited), or,
if TRASH_RETENTION_DAYS is set above 0, until they are older than that. The default, 0, keeps them
indefinitely.

Not routed through the trash, by design: housekeeping rows (device push tokens, rate-limit windows,
counters, an in-flight report claim that failed), state toggles that are reversed by toggling again
(a cover decline), and the Kredo vehicle catalogue reload, which replaces vendor reference data from the
bundled file. Those writes are still on the audit trail.
"""
from __future__ import annotations

import asyncio
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from pymongo.errors import DuplicateKeyError

import governance

logger = logging.getLogger("trash")
TRASH = governance.TRASH_COLLECTION
TRASH_RETENTION_DAYS = int(os.environ.get("TRASH_RETENTION_DAYS", "0"))


class RestoreConflict(Exception):
    """A document with the same id (or a unique field such as an email) already exists."""


async def move_to_trash(db, collection: str, filter: dict, *, label: str, reason: str,
                        related: Optional[list[tuple[str, dict]]] = None,
                        dealership_id: Optional[str] = None) -> Optional[dict]:
    """Move the documents matching `filter` (plus each `related` (collection, filter)) into one trash entry.
    Returns the entry (without the documents), or None when nothing matched."""
    docs = await db[collection].find(filter).to_list(None)
    if not docs:
        return None
    bundle = [{"collection": collection, "documents": docs}]
    for coll, flt in related or []:
        rel = await db[coll].find(flt).to_list(None)
        if rel:
            bundle.append({"collection": coll, "documents": rel})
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
    await db[TRASH].insert_one(entry)  # the copy first: nothing is removed until it is safely stored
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
    """Put a trash entry's documents back. Raises RestoreConflict if any of them would collide with a
    record that exists now; in that case nothing is restored."""
    entry = await db[TRASH].find_one({"id": trash_id})
    if not entry:
        return None
    for part in entry["bundle"]:
        ids = [d["_id"] for d in part["documents"]]
        if await db[part["collection"]].find_one({"_id": {"$in": ids}}, {"_id": 1}):
            raise RestoreConflict(f"A {part['collection']} record from this entry already exists again.")
    done: list[tuple[str, list]] = []
    try:
        for part in entry["bundle"]:
            await db[part["collection"]].insert_many(part["documents"])
            done.append((part["collection"], [d["_id"] for d in part["documents"]]))
    except DuplicateKeyError as e:
        for coll, ids in done:  # undo the parts already put back: restore is all or nothing
            await db[coll].delete_many({"_id": {"$in": ids}})
        raise RestoreConflict(f"Restoring would duplicate a unique value ({e}).") from None
    await db[TRASH].delete_one({"id": trash_id})
    await governance.record("trash.restored", f"{entry['label']} restored from trash", entity_type=entry["collection"],
                            entity_id=entry["entity_id"], dealership_id=entry.get("dealership_id"),
                            details={"trash_id": trash_id, "counts": entry["counts"]}, db=db)
    return summary(entry)


async def purge(db, trash_id: str, reason: str) -> Optional[dict]:
    """Delete a trash entry permanently. The audit trail keeps the record of what it was."""
    entry = await db[TRASH].find_one({"id": trash_id}, {"bundle": 0})
    if not entry:
        return None
    await db[TRASH].delete_one({"id": trash_id})
    await governance.record("trash.purged", f"{entry['label']} permanently deleted: {reason}", entity_type=entry["collection"],
                            entity_id=entry["entity_id"], dealership_id=entry.get("dealership_id"),
                            details={"trash_id": trash_id, "counts": entry["counts"], "reason": reason}, db=db)
    return summary(entry)


async def retention_loop(db) -> None:
    """Daily: permanently delete entries older than TRASH_RETENTION_DAYS (only when it is above 0)."""
    while TRASH_RETENTION_DAYS > 0:
        try:
            cutoff = (datetime.now(timezone.utc) - timedelta(days=TRASH_RETENTION_DAYS)).isoformat()
            with governance.system_actor("trash-retention"):
                async for e in db[TRASH].find({"deleted_at": {"$lt": cutoff}}, {"id": 1}):
                    await purge(db, e["id"], f"older than the {TRASH_RETENTION_DAYS}-day retention period")
        except Exception:
            logger.exception("Trash retention sweep failed; entries were left in place and are retried tomorrow")
        await asyncio.sleep(24 * 3600)
