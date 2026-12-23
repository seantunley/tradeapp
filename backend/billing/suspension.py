"""A payer on hold for an unpaid invoice, and what that stops (#872).

A hold is one `billing_holds` row per payer (`grp-<id>` or `dlr-<id>`). A group payer's hold covers all its dealerships,
a dealership payer's covers that dealership. Held, a dealership's users can still sign in and view everything, its
invoices included; they can't submit or change cars, order reports, give or change covers, or download reports and PDFs.

The check is made once, where every signed-in request passes (core.auth: current_session and get_user_flexible), and
only for those kinds of request, so ordinary reads cost nothing. It is one small read per dealership a minute on this
server (TTL_S), cleared at once here when a hold changes. With billing off it returns at once."""
from __future__ import annotations

import re
import time

from fastapi import HTTPException

import docstore
from core.db import db
from core.util import now_utc

from billing import clients, config

COLL = "billing_holds"
TTL_S = 60
_held: dict = {}  # dealership id -> (when read, on hold)

# Writes a held dealership can't make: submitting and changing cars (their reports, covers, condition), photo
# uploads and scan links (both part of submitting), report orders and paid lookups, and covers given or declined.
_WRITES = re.compile(r"/api/(submissions|photo-uploads|scan-links|vin-reports|kredo|cover/submissions)(/|$)")
# Closing off a car already loaded stays open (owner, 11 Dec 2026): recording the outcome or My Offer, and declining a cover.
_CLOSE_OFF = re.compile(r"/api/submissions/[^/]+/(deal|covers/[^/]+/decline)")
# Downloads it can't make: every PDF (a path ending in .pdf, or /pdf[/<id>]), except its own invoice details.
_PDF = re.compile(r".*(\.pdf|/pdf(/[^/]+)?)$")
_ALLOWED_PDFS = frozenset({"/api/my-dealership/invoice-details.pdf"})
_OWN_INVOICE = re.compile(r"/api/billing/invoices/[^/]+/pdf")  # a held dealership must still get the invoice it owes (#892)


def forget() -> None:
    _held.clear()


def blocked(method: str, path: str) -> bool:
    """Is this a request a held dealership may not make?"""
    if method in ("GET", "HEAD"):
        return bool(_PDF.fullmatch(path)) and path not in _ALLOWED_PDFS and not _OWN_INVOICE.fullmatch(path)
    return method in ("POST", "PUT", "PATCH", "DELETE") and bool(_WRITES.match(path)) and not _CLOSE_OFF.fullmatch(path)


async def payer_dealerships(payer: str) -> list[str]:
    if payer.startswith("grp-"):  # a deleted group's: the ones it had, who get its final invoice's notices
        return list((await clients.group_of(payer)).get("dealership_ids") or [])
    return [payer[4:]]


async def on_hold(dealership_id: str | None) -> bool:
    """Whether this dealership is on hold: its group's hold (when the group pays) or its own."""
    if not dealership_id or not config.enabled():
        return False
    hit = _held.get(dealership_id)
    if hit and time.monotonic() - hit[0] < TTL_S:
        return hit[1]
    payers = sorted({await clients.client_of(dealership_id), f"dlr-{dealership_id}"})
    held = bool(await db[COLL].find_one({"id": {"$in": payers}, "active": True}, {"_id": 0, "id": 1}))
    _held[dealership_id] = (time.monotonic(), held)
    return held


async def guard(user: dict, method: str, path: str) -> None:
    """Refuse (402) a held dealership's write or download. Called for every signed-in request (core.auth)."""
    if user.get("role") != "dealer" or not blocked(method, path) or not config.enabled():
        return
    # A write acts for one dealership (core.tenancy). A download names no dealership here, so a group manager is held
    # back while any of their dealerships is on hold.
    ids = [user.get("dealership_id")] if method not in ("GET", "HEAD") else (user.get("dealership_ids") or [user.get("dealership_id")])
    for did in ids:
        if await on_hold(did):
            raise HTTPException(402, config.HOLD_MESSAGE)


async def hold(payer: str, reason: str, invoice_id: str | None, by: str) -> bool:
    """Put a payer on hold. False when it already was. Call inside the caller's transaction."""
    row = await db[COLL].find_one({"id": payer}, {"_id": 0, "active": 1})
    if row and row.get("active"):
        return False
    await db[COLL].update_one({"id": payer}, {"$set": {"id": payer, "active": True, "reason": reason, "invoice_id": invoice_id,
                                                       "since": now_utc(), "by": by, "lifted_at": None, "lifted_by": None}},
                              upsert=True)
    _changed()
    return True


async def lift(payer: str, by: str) -> bool:
    """Lift a payer's hold. False when it had none."""
    res = await db[COLL].update_one({"id": payer, "active": True}, {"$set": {"active": False, "lifted_at": now_utc(), "lifted_by": by}})
    _changed()
    return bool(res.modified_count)


def _changed() -> None:
    """This server reads the hold again at once, and again once the change is committed (a read in between can't keep
    the old answer). Another server sees it within TTL_S."""
    forget()
    docstore.after_commit(forget)


async def state(payer: str) -> dict | None:
    return await db[COLL].find_one({"id": payer, "active": True}, {"_id": 0, "id": 1, "reason": 1, "since": 1, "invoice_id": 1})
