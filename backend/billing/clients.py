"""Billing clients and their payers.

A client is a dealer group, or a dealership that is in no group. Its billing record (`billing_clients`, id `grp-<id>` or
`dlr-<id>`) says whether billing is started, who pays and any own prices. A group's payer is the group itself (`grp-<id>`)
or each of its dealerships (`dlr-<id>`), as the admin chose; a lone dealership pays for itself. A payer is one Lago
customer (external_id = the payer id) with one subscription (`sub-<payer id>`).

Only started clients are charged: payer_for() is None for every other dealership, so nothing is recorded for it."""
from __future__ import annotations

import re
import time

from core.db import db

from billing import config

COLL = "billing_clients"
TTL_S = 60
_payers: dict = {}  # dealership id -> (when read, payer id or None): this server's reading, for TTL_S

EMAIL = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def sub_id(payer: str) -> str:
    return f"sub-{payer}"


def forget() -> None:
    _payers.clear()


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


async def describe(rec: dict) -> list[dict]:
    """The payers of a started or stopped client, with what Lago's customer carries: name, address, VAT number, billing
    email, from the dealership or group record (the client's own billing email and VAT number first, for a group's and a
    lone dealership's own customer)."""
    cid = rec["id"]
    if cid.startswith("grp-"):
        group = await db.dealer_groups.find_one({"id": cid[4:]}, {"_id": 0, "id": 1, "name": 1, "dealership_ids": 1}) or {}
        if mode_of(cid, rec) == "group":
            return [_payer(cid, group.get("name") or cid, None, rec.get("vat_no"), rec.get("billing_email"))]
        ids = group.get("dealership_ids") or []
    else:
        ids = [cid[4:]]
    out = []
    for d in await db.dealerships.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "name": 1, "address": 1, "vat_no": 1,
                                                              "accounts_contact.email": 1}).to_list(len(ids) or 1):
        own = cid.startswith("dlr-")  # a lone dealership: the client's own fields come first
        email = (rec.get("billing_email") if own else None) or (d.get("accounts_contact") or {}).get("email") \
            or rec.get("billing_email")
        vat = (rec.get("vat_no") if own else None) or d.get("vat_no")
        out.append(_payer(f"dlr-{d['id']}", d.get("name") or d["id"], d.get("address"), vat, email))
    return out


def _payer(pid: str, name: str, address, vat, email) -> dict:
    return {"id": pid, "customer": {
        "external_id": pid, "name": str(name)[:200], "legal_name": str(name)[:200], "currency": config.CURRENCY,
        "country": "ZA", "timezone": config.TIMEZONE, "net_payment_term": config.NET_PAYMENT_TERM_DAYS,
        **({"address_line1": str(address)[:255]} if address else {}),
        **({"tax_identification_number": str(vat)[:50]} if vat else {}),
        **({"email": str(email).strip()} if email and EMAIL.match(str(email).strip()) else {})}}
