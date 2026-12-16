"""What each paying client owes now (#1188), for the admin's Balances tab. Admins only; registered only while billing is on.

    GET /api/admin/billing/balances[?fresh=true]   one row per payer: unpaid on issued invoices (and how much is overdue),
                                                   this month so far (an estimate) with its lines, and the total

**Unpaid** comes from TradeAPP's own invoice rows (billing_invoices): what is still due on every open invoice.

**This month so far** is an estimate of the payer's next invoice from what Lago has received. Lago v1.57.0's
`GET /customers/:id/current_usage` gives the period and its usage charges with VAT, but not the plan's own fee
(Invoices::CustomerUsageService builds fees from the plan's charges only). So the subscription to date is added here as
Lago bills a calendar month (provision.py): the monthly price of the plan Lago holds for the payer (`GET /plans/:code`,
so a price change that hasn't reached Lago yet is not counted early) times the period's days so far, over the days in
that month, plus VAT.

**Never a silent zero.** A month that can't be read leaves the row's total unknown (None) and the row incomplete, and the
summary counts such rows. The states: "ok"; "none" (Lago says the payer has no customer or no running subscription, by
its error code); "unavailable" (Lago failed, refused for any other reason or sent something malformed); "not_in_lago" (a
started client whose payer the sync hasn't set up yet); "final_invoice_due" (a client stopped this month or last whose
final invoice hasn't arrived from Lago). Charges recorded but not yet in Lago (pending or refused) are counted per payer:
the estimate leaves them out, and the screen says so.

Lago is TradeAPP's own server (no supplier cost). Its answers are kept CACHE_S per payer, keyed also by the SAST day and
the client's last set-up in Lago, so a new day or a re-provisioned subscription reads again. `fresh` reads again, but not
more than once every FRESH_MIN_S. One read of Lago runs at a time on this server (a second request waits and is served
from the cache), at most AT_ONCE payers at once. A failure is never cached."""
from __future__ import annotations

import asyncio
import calendar
import time
from datetime import date, datetime, timedelta
from urllib.parse import quote

from fastapi import APIRouter, Depends, Response

from core.auth import require_admin
from core.db import db
from core.util import SAST

from billing import capture, clients, config, invoices, items, provision, sync
from billing.client import Lago, LagoError
from billing.dunning import today_sast

router = APIRouter(prefix="/api", tags=["billing"])
CACHE_S = 300
FRESH_MIN_S = 10
AT_ONCE = 6
STOPPED_WINDOW_DAYS = 62  # a client stopped within this long may still have its final invoice on the way
_cache: dict = {}  # (payer, SAST day, client's synced_at) -> (when read, {"usage", "plan_cents"} or "none")
_lock = asyncio.Lock()
NONE_CODES = {(404, "customer_not_found"), (405, "no_active_subscription"), (404, "plan_not_found")}
UNKNOWN = ("unavailable", "not_in_lago", "final_invoice_due")


def forget() -> None:
    _cache.clear()


def _vat(cents: int) -> int:
    return round(cents * int(config.VAT_PERCENT) / 100)


def _sast_date(stamp: str) -> date:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00")).astimezone(SAST).date()


def month_so_far(usage: dict, sub_cents: int, today: date) -> dict:
    """The next invoice as it stands today, from Lago's period and usage and the plan's monthly price. Lago's price per day
    for a calendar month is the monthly price over the days in that month; the days so far are clamped to the period.
    Raises ValueError on a reply that isn't Lago's shape."""
    if usage.get("currency") not in (None, config.CURRENCY):
        raise ValueError("currency")
    start, end = _sast_date(usage["from_datetime"]), _sast_date(usage["to_datetime"])
    if end < start:
        raise ValueError("period")
    month_days = calendar.monthrange(end.year, end.month)[1]
    days = min(max(0, (today - start).days + 1), (end - start).days + 1)
    sub = round(int(sub_cents) * days / month_days)
    lines = [{"name": f"{config.SUBSCRIPTION_NAME} ({days} of {month_days} days)", "units": days,
              "amount_cents": sub, "vat_cents": _vat(sub)}]
    for c in usage.get("charges_usage") or []:
        cents, units = int(c.get("amount_cents") or 0), float(c.get("units") or 0)
        if not cents and not units:
            continue
        name = (c.get("charge") or {}).get("invoice_display_name") or (c.get("billable_metric") or {}).get("name") or "Charge"
        lines.append({"name": str(name)[:120], "units": units, "amount_cents": cents, "vat_cents": None})
    subtotal = sub + int(usage.get("amount_cents") or 0)
    vat = _vat(sub) + int(usage.get("taxes_amount_cents") or 0)
    return {"state": "ok", "from": start.isoformat(), "to": end.isoformat(), "lines": lines,
            "subtotal_cents": subtotal, "vat_cents": vat, "total_cents": subtotal + vat}


async def _get(lago: Lago, path: str):
    """Lago's JSON, "none" for an answer that means no customer, subscription or plan, or raises LagoError."""
    r = await lago.request("GET", path)
    if r.status_code == 200:
        return r.json()
    try:
        code = (r.json() or {}).get("code")
    except ValueError:
        code = None
    if (r.status_code, code) in NONE_CODES:
        return "none"
    raise LagoError(f"HTTP {r.status_code}")


async def _read(lago: Lago, gate: asyncio.Semaphore, payer: str):
    """{"usage", "plan_cents"} for a payer, "none", or "unavailable" (not kept)."""
    async with gate:
        try:
            usage = await _get(lago, f"/customers/{quote(payer)}/current_usage?external_subscription_id="
                                     f"{quote(clients.sub_id(payer))}")
            if usage == "none":
                return "none"
            plan = await _get(lago, f"/plans/{quote(config.plan_code(payer))}")
            if plan == "none":
                return "unavailable"  # a running subscription without its plan: not a state to guess from
            return {"usage": usage["customer_usage"], "plan_cents": int(plan["plan"]["amount_cents"])}
        except (LagoError, ValueError, KeyError, TypeError):
            return "unavailable"


async def _lago_reads(keys: dict, fresh: bool) -> dict:
    """payer -> Lago's answer, from the cache where it is current. One read of Lago at a time on this server."""
    async with _lock:
        now = time.monotonic()
        for k in [k for k, (at, _) in _cache.items() if now - at >= CACHE_S]:
            del _cache[k]
        want = [p for p, k in keys.items() if k not in _cache or (fresh and now - _cache[k][0] >= FRESH_MIN_S)]
        if want:
            gate = asyncio.Semaphore(AT_ONCE)
            async with Lago(config.api_url(), config.api_key()) as lago:
                got = await asyncio.gather(*(_read(lago, gate, p) for p in want))
            for p, g in zip(want, got):
                if g != "unavailable":
                    _cache[keys[p]] = (time.monotonic(), g)
                else:
                    _cache.pop(keys[p], None)
            fetched = dict(zip(want, got))
        else:
            fetched = {}
        return {p: fetched[p] if p in fetched else _cache[k][1] for p, k in keys.items()}


async def _names(payers: set[str]) -> dict:
    gids = [p[4:] for p in payers if p.startswith("grp-")]
    dids = [p[4:] for p in payers if p.startswith("dlr-")]
    out = {f"grp-{g['id']}": g.get("name") for g in await db.dealer_groups.find(
        {"id": {"$in": gids}}, {"_id": 0, "id": 1, "name": 1}).to_list(None)}
    out.update({f"dlr-{d['id']}": d.get("name") for d in await db.dealerships.find(
        {"id": {"$in": dids}}, {"_id": 0, "id": 1, "name": 1}).to_list(None)})
    return out


@router.get("/admin/billing/balances")
async def balances(response: Response, fresh: bool = False, current: dict = Depends(require_admin)):
    response.headers["Cache-Control"] = "no-store"
    today = date.fromisoformat(today_sast())
    recs = await db[clients.COLL].find({}, {"_id": 0, "id": 1, "active": 1, "synced": 1, "synced_at": 1, "sync_pending": 1,
                                            "stopped_at": 1, "payer_mode": 1, "overrides": 1, "lago_prices": 1}).to_list(None)
    cat = await items.current()
    in_lago: dict = {}  # payer -> its client's record
    waiting_setup: set = set()
    stopped: dict = {}  # payer -> stopped date, for clients stopped within STOPPED_WINDOW_DAYS
    for r in recs:
        for p in r.get("synced") or []:
            in_lago[p] = r
        if r.get("active") and r.get("sync_pending"):
            waiting_setup |= {p["id"] for p in await clients.describe(r)} - set(r.get("synced") or [])
        if not r.get("active") and r.get("stopped_at") and _sast_date(r["stopped_at"]) >= today - timedelta(days=STOPPED_WINDOW_DAYS):
            for p in await clients.describe(r):
                stopped.setdefault(p["id"], _sast_date(r["stopped_at"]))
    owing = await db[invoices.COLL].find({"state": "open"}, {"_id": 0, "payer": 1, "due_date": 1, "total_cents": 1,
                                                             "paid_cents": 1}).to_list(None)
    finals = {}
    if stopped:
        for inv in await db[invoices.COLL].find({"payer": {"$in": list(stopped)}}, {"_id": 0, "payer": 1, "issuing_date": 1}).to_list(None):
            if inv.get("issuing_date") and inv["issuing_date"] >= stopped[inv["payer"]].isoformat():
                finals[inv["payer"]] = True
    final_due = {p for p in stopped if p not in finals and p not in in_lago}
    waiting: dict = {}
    for ch in await db[capture.CHARGES].find({"status": {"$in": ["pending", "rejected"]}}, {"_id": 0, "payer": 1}).to_list(None):
        waiting[ch["payer"]] = waiting.get(ch["payer"], 0) + 1

    by_payer: dict = {}
    for o in owing:
        by_payer.setdefault(o["payer"], []).append(o)
    payers = set(in_lago) | waiting_setup | final_due | set(by_payer)
    usage = {}
    if config.enabled() and in_lago:
        usage = await _lago_reads({p: (p, today.isoformat(), r.get("synced_at")) for p, r in in_lago.items()}, fresh)
    names = await _names(payers)

    rows = []
    for p in sorted(payers, key=lambda p: (names.get(p) or p).lower()):
        due = [(o, o["total_cents"] - int(o.get("paid_cents") or 0)) for o in by_payer.get(p, [])]
        unpaid = sum(c for _, c in due)
        overdue = sum(c for o, c in due if o.get("due_date") and o["due_date"] < today.isoformat())
        pending_price = False
        if p in in_lago:
            u = usage.get(p, "unavailable")
            month = {"state": u} if isinstance(u, str) else None
            if month is None:
                try:
                    month = month_so_far(u["usage"], u["plan_cents"], today)
                except (KeyError, TypeError, ValueError):
                    month = {"state": "unavailable"}
            rec = in_lago[p]
            pending_price = bool(rec.get("sync_pending")) or (
                isinstance(u, dict) and provision.prices(rec, cat)["subscription"] != u["plan_cents"])
        elif p in waiting_setup:
            month = {"state": "not_in_lago"}
        elif p in final_due:
            month = {"state": "final_invoice_due"}
        else:
            month = {"state": "none"}
        known = month["state"] not in UNKNOWN
        month_cents = month.get("total_cents") or 0
        rows.append({"payer": p, "name": names.get(p) or p, "open_invoices": len(due), "unpaid_cents": unpaid,
                     "overdue_cents": overdue, "month": month, "complete": known,
                     "total_cents": unpaid + month_cents if known else None, "known_cents": unpaid + month_cents,
                     "charges_waiting": waiting.get(p, 0), "price_change_pending": pending_price})
    unknown = [r for r in rows if not r["complete"]]
    return {"as_of": today.isoformat(), "currency": config.CURRENCY, "vat_percent": config.VAT_PERCENT,
            "cache_seconds": CACHE_S, "payers": rows,
            "summary": {"unpaid_cents": sum(r["unpaid_cents"] for r in rows),
                        "overdue_cents": sum(r["overdue_cents"] for r in rows),
                        "month_known_cents": sum(r["month"].get("total_cents") or 0 for r in rows),
                        "known_cents": sum(r["known_cents"] for r in rows),
                        "complete": not unknown, "incomplete_payers": len(unknown),
                        "charges_waiting": sum(waiting.get(r["payer"], 0) for r in rows),
                        "last_sync_done_at": sync.STATUS.get("last_done_at"), "last_sync_ok": sync.STATUS.get("last_pass_ok")}}
