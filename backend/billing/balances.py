"""What each paying client owes now (#1188), for the admin's Balances tab. Admins only; registered only while billing is on.

    GET /api/admin/billing/balances[?fresh=true]   one row per payer: unpaid on issued invoices (and how much is overdue),
                                                   this month so far with its lines, and the total

**Unpaid** comes from TradeAPP's own invoice rows (billing_invoices): what is still due on every open invoice.

**This month so far** is what Lago will put on the payer's next invoice if nothing more happens. Lago v1.57.0's
`GET /customers/:id/current_usage` gives the period and its usage charges with VAT, but not the plan's own fee
(Invoices::CustomerUsageService builds fees from the plan's charges only). So the subscription to date is added here as
Lago bills it (provision.py): the payer's monthly price times the days from the period's start to today, over the days in
the month, plus VAT. The price is the client's effective one (its own over the catalogue's), which the sync gives Lago.

Lago is TradeAPP's own server (no supplier cost). Its answers are kept CACHE_S per payer on this server, so opening the
tab again costs nothing; `fresh` reads again. The payers are read at once, a few at a time. A payer Lago has no running
subscription for shows "none"; one Lago could not answer shows "unavailable", and is not cached."""
from __future__ import annotations

import asyncio
import calendar
import time
from datetime import date, datetime
from urllib.parse import quote

from fastapi import APIRouter, Depends, Response

from core.auth import require_admin
from core.db import db
from core.util import SAST

from billing import clients, config, invoices, items, provision
from billing.client import Lago, LagoError, LagoRefused
from billing.dunning import today_sast

router = APIRouter(prefix="/api", tags=["billing"])
CACHE_S = 300
AT_ONCE = 6
_usage: dict = {}  # payer -> (when read, Lago's customer_usage or None for no running subscription)


def forget() -> None:
    _usage.clear()


def _vat(cents: int) -> int:
    return round(cents * int(config.VAT_PERCENT) / 100)


def _sast_date(stamp: str) -> date:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone(SAST).date()


def month_so_far(usage: dict, sub_cents: int, today: date) -> dict:
    """The next invoice as it stands today: the subscription's days so far (Lago's price per day is the monthly price
    over the days in the month) and Lago's usage lines, each with VAT."""
    start = _sast_date(usage["from_datetime"])
    month_days = calendar.monthrange(today.year, today.month)[1]
    days = max(0, (today - start).days + 1)
    sub = round(sub_cents * days / month_days)
    lines = [{"name": f"{config.SUBSCRIPTION_NAME} ({days} of {month_days} days)", "units": days,
              "amount_cents": sub, "vat_cents": _vat(sub)}]
    for c in usage.get("charges_usage") or []:
        cents = int(c.get("amount_cents") or 0)
        units = float(c.get("units") or 0)
        if not cents and not units:
            continue
        name = (c.get("charge") or {}).get("invoice_display_name") or (c.get("billable_metric") or {}).get("name") or "Charge"
        lines.append({"name": name, "units": units, "amount_cents": cents, "vat_cents": None})
    usage_cents = int(usage.get("amount_cents") or 0)
    subtotal = sub + usage_cents
    vat = _vat(sub) + int(usage.get("taxes_amount_cents") or 0)
    return {"state": "ok", "from": start.isoformat(), "to": _sast_date(usage["to_datetime"]).isoformat(),
            "lines": lines, "subtotal_cents": subtotal, "vat_cents": vat, "total_cents": subtotal + vat}


async def _read(lago: Lago, gate: asyncio.Semaphore, payer: str, fresh: bool):
    """Lago's usage for a payer: a dict, None (no running subscription) or "unavailable"."""
    hit = _usage.get(payer)
    if hit and not fresh and time.monotonic() - hit[0] < CACHE_S:
        return hit[1]
    async with gate:
        try:
            body = await lago.ok("GET", f"/customers/{quote(payer)}/current_usage?external_subscription_id="
                                        f"{quote(clients.sub_id(payer))}")
            found = body.get("customer_usage") or None
        except LagoRefused as e:
            if str(e) not in ("HTTP 404", "HTTP 405", "HTTP 422"):  # no such customer, or no running subscription
                return "unavailable"
            found = None
        except LagoError:
            return "unavailable"
    _usage[payer] = (time.monotonic(), found)
    return found


async def _names(payers: set[str]) -> dict:
    gids = [p[4:] for p in payers if p.startswith("grp-")]
    dids = [p[4:] for p in payers if p.startswith("dlr-")]
    out = {f"grp-{g['id']}": g.get("name") for g in await db.dealer_groups.find(
        {"id": {"$in": gids}}, {"_id": 0, "id": 1, "name": 1}).to_list(len(gids) or 1)}
    out.update({f"dlr-{d['id']}": d.get("name") for d in await db.dealerships.find(
        {"id": {"$in": dids}}, {"_id": 0, "id": 1, "name": 1}).to_list(len(dids) or 1)})
    return out


@router.get("/admin/billing/balances")
async def balances(response: Response, fresh: bool = False, current: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "no-store"
    today = date.fromisoformat(today_sast())
    recs = await db[clients.COLL].find({},
                                       {"_id": 0, "id": 1, "active": 1, "synced": 1, "overrides": 1}).to_list(6000)
    cat = await items.current()
    sub_price = {p: provision.prices(r, cat)["subscription"] for r in recs for p in r.get("synced") or []}
    owing = await db[invoices.COLL].find({"state": "open"}, {"_id": 0, "payer": 1, "due_date": 1, "total_cents": 1,
                                                             "paid_cents": 1}).to_list(10000)
    payers = set(sub_price) | {o["payer"] for o in owing}
    if config.enabled() and sub_price:
        gate = asyncio.Semaphore(AT_ONCE)
        async with Lago(config.api_url(), config.api_key()) as lago:
            usage = dict(zip(sub_price, await asyncio.gather(*(_read(lago, gate, p, fresh) for p in sub_price))))
    else:
        usage = {}
    names = await _names(payers)
    rows = []
    for p in sorted(payers, key=lambda p: (names.get(p) or p).lower()):
        mine = [o for o in owing if o["payer"] == p]
        due = [(o, o["total_cents"] - int(o.get("paid_cents") or 0)) for o in mine]
        unpaid = sum(c for _, c in due)
        overdue = sum(c for o, c in due if o.get("due_date") and o["due_date"] < today.isoformat())
        u = usage.get(p)
        if p not in sub_price or u is None:
            month = {"state": "none"}
        elif u == "unavailable":
            month = {"state": "unavailable"}
        else:
            month = month_so_far(u, sub_price[p], today)
        rows.append({"payer": p, "name": names.get(p) or p, "open_invoices": len(mine), "unpaid_cents": unpaid,
                     "overdue_cents": overdue, "month": month,
                     "total_cents": unpaid + (month.get("total_cents") or 0)})
    return {"as_of": today.isoformat(), "currency": config.CURRENCY, "vat_percent": config.VAT_PERCENT,
            "cache_seconds": CACHE_S, "payers": rows}
