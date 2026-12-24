"""The billable items and the monthly subscription amount: set by an admin, stored here, pushed to Lago by the sync job.

The catalogue (codes and the plain names a dealer sees on an invoice) is fixed by the code; whether an item is on, what it
costs in rands (cents, excluding VAT) and in prepaid credits (whole credits, 0 = credits not taken) are data. Nothing is
on and nothing costs anything until an admin says so, so a charge is never invented by a default. Each code is also the
item's Lago billable metric code, so a code is never renamed: only its name changes (#1479)."""
from __future__ import annotations

import time
from decimal import Decimal

import docstore
from core.db import db
from core.util import now_utc

# One item per report, plus the Trust Report fee, charged once per car (owner, 23 Dec 2026, #1479).
ITEMS = {
    "ownership_report": "Ownership history report",
    "accident_report": "Accident and claims history report",
    "service_report": "Service history report",
    "vin_report": "Spec data report",  # factory options and VIN decodes
    "finance_history": "Finance history",
    "tyres_recall": "Tyres and recall analysis",
    "trust_report": "Trust Report fee",
}
# Which item a report order is, by the type its order row carries (vehicle_reports, vin_reports, kredo_vin_history,
# CarTrust). Any type not listed is a spec data report (factory options and VIN decodes).
REPORT_ITEM = {
    "kredo_cartrust": "ownership_report",
    "vin_history": "accident_report", "kredo_vin_history": "accident_report",
    "kredo_service_history": "service_report", "landrover_osh": "service_report",
}
MAX_CENTS = 100_000_000  # R1,000,000: a typing slip, not a price
MAX_CREDITS = 100_000  # a typing slip, not a credit price or a bundle
COLL, SETTINGS = "billing_items", "billing_settings"
TTL_S = 60  # an admin's change reaches the capture on this server at once (forget) and on another within this

_on: dict = {"at": 0.0, "codes": frozenset(), "credits": {}}


def item_for_report(report_type: str | None) -> str:
    return REPORT_ITEM.get(report_type or "", "vin_report")


def forget() -> None:
    _on["at"] = 0.0


async def _read() -> None:
    """The items that are on and their credit prices, read from the database at most once a TTL_S, a few bytes."""
    if time.monotonic() - _on["at"] > TTL_S or not _on["at"]:
        rows = await db[COLL].find({"enabled": True}, {"_id": 0, "id": 1, "credit_price": 1}).to_list(len(ITEMS))
        _on.update(at=time.monotonic(), codes=frozenset(r["id"] for r in rows),
                   credits={r["id"]: int(r.get("credit_price") or 0) for r in rows})


async def is_on(code: str) -> bool:
    """Whether charges for `code` are recorded."""
    if code not in ITEMS:
        return False
    await _read()
    return code in _on["codes"]


async def credit_price(code: str) -> int:
    """The item's price in credits while it is on; 0 means it is never paid with credits."""
    if code not in ITEMS:
        return 0
    await _read()
    return _on["credits"].get(code, 0)


def amount(cents: int) -> str:
    """Lago's standard-charge `amount`: a decimal string in rands."""
    return f"{Decimal(int(cents)).scaleb(-2):.2f}"


async def current() -> dict:
    """{"subscription_cents": n, "items": [{code, name, enabled, price_cents, credit_price}]}: the stored values over the
    defaults (off, 0)."""
    stored, plan = await docstore.read_together(db, [(COLL, {}), (SETTINGS, {"id": "plan"})])
    stored, plan = {r["id"]: r for r in stored}, plan[0] if plan else {}
    return {"subscription_cents": int(plan.get("subscription_cents") or 0),
            "items": [{"code": c, "name": n, "enabled": bool(stored.get(c, {}).get("enabled")),
                       "price_cents": int(stored.get(c, {}).get("price_cents") or 0),
                       "credit_price": int(stored.get(c, {}).get("credit_price") or 0)} for c, n in ITEMS.items()]}


async def save(subscription_cents: int | None, changes: dict[str, dict]) -> None:
    """Store the admin's changes (validated by the route). A change Lago cares about (on or off, a rand price, the
    subscription) asks the sync job to push the catalogue; a credit price alone stays in TradeAPP."""
    now = now_utc()
    for code, c in changes.items():
        await db[COLL].update_one({"id": code}, {"$set": {**c, "updated_at": now}}, upsert=True)
    dirty = subscription_cents is not None or any(k != "credit_price" for c in changes.values() for k in c)
    if dirty:
        plan = {"catalogue_dirty": True, "updated_at": now}
        if subscription_cents is not None:
            plan["subscription_cents"] = subscription_cents
        await db[SETTINGS].update_one({"id": "plan"}, {"$set": plan}, upsert=True)
    forget()
