"""Billing follows a dealer group's change (#1499).

Creating, changing, deleting or restoring a group can change which client a dealership is billed with (clients.client_of).
The route calls `before()` and then `changed()` around its own write, in the same transaction, so a dealership is never
left billed by a client that no longer covers it:

- **The same payer goes on paying** (a dealership on its own joins a started group whose dealerships each pay, or leaves
  one): its subscription moves with it, untouched. Nothing is ended or started in Lago (sync._retire). Leaving, it keeps
  the group's prices as its own. Joining at a higher price is refused: the admin stops it or evens out the prices first.
- **Its own billing no longer applies** (it joins a group that pays as one, or a group that isn't billed): its own client
  is stopped, as with Stop, so its last charges are sent and its final invoice is issued to it.
- **A group is deleted:** its client is stopped too, and keeps the group's name, address and dealerships for its final invoice.
- Nothing is started for a dealership that wasn't paying for itself: only an admin starts billing.

- **Credits stay with their payer.** Any the change leaves behind are named, with who pays now (credits.notes).

Each call returns what the admin should be told. With billing off, both do nothing; what a change made then leaves behind
is listed under Clients and payers, where it can be stopped (routes.py)."""
from __future__ import annotations

from fastapi import HTTPException

import docstore
from core.db import db
from core.util import now_utc

from billing import capture, clients, config, credits, items, suspension


def tables() -> tuple:
    """What a change touches, for the caller to prepare before its transaction (none while billing is off)."""
    return (clients.COLL, items.COLL, items.SETTINGS, capture.CHARGES, credits.BALANCES, "dealerships",
            "dealer_groups") if config.enabled() else ()


async def before(dealership_ids) -> dict:
    """The client each of these dealerships is billed with, read before its group changes. In the caller's transaction."""
    if not config.enabled():
        return {}
    await docstore.lock(clients.LOCK)
    return {d: await clients.client_of(d) for d in dealership_ids}


async def changed(was: dict, deleted: dict | None = None) -> list[str]:
    """Bring billing in line after the group's write (`was` is before()'s answer; `deleted` the group just deleted).
    Returns plain sentences for the admin, none when nothing about billing changed."""
    if not config.enabled():
        return []
    said: dict[str, list[str]] = {}
    names = {d["id"]: d.get("name") or d["id"] for d in await db.dealerships.find(
        {"id": {"$in": list(was)}}, {"_id": 0, "id": 1, "name": 1}).to_list(len(was) or 1)}
    for did, old_id in was.items():
        new_id = await clients.client_of(did)
        if new_id != old_id:
            text = await _move(did, names.get(did, did), old_id, new_id)
            if text:
                said.setdefault(text, []).append(names.get(did, did))
    notes = [f"{_names(who)}: {text}" for text, who in said.items()]
    if deleted:
        notes += await _deleted(deleted)
    if notes:
        for step in (clients.forget, suspension.forget, capture._wake):
            docstore.after_commit(step)
    held = {*was.values(), *(f"dlr-{d}" for d in was), *([f"grp-{deleted['id']}"] if deleted else [])}
    return notes + await credits.notes(sorted(held))


def _names(who: list[str]) -> str:
    return ", ".join(who[:5]) + (f" and {len(who) - 5} more" if len(who) > 5 else "")


async def _client(cid: str) -> dict:
    return await db[clients.COLL].find_one({"id": cid}, {"_id": 0, "id": 1, "active": 1, "payer_mode": 1, "overrides": 1,
                                                         "synced": 1}) or {"id": cid}


async def _pending(cid: str) -> None:
    await db[clients.COLL].update_one({"id": cid}, {"$set": {"sync_pending": True, "updated_at": now_utc()}})


async def _move(did: str, name: str, old_id: str, new_id: str) -> str | None:
    """One dealership whose client changed from old_id to new_id."""
    pid = f"dlr-{did}"
    old, new = await _client(old_id), await _client(new_id)
    paid, pays = clients.payer_in(old_id, old, did), clients.payer_in(new_id, new, did)
    group = (await clients.group_of(new_id)).get("name") if new_id.startswith("grp-") else None
    whose = f"{group}'s" if group else "its own"
    if paid != pid:  # it wasn't paying for itself: nothing of its own to end
        if pays == pid and new_id != pid:
            return f"billed under {group} from now, because each of its dealerships pays for itself."
        if paid and not pays:
            return "no longer billed with the group. To go on billing, start it under Billing, Clients and payers."
        return f"{group} pays from now." if pays and pays != paid else None
    if pays == pid:  # the same payer under another started client: its subscription goes on there
        await _same_or_lower(name, whose, old, new)
        await (clients.stop(old_id) if old_id == pid else _pending(old_id))
        await _pending(new_id)
        return f"still paying directly, now at {whose} prices. The subscription goes on."
    if old_id != pid:  # it leaves a group whose dealerships each pay
        await _pending(old_id)
        if new_id == pid and await _billed(pid, old):
            await db[clients.COLL].update_one({"id": pid}, {
                "$set": {"id": pid, "active": True, "payer_mode": "dealership", "overrides": old.get("overrides") or {},
                         "started_at": now_utc(), "sync_pending": True, "lago_error": None},
                "$unset": {"stopped_at": ""}}, upsert=True)
            return "billed directly from now, at the same prices. The subscription goes on. Stop it under Billing, Clients and payers, if it shouldn't."
        if new_id == pid:
            return "no longer billed with the group. To go on billing, start it under Billing, Clients and payers."
    else:
        await clients.stop(pid)
    return "own billing stops, with a final invoice. " + (
        f"{group} pays from now." if pays else f"Billing isn't started for {group}, so nothing more is charged until you start it.")


async def _billed(pid: str, rec: dict) -> bool:
    """Whether anything has been billed through this payer yet: Lago runs its subscription, or a charge is waiting."""
    return pid in (rec.get("synced") or []) or bool(
        await db[capture.CHARGES].find_one({"payer": pid, "status": {"$in": ["pending", "rejected"]}}, {"_id": 1}))


async def _same_or_lower(name: str, whose: str, old: dict, new: dict) -> None:
    """A move never raises what a payer already pays: Lago would bill the whole running month at the new prices."""
    from billing import provision
    cat = await items.current()
    had, gets = provision.prices(old, cat), provision.prices(new, cat)
    billed = ["subscription", *(i["code"] for i in cat["items"] if i["enabled"])]
    if any(gets[code] > had[code] for code in billed):
        raise HTTPException(409, f"{name} pays less now than at {whose} prices. Make the prices the same or stop billing "
                                 "it, then change the group.")


async def _deleted(group: dict) -> list[str]:
    """The deleted group's own client: stopped, with what its final invoice needs kept on it."""
    cid = f"grp-{group['id']}"
    rec = await db[clients.COLL].find_one({"id": cid}, {"_id": 0, "active": 1, "payer_mode": 1})
    if not rec:
        return []
    await db[clients.COLL].update_one({"id": cid}, {"$set": {"deleted_group": {
        "name": group.get("name"), "address": group.get("address"), "dealership_ids": group.get("dealership_ids") or []}}})
    if not rec.get("active"):
        return []
    await clients.stop(cid)
    return [f"{group.get('name')}: billing stops" + (", with a final invoice." if clients.mode_of(cid, rec) == "group" else ".")]
