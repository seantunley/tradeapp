"""What each paying client owes now (#1188), for the admin's Balances tab. Admins only; registered only while billing is on.

    GET /api/admin/billing/balances[?fresh=true]   one row per payer: unpaid on issued invoices (and how much is overdue),
                                                   this month so far (an estimate) with its lines, and the total

**Unpaid** comes from TradeAPP's own invoice rows (billing_invoices): what is still due on every open invoice.

**This month so far** is an estimate of the payer's next invoice from what Lago has received. Lago v1.57.0's
`GET /customers/:id/current_usage` gives the period and its usage charges with VAT, but not the plan's own fee
(Invoices::CustomerUsageService builds fees from the plan's charges only). So the subscription to date is added here as
Lago bills a calendar month (provision.py): the monthly price of the plan Lago holds for the payer (`GET /plans/:code`,
so a price change that hasn't reached Lago yet is not counted early) times the period's days so far, over the days in
that month, plus VAT. Days and months are Lago's own: in the zone Lago bills in, read off its period (UTC on a Lago
without a licence, which ignores the customer's SAST zone, #1206). Only a reply for the period that contains now
counts, and only once every field is checked (currency, whole-cent amounts in range, finite units): anything else is
"unavailable", and is never kept.

**Never a silent zero.** A month that can't be read leaves the row's total unknown (None), and the row and the summary
incomplete. The states:
- "ok";
- "none": Lago's own code says the payer has no customer or running subscription, and nothing says an invoice is still
  to come;
- "unavailable": Lago failed, refused for another reason, or sent something malformed or for another period;
- "not_in_lago": TradeAPP bills the payer (a started client, or charges recorded for it) but Lago doesn't run its
  subscription yet;
- "final_invoice_due": a subscription of the payer has ended (the client stopped, or who pays changed) and its final
  invoice hasn't arrived, and Lago runs no subscription for it now. The sync records one ending per subscription
  lifecycle on the client before it asks Lago for it (`ended.<payer>`, a list kept for good), then Lago's own
  termination time once Lago confirms it. Each ending waits for its own non-void subscription invoice whose period runs
  over that confirmed time, however long that takes; one invoice answers one ending, and an ending Lago hasn't
  confirmed is never answered. An issue date, a void invoice or another kind of invoice is no evidence. A payer billed
  again (a restart) still counts its earlier missing final invoices: the row's `final_invoices_due` keeps it
  incomplete, whatever its month's state.
Charges recorded but not yet in Lago (pending or refused) are counted per payer; a row with any is incomplete too (the
estimate covers what Lago has received), and every payer with such charges is listed.

Lago is TradeAPP's own server (no supplier cost). Its answers are kept CACHE_S per payer, keyed also by the SAST day and
the client's last set-up in Lago, so a new day or a re-provisioned subscription reads again. Checked plan fees can
be reused for PLAN_S across usage reads. A successful sync queues changed payers. `fresh` reads both again, but not
more than once every FRESH_MIN_S. One read of Lago runs at a time on this server (a second request waits and is served
from the cache), at most AT_ONCE payers at once. A failure is never cached as a balance, and one payer's failure never
stops the others; Lago is asked again for that payer only after FAIL_COOLDOWN_S, so an outage isn't read over and over."""
from __future__ import annotations

import asyncio
import calendar
import contextvars
import hashlib
import json
import logging
import math
import time
from datetime import date, datetime, timezone
from urllib.parse import quote

from fastapi import APIRouter, Depends, Response

from core.auth import require_admin
from core.db import db

from billing import capture, clients, config, invoices, items, provision, sync
from billing.client import Lago, LagoError
from billing.dunning import today_sast

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["billing"])
CACHE_S = 300
FRESH_MIN_S = 10
AT_ONCE = 5
PLAN_S = 3600  # recheck hourly, on plan sync, on a day boundary or on a manual refresh
_plans: dict[str, tuple[float, int]] = {}
_pending: set[str] = set()
_updating: set[str] = set()
_sync_task: asyncio.Task | None = None
FAIL_COOLDOWN_S = 30  # a payer Lago couldn't answer for is asked again only after this, even on a fresh read
MAX_CENTS = 10 ** 12  # far above any real amount: a larger one is a malformed reply
MAX_UNITS = 10 ** 9
_cache: dict = {}  # opaque payer/day/provider/sync key -> (when read, {"usage", "plan_cents"} or "none")
_failed: dict = {}  # cache key -> when Lago last couldn't answer for it (never a balance)
_lock = asyncio.Lock()
NO_SUBSCRIPTION = {(404, "customer_not_found"), (405, "no_active_subscription")}  # current_usage only
SNAPSHOT = "balance-estimates-v1"
_task: asyncio.Task | None = None
UNKNOWN = ("loading", "unavailable", "not_in_lago", "final_invoice_due")


def forget() -> None:
    _cache.clear()
    _failed.clear()
    _plans.clear()


def _vat(cents: int) -> int:
    return round(cents * int(config.VAT_PERCENT) / 100)


def _when(stamp: str) -> datetime:
    t = datetime.fromisoformat(str(stamp).replace("Z", "+00:00"))
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def _confirmed(entry) -> datetime | None:
    """An ending's confirmed termination time, to the second (as Lago's API gives an invoice's period), or None when Lago
    hasn't confirmed it, or it can't be read: then no invoice can answer it."""
    try:
        return _when(entry["at"]).replace(microsecond=0) if isinstance(entry, dict) and entry.get("at") else None
    except (TypeError, ValueError):
        return None


def _cents(v) -> int:
    if type(v) is not int or not 0 <= v <= MAX_CENTS:
        raise ValueError("amount")
    return v


def _units(v) -> float:
    u = float(v)
    if not math.isfinite(u) or not 0 <= u <= MAX_UNITS:
        raise ValueError("units")
    return u


def month_so_far(usage: dict, sub_cents: int, now: datetime) -> dict:
    """The next invoice as it stands now, from Lago's period and usage and the plan's monthly price. Lago's price per day
    for a calendar month is the monthly price over the days in that month, counted in the zone Lago bills in. Raises
    ValueError (or KeyError, TypeError) on a reply that isn't Lago's shape, isn't in rands or isn't for the period that
    contains now."""
    if not isinstance(usage, dict) or usage.get("currency") != config.CURRENCY:
        raise ValueError("currency")
    zone = invoices.lago_zone(usage["to_datetime"])  # Lago's own days and months (#1206)
    start, end = _when(usage["from_datetime"]).astimezone(zone).date(), _when(usage["to_datetime"]).astimezone(zone).date()
    today = now.astimezone(zone).date()
    if not start <= today <= end:
        raise ValueError("not the current period")
    if (start.year, start.month) != (end.year, end.month):
        raise ValueError("not one calendar month")  # a monthly calendar plan's period never spans two
    month_days = calendar.monthrange(end.year, end.month)[1]
    days = (today - start).days + 1
    sub = round(_cents(sub_cents) * days / month_days)
    lines = [{"name": f"{config.SUBSCRIPTION_NAME} ({days} of {month_days} days)", "units": days,
              "amount_cents": sub, "vat_cents": _vat(sub)}]
    charges = usage["charges_usage"]
    if not isinstance(charges, list):
        raise ValueError("charges")
    for c in charges:
        if not isinstance(c, dict):
            raise ValueError("charge")
        cents, units = _cents(c["amount_cents"]), _units(c["units"])
        if not cents and not units:
            continue
        charge, metric = c.get("charge") or {}, c.get("billable_metric") or {}
        if not isinstance(charge, dict) or not isinstance(metric, dict):
            raise ValueError("charge")
        name = charge.get("invoice_display_name") or metric.get("name") or "Charge"
        lines.append({"name": str(name)[:120], "units": units, "amount_cents": cents, "vat_cents": None})
    subtotal = sub + _cents(usage["amount_cents"])
    vat = _vat(sub) + _cents(usage["taxes_amount_cents"])
    return {"state": "ok", "from": start.isoformat(), "to": end.isoformat(), "lines": lines,
            "subtotal_cents": subtotal, "vat_cents": vat, "total_cents": subtotal + vat}


async def _get(lago: Lago, path: str, none_codes: set = frozenset()):
    """Lago's JSON object, "none" for one of `none_codes` (status, Lago's error code), else raises."""
    r = await lago.request("GET", path)
    try:
        body = r.json()
    except ValueError:
        body = None
    if r.status_code == 200:
        if not isinstance(body, dict):
            raise ValueError("not an object")
        return body
    if (r.status_code, body.get("code") if isinstance(body, dict) else None) in none_codes:
        return "none"
    raise LagoError(f"HTTP {r.status_code}")


async def _read(lago: Lago, gate: asyncio.Semaphore, payer: str, now: datetime, key: str, fresh: bool):
    """{"usage", "plan_cents"} for a payer (checked), "none", or "unavailable" (not kept). One payer's failure, of any
    kind, is that payer's alone."""
    async with gate:
        try:
            usage = await _get(lago, f"/customers/{quote(payer)}/current_usage?external_subscription_id="
                                     f"{quote(clients.sub_id(payer))}", NO_SUBSCRIPTION)
            if usage == "none":
                _plans.pop(key, None)
                return "none"
            cached = _plans.get(key)
            if fresh or not cached or time.monotonic() - cached[0] >= PLAN_S:
                _plans.pop(key, None)
                plan = await _get(lago, f"/plans/{quote(config.plan_code(payer))}")
                cents = _cents(plan["plan"]["amount_cents"])
                cached = (time.monotonic(), cents)
            checked = _compact({"usage": usage["customer_usage"], "plan_cents": cached[1]}, now)
            _plans[key] = cached  # reusing a plan never extends its lifetime
            return checked
        except Exception as e:  # noqa: BLE001 - isolate the payer; class name only, never Lago's body
            logger.warning("billing balances: Lago's answer for %s is unusable (%s)", payer, type(e).__name__)
            return "unavailable"


def _cache_key(payer, today, instant, record):
    # Never share estimates across Lago accounts, price syncs, or either day boundary.
    fields = [config.api_url(), config.api_key(), config.plan_code(payer), today, instant.date(),
              record.get("synced_at")]
    return hashlib.sha256(json.dumps(fields, default=str).encode()).hexdigest()


def _compact(got, instant):
    # Persist only the fields needed to recheck and recompute an estimate.
    usage = got["usage"]
    lines = month_so_far(usage, got["plan_cents"], instant)["lines"][1:]
    small = {k: usage[k] for k in ("from_datetime", "to_datetime", "currency", "amount_cents", "taxes_amount_cents")}
    small["charges_usage"] = [{"units": l["units"], "amount_cents": l["amount_cents"],
                               "charge": {"invoice_display_name": l["name"]}} for l in lines]
    return {"usage": small, "plan_cents": got["plan_cents"]}


async def _restore(keys, instant):
    try:
        row = await db[sync.STATE].find_one({"id": SNAPSHOT}, {"_id": 0, "entries": 1})
        entries = (row or {}).get("entries", {})
        for k in keys.values():
            if k in _cache or k in _failed or k not in entries:
                continue
            at, got = entries[k]
            age = time.time() - at
            if 0 <= age < CACHE_S:
                # Recheck the period, amounts and units. Never restart the TTL.
                _cache[k] = (time.monotonic() - age, _compact(got, instant))
    except Exception as e:
        logger.warning("Balance estimates could not be restored (%s)", type(e).__name__)


async def _save(keys):
    try:
        entries, size = {}, 0
        wall, tick = time.time(), time.monotonic()
        for k in keys.values():
            if k not in _cache:
                continue
            at, got = _cache[k]
            if not isinstance(got, dict) or tick - at >= CACHE_S:
                continue
            item = [wall - (tick - at), got]
            size += len(json.dumps(item)) + len(k) + 8
            if size > 512 * 1024:
                break
            entries[k] = item
        await db[sync.STATE].update_one({"id": SNAPSHOT}, {"$set": {"entries": entries}}, upsert=True)
    except Exception as e:
        logger.warning("Balance estimates could not be saved (%s)", type(e).__name__)


def _expire():
    now = time.monotonic()
    for cache, ttl in ((_cache, CACHE_S), (_plans, PLAN_S)):
        for k in [k for k, (at, _) in cache.items() if now - at >= ttl]:
            del cache[k]
    for k in [k for k, at in _failed.items() if now - at >= FAIL_COOLDOWN_S]:
        del _failed[k]


async def _refresh(keys, fresh, instant, *, changed=None):
    async with _lock:
        _expire()
        if changed:
            # A cold worker may have no local entries. Preserve other payers on disk,
            # and withdraw pre-sync estimates before asking for current usage.
            await _restore(keys, instant)
            for p in changed:
                if p in keys:
                    _cache.pop(keys[p], None)
            await _save(keys)
        now = time.monotonic()
        want = [p for p, k in keys.items() if k not in _failed
                and (p in changed if changed is not None else fresh or (p not in _pending and p not in _updating))
                and (k not in _cache or (fresh and now - _cache[k][0] >= FRESH_MIN_S))]
        if not want:
            return
        gate = asyncio.Semaphore(AT_ONCE)
        async with Lago(config.api_url(), config.api_key()) as lago:
            answers = await asyncio.gather(*(_read(lago, gate, p, instant, keys[p], fresh) for p in want))
        for p, got in zip(want, answers):
            k = keys[p]
            if got == "unavailable":
                _cache.pop(k, None)
                _failed[k] = time.monotonic()
            else:
                _cache[k] = (time.monotonic(), got)
        await _save(keys)


def after_sync(payers: set[str]) -> None:
    """Coalesce follow-on batches. The sync loop never waits for an estimate."""
    global _sync_task
    _pending.update(payers)
    if _sync_task is None or _sync_task.done():
        _sync_task = asyncio.create_task(_post_sync(), context=contextvars.Context())


async def _post_sync():
    while _pending:
        _updating.update(_pending)
        _pending.clear()
        try:
            if not config.enabled():
                continue
            recs = await db[clients.COLL].find({"synced.0": {"$exists": True}},
                                                {"_id": 0, "synced": 1, "synced_at": 1}).to_list(None)
            instant, today = datetime.now(timezone.utc), today_sast()
            keys = {p: _cache_key(p, today, instant, rec) for rec in recs for p in rec["synced"]}
            if _updating.intersection(keys):
                await _refresh(keys, False, instant, changed=_updating)
        except Exception as exc:
            logger.warning("Post-sync balance refresh failed (%s)", type(exc).__name__)
        finally:
            _updating.clear()


async def _background(keys, instant):
    try:
        await _refresh(keys, False, instant)
    except Exception as e:
        logger.warning("Balance refresh failed (%s)", type(e).__name__)
        for k in keys.values():
            if k not in _cache:
                _failed[k] = time.monotonic()


async def _lago_reads(keys: dict, fresh: bool, instant: datetime, defer: bool = False) -> dict:
    """One batch per server. Ordinary tab opens never queue behind provider calls."""
    global _task
    if (fresh or not defer) and _sync_task and not _sync_task.done():
        await asyncio.shield(_sync_task)
    _expire()

    def missing():
        return any(k not in _cache and k not in _failed and p not in _pending and p not in _updating
                   for p, k in keys.items())

    if missing() and not _lock.locked():
        async with _lock:
            await _restore(keys, instant)
    if not defer or fresh:
        await _refresh(keys, fresh, instant)
    elif missing() and (_task is None or _task.done()):
        # Do not inherit request-scoped database transactions or the admin actor.
        _task = asyncio.create_task(_background(keys, instant), context=contextvars.Context())
    result = {}
    for p, k in keys.items():
        if defer and not fresh and (p in _pending or p in _updating):
            result[p] = "loading"
        elif k in _cache:
            result[p] = _cache[k][1]
        else:
            result[p] = "unavailable" if k in _failed or fresh or not defer else "loading"
    return result


async def _names(payers: set[str]) -> dict:
    gids = [p[4:] for p in payers if p.startswith("grp-")]
    dids = [p[4:] for p in payers if p.startswith("dlr-")]
    out = {f"grp-{g['id']}": g.get("name") for g in await db.dealer_groups.find(
        {"id": {"$in": gids}}, {"_id": 0, "id": 1, "name": 1}).to_list(None)}
    out.update({f"dlr-{d['id']}": d.get("name") for d in await db.dealerships.find(
        {"id": {"$in": dids}}, {"_id": 0, "id": 1, "name": 1}).to_list(None)})
    for p in payers:  # a deleted group that still owes, or waits for its final invoice
        if p.startswith("grp-") and p not in out:
            out[p] = (await clients.group_of(p)).get("name")
    return out


@router.get("/admin/billing/balances")
async def balances(response: Response, fresh: bool = False, current: dict = Depends(require_admin), defer: bool = False):
    response.headers["Cache-Control"] = "no-store"
    today, now = date.fromisoformat(today_sast()), datetime.now(timezone.utc)
    recs = await db[clients.COLL].find({}, {"_id": 0, "id": 1, "active": 1, "synced": 1, "synced_at": 1, "sync_pending": 1,
                                            "stopped_at": 1, "payer_mode": 1, "overrides": 1, "ended": 1}).to_list(None)
    cat = await items.current()
    in_lago: dict = {}  # payer -> its client's record
    billed: set = set()  # payers a started client bills through now
    ended: dict = {}  # payer -> [when each of its subscription lifecycles was ended (None: not known)]
    for r in recs:
        for p in r.get("synced") or []:
            in_lago[p] = r
        if r.get("active"):
            if r.get("sync_pending") or not r.get("synced"):
                billed |= set(await clients.payers(r))
            else:
                billed |= set(r.get("synced") or [])
        for p, entries in (r.get("ended") or {}).items():  # one per lifecycle, written by the sync, kept for good
            ended.setdefault(p, []).extend(_confirmed(e) for e in entries)
    waiting: dict = {}  # charges not yet in Lago, of any age
    for ch in await db[capture.CHARGES].find({"status": {"$in": ["pending", "rejected"]}}, {"_id": 0, "payer": 1}).to_list(None):
        waiting[ch["payer"]] = waiting.get(ch["payer"], 0) + 1
    owing = await db[invoices.COLL].find({"state": "open"}, {"_id": 0, "payer": 1, "due_date": 1, "total_cents": 1,
                                                             "paid_cents": 1, "credit_request": 1}).to_list(None)
    by_payer: dict = {}
    for o in owing:
        by_payer.setdefault(o["payer"], []).append(o)

    usage = {}
    if config.enabled() and in_lago:
        keys = {p: _cache_key(p, today, now, r) for p, r in in_lago.items()}
        usage = await _lago_reads(keys, fresh, now, defer)
    # A stopped client's payer that Lago no longer runs, with no ending recorded (it ended before the sync recorded endings,
    # #1188): its stop time stands in for the ending, or nothing (then it stays unknown). Coverage of older endings, whose
    # payers have already left `synced`, starts with the recorded ones: see docs/architecture/billing.md, section 11.
    for p, u in usage.items():
        rec = in_lago[p]
        if u == "none" and not rec.get("active") and p not in ended:
            ended[p] = [_confirmed({"at": rec.get("stopped_at")})]
    # Each ending needs its own final invoice: a subscription invoice, not void, whose period runs over Lago's confirmed
    # termination time (Lago ends the period of a terminated subscription there), each invoice used once. The time of the
    # first attempt is never matched: a DELETE that failed on the 31st and worked on the 2nd would be "covered" by the
    # ordinary month's invoice while the real final one is missing. An issue date, a void invoice or another kind of
    # invoice is no evidence. This holds whether or not the payer is billed again now (a restart): an earlier
    # lifecycle's missing final invoice still counts.
    # ponytail: every ended payer's subscription invoices are read on each look; mark matches on the client if that grows.
    periods: dict = {}
    if ended:
        for inv in await db[invoices.COLL].find({"payer": {"$in": list(ended)}, "state": {"$ne": "void"}, "type": "subscription"},
                                                {"_id": 0, "payer": 1, "period_from": 1, "period_to": 1}).to_list(None):
            try:
                periods.setdefault(inv["payer"], []).append((_when(inv["period_from"]), _when(inv["period_to"])))
            except (KeyError, TypeError, ValueError):
                continue  # an invoice without its period proves nothing
    finals_due: dict = {}
    for p, times in ended.items():
        free = sorted(periods.get(p, []))
        missing = sum(t is None for t in times)  # an ending Lago hasn't confirmed can't be matched
        for t in sorted(t for t in times if t):
            match = next((iv for iv in free if iv[0] <= t <= iv[1]), None)
            if match:
                free.remove(match)
            else:
                missing += 1
        if missing:
            finals_due[p] = missing

    payers = set(in_lago) | billed | set(finals_due) | set(by_payer) | set(waiting)
    names = await _names(payers)
    rows = []
    for p in sorted(payers, key=lambda p: (names.get(p) or p).lower()):
        due = [(o, o["total_cents"] - int(o.get("paid_cents") or 0)) for o in by_payer.get(p, [])]
        unpaid = sum(c for _, c in due)
        overdue = sum(c for o, c in due if o.get("due_date") and o["due_date"] < today.isoformat()
                      and not o.get("credit_request"))  # an unpaid credit bundle is never overdue (invoices.NOT_CREDITS)
        u = usage.get(p) if p in in_lago else None
        pending_price, month = False, None
        if isinstance(u, dict):
            try:  # checked when it was read; Lago's month may have turned since (its midnight isn't SAST's)
                month = month_so_far(u["usage"], u["plan_cents"], now)
            except ValueError:
                u = "unavailable"
        if month:
            rec = in_lago[p]
            pending_price = bool(rec.get("sync_pending")) or provision.prices(rec, cat)["subscription"] != u["plan_cents"]
        elif u == "loading":
            month = {"state": "loading"}
        elif u == "unavailable" or (p in in_lago and not config.enabled()):
            month = {"state": "unavailable"}
        elif waiting.get(p) or (p in billed and p not in finals_due):
            month = {"state": "not_in_lago"}  # billed by TradeAPP, but Lago runs no subscription for it
        elif p in finals_due:
            month = {"state": "final_invoice_due"}
        else:
            month = {"state": "none"}
        known = month["state"] not in UNKNOWN
        month_cents = month.get("total_cents") or 0
        n_waiting, n_finals = waiting.get(p, 0), finals_due.get(p, 0)
        rows.append({"payer": p, "name": names.get(p) or p, "open_invoices": len(due), "unpaid_cents": unpaid,
                     "overdue_cents": overdue, "month": month, "month_known": known,
                     "complete": known and not n_waiting and not n_finals,
                     "total_cents": unpaid + month_cents if known and not n_finals else None,
                     "known_cents": unpaid + month_cents, "charges_waiting": n_waiting, "final_invoices_due": n_finals,
                     "price_change_pending": pending_price})
    return {"as_of": today.isoformat(), "currency": config.CURRENCY, "vat_percent": config.VAT_PERCENT,
            "cache_seconds": CACHE_S, "payers": rows, "refreshing": "loading" in usage.values(),
            "summary": {"unpaid_cents": sum(r["unpaid_cents"] for r in rows),
                        "overdue_cents": sum(r["overdue_cents"] for r in rows),
                        "month_known_cents": sum(r["month"].get("total_cents") or 0 for r in rows),
                        "known_cents": sum(r["known_cents"] for r in rows),
                        "complete": all(r["complete"] for r in rows),
                        "incomplete_payers": sum(not r["complete"] for r in rows),
                        "months_unknown": sum(not r["month_known"] for r in rows),
                        "charges_waiting": sum(r["charges_waiting"] for r in rows),
                        "final_invoices_due": sum(r["final_invoices_due"] for r in rows),
                        "last_sync_done_at": sync.STATUS.get("last_done_at"), "last_sync_ok": sync.STATUS.get("last_pass_ok")}}
