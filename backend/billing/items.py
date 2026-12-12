"""The billable items and the monthly subscription amount: set by an admin, stored here, pushed to Lago by the sync job.

The catalogue (codes and the plain names a dealer sees on an invoice) is fixed by the code; whether an item is on and
what it costs (cents, excluding VAT) are data. Nothing is on and nothing costs anything until an admin says so, so a
charge is never invented by a default. Each code is also the item's Lago billable metric code."""
from __future__ import annotations

import time
from decimal import Decimal

from core.db import db
from core.util import now_utc

ITEMS = {
    "ownership_report": "Ownership history report",
    "accident_report": "Accident and claims history report",
    "service_report": "Service history report",
    "vin_report": "VIN report",
    "trust_report": "TradeAPP Trust Report",
}
# Which item a report order is, by the type its order row carries (vehicle_reports, vin_reports, kredo_vin_history,
# CarTrust). Any type not listed is a VIN report (factory options and VIN decodes).
REPORT_ITEM = {
    "kredo_cartrust": "ownership_report",
    "vin_history": "accident_report", "kredo_vin_history": "accident_report",
    "kredo_service_history": "service_report", "landrover_osh": "service_report",
}
MAX_CENTS = 100_000_000  # R1,000,000: a typing slip, not a price
COLL, SETTINGS = "billing_items", "billing_settings"
TTL_S = 60  # an admin's change reaches the capture on this server at once (forget) and on another within this

_on: dict = {"at": 0.0, "codes": frozenset()}


def item_for_report(report_type: str | None) -> str:
    return REPORT_ITEM.get(report_type or "", "vin_report")


def forget() -> None:
    _on["at"] = 0.0


async def is_on(code: str) -> bool:
    """Whether charges for `code` are recorded. Read from the database at most once a TTL_S, a few bytes."""
    if code not in ITEMS:
        return False
    if time.monotonic() - _on["at"] > TTL_S or not _on["at"]:
        rows = await db[COLL].find({"enabled": True}, {"_id": 0, "id": 1}).to_list(len(ITEMS))
        _on.update(at=time.monotonic(), codes=frozenset(r["id"] for r in rows))
    return code in _on["codes"]


def amount(cents: int) -> str:
    """Lago's standard-charge `amount`: a decimal string in rands."""
    return f"{Decimal(int(cents)).scaleb(-2):.2f}"


async def current() -> dict:
    """{"subscription_cents": n, "items": [{code, name, enabled, price_cents}]}: the stored values over the defaults
    (off, 0)."""
    stored = {r["id"]: r for r in await db[COLL].find({}, {"_id": 0}).to_list(len(ITEMS))}
    plan = await db[SETTINGS].find_one({"id": "plan"}, {"_id": 0}) or {}
    return {"subscription_cents": int(plan.get("subscription_cents") or 0),
            "items": [{"code": c, "name": n, "enabled": bool(stored.get(c, {}).get("enabled")),
                       "price_cents": int(stored.get(c, {}).get("price_cents") or 0)} for c, n in ITEMS.items()]}


async def save(subscription_cents: int | None, changes: dict[str, dict]) -> None:
    """Store the admin's changes (validated by the route) and ask the sync job to push the catalogue to Lago."""
    now = now_utc()
    for code, c in changes.items():
        await db[COLL].update_one({"id": code}, {"$set": {**c, "updated_at": now}}, upsert=True)
    plan = {"catalogue_dirty": True, "updated_at": now}
    if subscription_cents is not None:
        plan["subscription_cents"] = subscription_cents
    await db[SETTINGS].update_one({"id": "plan"}, {"$set": plan}, upsert=True)
    forget()

# Fixture for #793: never merged.
FIXTURE_793 = 1
