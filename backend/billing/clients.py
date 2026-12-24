"""Billing clients and their payers.

A client is a dealer group, or a dealership that is in no group. Its billing record (`billing_clients`, id `grp-<id>` or
`dlr-<id>`) says whether billing is started, who pays and any own prices. A group's payer is the group itself (`grp-<id>`)
or each of its dealerships (`dlr-<id>`), as the admin chose; a lone dealership pays for itself. A payer is one Lago
customer (external_id = the payer id) with one subscription (`sub-<payer id>`).

Only started clients are charged: payer_for() is None for every other dealership, so nothing is recorded for it. When a
dealer group changes, billing changes with it in the same step (groups.py)."""
from __future__ import annotations

import contextlib
import re
import time

import docstore
import governance
from core.db import db
from core.util import now_utc

from billing import config

COLL = "billing_clients"
LOCK = "billing-clients"
TTL_S = 60
_payers: dict = {}  # dealership id -> (when read, payer id or None): this server's reading, for TTL_S

EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def sub_id(payer: str) -> str:
    return f"sub-{payer}"


def forget() -> None:
    _payers.clear()


@contextlib.asynccontextmanager
async def changing():
    """One change to who is billed at a time (start, stop, who pays; a group change takes the same lock, groups.py)."""
    await docstore.prepare(db, (COLL, "dealer_groups", "dealerships"))
    async with docstore.transaction(db):
        await docstore.lock(LOCK)
        yield


async def stop(client_id: str) -> None:
    """No new charges for this client; the sync sends what is left and ends its subscriptions (final invoice)."""
    await db[COLL].update_one({"id": client_id}, {"$set": {"active": False, "stopped_at": now_utc(), "sync_pending": True}})


async def client_of(dealership_id: str) -> str:
    """The id of the billing client a dealership belongs to: its group's, or its own."""
    group = await db.dealer_groups.find_one({"dealership_ids": dealership_id}, {"_id": 0, "id": 1})
    return f"grp-{group['id']}" if group else f"dlr-{dealership_id}"


def mode_of(client_id: str, rec: dict | None) -> str:
    """Who pays: "group" or "dealership". Until an admin chooses, a group pays for all its dealerships."""
    return (rec or {}).get("payer_mode") or ("group" if client_id.startswith("grp-") else "dealership")


def payer_in(client_id: str, rec: dict | None, dealership_id: str) -> str | None:
    """The payer for a dealership of this client, or None when the client isn't billed."""
    if not rec or not rec.get("active"):
        return None
    return client_id if client_id.startswith("grp-") and mode_of(client_id, rec) == "group" else f"dlr-{dealership_id}"


async def payer_for(dealership_id: str | None) -> str | None:
    """Who is charged for what this dealership does, or None (not billed). Read at most once a TTL_S per dealership: two
    small reads, and only when a billable action happens."""
    if not dealership_id:
        return None
    hit = _payers.get(dealership_id)
    if hit and time.monotonic() - hit[0] < TTL_S:
        return hit[1]
    cid = await client_of(dealership_id)
    rec = await db[COLL].find_one({"id": cid}, {"_id": 0, "active": 1, "payer_mode": 1, "synced": 1})
    payer = payer_in(cid, rec, dealership_id)
    if payer and payer not in (rec.get("synced") or []):  # a payer Lago doesn't know yet (a dealership joined): set up
        await db[COLL].update_one({"id": cid}, {"$set": {"sync_pending": True}})
    _payers[dealership_id] = (time.monotonic(), payer)
    return payer


async def billed_by(payer: str) -> dict | None:
    """The started client that bills through `payer` now (its id and the payers Lago knows for it), or None."""
    cid = await client_of(payer[4:]) if payer.startswith("dlr-") else payer
    rec = await db[COLL].find_one({"id": cid}, {"_id": 0, "id": 1, "active": 1, "payer_mode": 1, "synced": 1})
    return rec if payer_in(cid, rec, payer[4:]) == payer else None


def ending(rec: dict, payer: str) -> dict | None:
    """The recorded ending of this payer's current subscription at a client (sync._retire), or None while it runs."""
    last, began = ((rec.get("ended") or {}).get(payer) or [None])[-1], (rec.get("started") or {}).get(payer)
    return None if not last or (began and last["asked"] < began) else last


async def running() -> set[str]:
    """The payers Lago runs a subscription for: set up, and not being ended."""
    recs = await db[COLL].find({"synced.0": {"$exists": True}}, {"_id": 0, "synced": 1, "started": 1, "ended": 1}).to_list(5000)
    return {p for r in recs for p in r["synced"] if not ending(r, p)}


async def payers(rec: dict) -> list[str]:
    """The payers of a client, as who pays is set now."""
    cid = rec["id"]
    if cid.startswith("grp-"):
        if mode_of(cid, rec) == "group":
            return [cid]
        group = await db.dealer_groups.find_one({"id": cid[4:]}, {"_id": 0, "dealership_ids": 1}) or {}
        ids = group.get("dealership_ids") or []
    else:
        ids = [cid[4:]]
    known = await db.dealerships.find({"id": {"$in": ids}}, {"_id": 0, "id": 1}).to_list(len(ids) or 1)
    return [f"dlr-{d['id']}" for d in known]


async def describe(rec: dict) -> list[dict]:
    """The payers of a started or stopped client, with what Lago's customer carries (payer_details)."""
    return [await payer_details(p) for p in await payers(rec)]


async def group_of(payer: str) -> dict:
    """The name, billing address and dealerships of a group payer (`grp-<id>`). A deleted group's (`deleted`) are the ones
    it had: kept on its client as it was deleted (groups.py), or, deleted before that was kept, still in the trash."""
    group = await db.dealer_groups.find_one({"id": payer[4:]}, {"_id": 0, "name": 1, "address": 1, "dealership_ids": 1})
    if group:
        return group
    rec = await db[COLL].find_one({"id": payer}, {"_id": 0, "deleted_group": 1}) or {}
    kept = rec.get("deleted_group")
    if not kept:
        row = await db[governance.TRASH_COLLECTION].find_one({"collection": "dealer_groups", "entity_id": payer[4:]},
                                                             {"_id": 0, "bundle": 1})
        kept = row["bundle"][0]["documents"][0] if row else {}
    return {"name": kept.get("name"), "address": kept.get("address"), "dealership_ids": kept.get("dealership_ids") or [],
            "deleted": True}


async def names(payer_ids) -> dict:
    gids = [p[4:] for p in payer_ids if p.startswith("grp-")]
    dids = [p[4:] for p in payer_ids if p.startswith("dlr-")]
    out = {f"grp-{g['id']}": g.get("name") for g in await db.dealer_groups.find(
        {"id": {"$in": gids}}, {"_id": 0, "id": 1, "name": 1}).to_list(None)}
    out.update({f"dlr-{d['id']}": d.get("name") for d in await db.dealerships.find(
        {"id": {"$in": dids}}, {"_id": 0, "id": 1, "name": 1}).to_list(None)})
    for p in payer_ids:  # a deleted group that still owes, waits for its final invoice, or holds credits
        if p.startswith("grp-") and p not in out:
            out[p] = (await group_of(p)).get("name")
    return out


async def replaced(payer_ids: list[str]) -> dict[str, list[str]]:
    """Which of these payers no longer pay for any of their dealerships (who pays changed, a dealership joined a group,
    a group was deleted), each with the payers those dealerships have now. As who pays is set, whether or not billing is
    started: a client that is only stopped still pays when it starts again."""
    if not payer_ids:
        return {}
    groups = {f"grp-{g['id']}": g.get("dealership_ids") or [] for g in await db.dealer_groups.find(
        {}, {"_id": 0, "id": 1, "dealership_ids": 1}).to_list(1000)}
    modes = {r["id"]: r for r in await db[COLL].find({"payer_mode": {"$ne": None}}, {"_id": 0, "id": 1, "payer_mode": 1}).to_list(6000)}
    group = {d: gid for gid, ids in reversed(groups.items()) for d in ids}  # in two groups: the first, as in client_of
    had = {p: [p[4:]] if p.startswith("dlr-") else groups[p] if p in groups else (await group_of(p))["dealership_ids"]
           for p in payer_ids}
    there = {d["id"] for d in await db.dealerships.find({"id": {"$in": sorted({i for ids in had.values() for i in ids})}},
                                                        {"_id": 0, "id": 1}).to_list(None)}

    def pays(did: str) -> str:
        gid = group.get(did)
        return gid if gid and mode_of(gid, modes.get(gid)) == "group" else f"dlr-{did}"
    now = {p: sorted({pays(d) for d in ids if d in there}) for p, ids in had.items()}
    return {p: to for p, to in now.items() if to and p not in to}


async def details_changed(payer: str) -> None:
    """A payer's name, address, VAT number or accounts email changed on its own record: the next sync sends Lago its
    customer again. Nothing for a payer Lago doesn't know, or while billing is off. In the caller's transaction."""
    if config.enabled():
        await db[COLL].update_many({"synced": payer}, {"$set": {"sync_pending": True, "updated_at": now_utc()}})


async def payer_details(payer: str) -> dict:
    """One payer with its own name, address, VAT number and billing email, for its Lago customer and its tax invoice,
    whoever is billed through it now: a final invoice arrives after its dealership joined or left a group, who pays
    changed, or its group was deleted. A dealership's details come from its own client first (what its invoices said
    while it was on its own), except in a group whose dealerships each pay: then from its own record first, with the
    group's billing email as the last resort."""
    own = await db[COLL].find_one({"id": payer}, {"_id": 0, "billing_email": 1, "vat_no": 1}) or {}
    if payer.startswith("grp-"):
        group = await group_of(payer)
        return _payer(payer, group.get("name") or payer, group.get("address"), own.get("vat_no"), own.get("billing_email"))
    d = await db.dealerships.find_one({"id": payer[4:]}, {"_id": 0, "name": 1, "address": 1, "vat_no": 1,
                                                          "accounts_contact.email": 1}) or {}
    contact = (d.get("accounts_contact") or {}).get("email")
    cid = await client_of(payer[4:])
    group = {} if cid == payer else await db[COLL].find_one({"id": cid}, {"_id": 0, "payer_mode": 1, "billing_email": 1}) or {}
    if cid != payer and mode_of(cid, group) == "dealership":
        vat, email = d.get("vat_no") or own.get("vat_no"), contact or own.get("billing_email") or group.get("billing_email")
    else:
        vat, email = own.get("vat_no") or d.get("vat_no"), own.get("billing_email") or contact
    return _payer(payer, d.get("name") or payer, d.get("address"), vat, email)


def _payer(pid: str, name: str, address, vat, email) -> dict:
    """Every field is always sent: Lago keeps the old value of one that is left out, and null empties it (#1499)."""
    email = str(email or "").strip()
    return {"id": pid, "customer": {
        "external_id": pid, "name": str(name)[:200], "legal_name": str(name)[:200], "currency": config.CURRENCY,
        "country": "ZA", "timezone": config.TIMEZONE, "net_payment_term": config.NET_PAYMENT_TERM_DAYS,
        "address_line1": str(address)[:500] if address else None,  # Lago's own limit; five full lines are 418
        "tax_identification_number": str(vat)[:50] if vat else None,
        "email": email if EMAIL.match(email) else None}}
