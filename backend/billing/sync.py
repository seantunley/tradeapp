"""Sends TradeAPP's billing to Lago, off the request path. Its own state is in `billing_state` (the lease, counters and the
reconciliation mark); the charges it sends are the `billing_charges` rows capture.py wrote.

A pass, under a lease so only one server runs it at a time (renewed before every step that writes; lost, the pass stops):
1. the catalogue (tax, metrics, plan) when an admin changed a price or it was never sent;
2. customers and subscriptions of the started clients that need it (billing_clients.sync_pending), and their own prices;
3. once a day, reconciliation: refused charges go back to pending (a few times), and the last two days' sent ones are sent
   again, which Lago ignores unless it never got them;
4. the pending charges of payers Lago knows, in batches, as events whose `transaction_id` is the charge's key (a repeat is
   never counted twice). Lago's refusals are kept on the row, with its reason. A charge paid with credits (status
   "credits", #1479) is never pending, sent or reconciled: it never reaches Lago or the monthly invoice;
5. subscriptions of stopped clients, and of payers a client no longer bills through, are ended once all their usage has
   reached Lago (Lago invoices the days used); until then they stay known and their charges keep being sent. A payer that
   another started client bills through now (its dealership joined or left a group, groups.py) moves to that client:
   its subscription is never ended.
A call Lago couldn't answer ends the pass with the circuit open: nothing more is called until the next pass (later, and
later again while it keeps failing), nothing is raised into the app, and no charge is lost: it stays pending."""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from datetime import datetime, timedelta, timezone

from pymongo.errors import DuplicateKeyError

import governance
from core.db import db
from core.util import now_utc

from billing import capture, clients, config, invoices, items, provision
from billing.client import BATCH_MAX, Lago, LagoError, LagoRefused

logger = logging.getLogger(__name__)
STATE, JOB = "billing_state", "billing"
# Once a day (owner, 16 Dec 2026, #1253): the day's charges and admin changes stay pending and go to Lago in one pass at
# 15:00 SAST, or at once with the admin's Sync now. Only on the month's last day (UTC, the month Lago bills) does a charge
# or change wake the loop, so it reaches that month's invoice. In between, the server and its database are left alone.
SYNC_HOUR_UTC = 13  # 15:00 SAST
INTERVAL_S = 3600  # after a failed pass, the first wait before trying again
MAX_WAIT_S = 4 * 3600  # the longest wait after failed passes (doubling from INTERVAL_S)
GATHER_S = 5  # after a wake-up, a moment for a burst of charges to arrive
MAX_PAGES = 20  # at most 2,000 charges a pass; the rest go in another pass straight after
RECONCILE_EVERY_S = 20 * 3600  # daily: passes a day apart may start a few seconds early, which must not skip a day
RESEND_DAYS = 2
MAX_ATTEMPTS = 5  # a charge Lago refused is tried again daily this many times, then left for an admin
LEASE_S = 600
HOLDER = uuid.uuid4().hex  # this server, for the lease
LOG_EVERY_S = 3600
COUNTERS = ("sent", "duplicates", "rejected", "reconciled")
# This server's reading. last_pass_at is when the latest pass started, last_done_at when the latest one finished: a pass
# is over once last_done_at >= last_pass_at, and only then do last_pass_ok and last_error describe it.
STATUS = {"last_pass_at": None, "last_done_at": None, "last_pass_ok": None, "circuit": "closed", "last_error": None, "more": False}
_last_log = {"at": 0.0}


class LeaseLost(Exception):
    """Another server took the lease: this pass stops."""


async def _lease() -> bool:
    now = datetime.now(timezone.utc)
    try:
        await db[STATE].update_one(
            {"_id": "lease", "$or": [{"until": {"$lt": now.isoformat()}}, {"holder": HOLDER}]},
            {"$set": {"id": "lease", "holder": HOLDER, "until": (now + timedelta(seconds=LEASE_S)).isoformat()}},
            upsert=True)
    except DuplicateKeyError:  # the row exists and is someone else's, still valid
        return False
    return True


async def _hold() -> None:
    """Renew the lease before a step that writes or calls Lago, or stop the pass."""
    if not await _lease():
        raise LeaseLost()


async def _release() -> None:
    await db[STATE].update_one({"_id": "lease", "holder": HOLDER}, {"$set": {"until": ""}})


async def counters() -> dict:
    row = await db[STATE].find_one({"id": "counters"}, {"_id": 0}) or {}
    return {k: row.get(k, 0) for k in COUNTERS}


async def _count(**inc) -> None:
    inc = {k: v for k, v in inc.items() if v}
    if inc:
        await db[STATE].update_one({"id": "counters"}, {"$inc": inc}, upsert=True)


def _event(row: dict) -> dict:
    """The Lago event for a charge. To the millisecond: Lago ignores events dated before the subscription started."""
    return {"transaction_id": row["id"], "code": row["item"], "external_subscription_id": clients.sub_id(row["payer"]),
            "timestamp": round(datetime.fromisoformat(row["at"]).timestamp(), 3),
            "properties": {"dealership_id": row.get("dealership_id")}}


async def _since(payer: str) -> str:
    """When a new subscription starts: just before the payer's oldest unsent charge (else now), so Lago doesn't ignore it."""
    first = await db[capture.CHARGES].find({"payer": payer, "status": "pending"}, {"_id": 0, "at": 1}).sort("at", 1).to_list(1)
    start = datetime.fromisoformat(first[0]["at"]) if first else datetime.now(timezone.utc)
    return (min(start, datetime.now(timezone.utc)) - timedelta(seconds=1)).astimezone(timezone.utc).isoformat(
        timespec="seconds").replace("+00:00", "Z")


async def _unresolved(payer: str) -> bool:
    """Usage of this payer still to reach Lago: pending, refused with retries left (reconciliation puts it back), or
    missed by an invoice and on its way to the next (dunning.send_late)."""
    rows = await db[capture.CHARGES].find({"payer": payer, "$or": [
        {"status": "pending"}, {"status": "rejected", "attempts": {"$lt": MAX_ATTEMPTS}, "late": None},
        {"late.state": "pending"}]}, {"_id": 0, "id": 1}).to_list(1)
    return bool(rows)


async def _retire(lago: Lago, rec: dict, synced: list[str], keep: set[str]) -> list[str]:
    """End the subscriptions of payers no longer wanted (the client stopped, or who pays changed), each only once all its
    usage has reached Lago. Returns the payers still waiting for that; they stay known, so their charges keep being sent.
    A payer another started client bills through now keeps its subscription: it is left to that client, once it is set up
    there.

    Each ending is kept on the client for the Balances tab (#1188), one per subscription lifecycle, in `ended.<payer>`:
    `{"asked": when, "at": Lago's termination time}`. It is written before Lago is asked, with `at` None, so an ending
    whose DELETE fails is never lost; `at` is filled from Lago's answer once it succeeds. A lifecycle starts when the
    payer is set up again (`started.<payer>`, _provision), so a retried DELETE adds nothing and a stop after a restart
    adds a second ending. The final invoice's period ends at Lago's termination time, which can be days after the first
    attempt (a DELETE failing over a month end), so only `at` is matched; an ending Lago never confirmed (it answered
    that it had no such subscription) stays unconfirmed, and the tab keeps waiting for it."""
    waiting = []
    ended = rec.get("ended") or {}
    for pid in synced:
        if pid in keep:
            continue
        other = await clients.billed_by(pid)
        if other and other["id"] != rec["id"]:
            if pid not in (other.get("synced") or []):
                waiting.append(pid)
            continue
        if await _unresolved(pid):
            waiting.append(pid)
            continue
        await _hold()
        entries = list(ended.get(pid) or [])
        if not clients.ending(rec, pid):  # none yet for this lifecycle
            entries.append({"asked": now_utc(), "at": None})
            await db[clients.COLL].update_one({"id": rec["id"]}, {"$set": {f"ended.{pid}": entries}})
        at = await provision.end_payer(lago, pid)
        if at and not entries[-1]["at"]:
            entries[-1] = {**entries[-1], "at": at}
            await db[clients.COLL].update_one({"id": rec["id"]}, {"$set": {f"ended.{pid}": entries}})
    return waiting


async def _finished(rec: dict, waiting: list[str], **sets) -> None:
    """Record a client's sync. `sync_pending` is cleared only when nobody changed the client while Lago was being called
    (stopped, started or edited it): that change is still to be done, by the next pass."""
    await db[clients.COLL].update_one({"id": rec["id"]}, {"$set": {**sets, "lago_error": None}})
    if not waiting:
        same = {k: rec.get(k) for k in ("active", "started_at", "stopped_at", "updated_at")}
        await db[clients.COLL].update_one({"id": rec["id"], **same}, {"$set": {"sync_pending": False}})


async def _provision(lago: Lago, rec: dict, cat: dict) -> None:
    """Customers and subscriptions of a started client, and the end of any payer it no longer bills through (who pays
    changed, even within one pass's stop and start). Lago refusing this client (a bad email) is kept on the client and
    doesn't stop the others."""
    try:
        payers = await clients.describe(rec)
        synced, prices = list(rec.get("synced") or []), dict(rec.get("lago_prices") or {})
        wanted = []
        for p in payers:
            await _hold()
            if p["id"] not in synced:  # a new subscription lifecycle for this payer (#1188)
                await db[clients.COLL].update_one({"id": rec["id"]}, {"$set": {f"started.{p['id']}": now_utc()}})
            digest = await provision.provision_payer(lago, {**rec, "lago_prices": prices}, p, cat,
                                                     await _since(p["id"]) if p["id"] not in synced else "")
            wanted.append(p["id"])
            if digest:
                prices[p["id"]] = digest
        waiting = await _retire(lago, rec, synced, set(wanted))
        await _finished(rec, waiting, synced=wanted + waiting, synced_at=now_utc(),
                        lago_prices={k: v for k, v in prices.items() if k in wanted})
        if set(wanted) - set(synced):
            invoices._wake()  # what waited for this payer to be set up in Lago goes now (dunning.py)
    except LagoRefused as e:
        await db[clients.COLL].update_one({"id": rec["id"]}, {"$set": {"lago_error": f"Lago refused: {e}"}})
        logger.warning("billing: Lago refused to set up client %s (%s)", rec["id"], e)


async def _end(lago: Lago, rec: dict) -> None:
    """A stopped client's subscriptions end once all their usage has reached Lago; until then the client stays pending
    and its charges keep being sent (a pass sends at most MAX_PAGES batches)."""
    try:
        waiting = await _retire(lago, rec, list(rec.get("synced") or []), set())
        await _finished(rec, waiting, synced=waiting, lago_prices={})
    except LagoRefused as e:
        await db[clients.COLL].update_one({"id": rec["id"]}, {"$set": {"lago_error": f"Lago refused: {e}"}})
        logger.warning("billing: Lago refused to end client %s (%s)", rec["id"], e)


async def _send(lago: Lago, payers: set[str]) -> None:
    """The pending charges of payers Lago has a subscription for, oldest first, in batches. A payer without one waits.
    Stopping at MAX_PAGES full batches leaves STATUS["more"] set: the loop runs another pass straight away."""
    STATUS["more"] = True
    for _ in range(MAX_PAGES):
        rows = await db[capture.CHARGES].find({"status": "pending", "payer": {"$in": sorted(payers)}}, {"_id": 0}) \
            .sort("at", 1).to_list(BATCH_MAX)
        if not rows:
            STATUS["more"] = False
            return
        await _hold()
        new, seen, rejected = await lago.send_events([_event(r) for r in rows])
        bad = {e["transaction_id"]: reason for e, reason in rejected}
        lago.changed_payers.update(r["payer"] for r in rows if r["id"] not in bad)
        now = now_utc()
        await db[capture.CHARGES].update_many({"_id": {"$in": [r["id"] for r in rows if r["id"] not in bad]}, "status": "pending"},
                                              {"$set": {"status": "sent", "sent_at": now}})
        for tid, reason in bad.items():
            await db[capture.CHARGES].update_one({"_id": tid}, {"$set": {"status": "rejected", "reason": reason, "last_at": now},
                                                                 "$inc": {"attempts": 1}})
        await _count(sent=new, duplicates=seen, rejected=len(bad))
        if len(rows) < BATCH_MAX:
            STATUS["more"] = False
            return


async def _never_sent(payers: set[str]) -> None:
    """Charges waiting for a payer Lago doesn't know and no started client bills through: it was stopped before its first
    sync (#1499), so nothing would ever send them. They take the way of a charge whose subscription has ended
    (dunning.send_late): the owner is told to invoice them by hand, or the next invoice has them if it was started again."""
    rows = await db[capture.CHARGES].find({"status": "pending", "payer": {"$nin": sorted(payers)}},
                                          {"_id": 0, "id": 1, "payer": 1}).to_list(5000)
    left = {p for p in {r["payer"] for r in rows} if not await clients.billed_by(p)}
    if left:
        await db[capture.CHARGES].update_many({"_id": {"$in": [r["id"] for r in rows if r["payer"] in left]}, "status": "pending"},
                                              {"$set": {"status": "rejected", "late": {"state": "pending", "from_invoice": None, "at": None}}})
        invoices._wake()


async def _reconcile(lago: Lago, payers: set[str]) -> None:
    """Once a day: charges Lago refused go back to pending (a few times), and the last RESEND_DAYS' sent charges are sent
    again. Lago keeps one event per transaction_id, so only a charge it never got is new (counted as reconciled). Never
    one an invoice missed (`late`): its month is invoiced, so it goes once, under its late key (dunning.send_late)."""
    mark = await db[STATE].find_one({"id": "reconcile"}, {"_id": 0, "at": 1}) or {}
    if not mark.get("at"):  # the first pass starts the day's clock: nothing is older than that yet
        await db[STATE].update_one({"id": "reconcile"}, {"$set": {"at": now_utc()}}, upsert=True)
        return
    if datetime.now(timezone.utc) - datetime.fromisoformat(mark["at"]) < timedelta(seconds=RECONCILE_EVERY_S):
        return
    await db[capture.CHARGES].update_many({"status": "rejected", "attempts": {"$lt": MAX_ATTEMPTS}, "late": None},
                                          {"$set": {"status": "pending"}})
    since = (datetime.now(timezone.utc) - timedelta(days=RESEND_DAYS)).isoformat()
    # ponytail: one read of the last two days' charges (a few thousand at most); page it if volume ever needs it
    rows = await db[capture.CHARGES].find({"status": "sent", "at": {"$gte": since}, "payer": {"$in": sorted(payers)},
                                           "late": None}, {"_id": 0}).sort("at", 1).to_list(10_000)
    for i in range(0, len(rows), BATCH_MAX):
        await _hold()
        batch = rows[i:i + BATCH_MAX]
        new, _, rejected = await lago.send_events([_event(r) for r in batch])
        if new:  # Lago reports a count of recovered events, without their individual ids.
            bad = {e["transaction_id"] for e, _ in rejected}
            lago.changed_payers.update(r["payer"] for r in batch if r["id"] not in bad)
        await _count(reconciled=new)
    await db[STATE].update_one({"id": "reconcile"}, {"$set": {"at": now_utc()}}, upsert=True)


async def run_pass(lago: Lago) -> None:
    """One pass. Never raises: a failure is recorded in STATUS and logged at most once an hour. A pass that finishes
    records when it started (`billing_state` "schedule"), so a restart knows whether the day's 15:00 pass ran."""
    started = now_utc()
    STATUS.update(last_pass_at=governance.now_iso(), more=False)
    if not await _lease():
        STATUS.update(last_pass_ok=True, last_error=None, circuit="closed (another server ran this pass)",
                      last_done_at=governance.now_iso())
        return
    try:
        plan = await db[items.SETTINGS].find_one({"id": "plan"}, {"_id": 0, "catalogue_dirty": 1, "synced_at": 1, "metric_ids": 1}) or {}
        todo = await db[clients.COLL].find({"sync_pending": True}, {"_id": 0}).to_list(1000)
        # Metric ids are needed for every payer plan: also when an item was added after the last catalogue push (#1479).
        stale = not set(items.ITEMS) <= set(plan.get("metric_ids") or {})
        if plan.get("catalogue_dirty") or (stale and (todo or plan.get("metric_ids"))):
            cat = await items.current()
            await _hold()
            ids = await provision.ensure_catalogue(lago, cat)
            await db[items.SETTINGS].update_one({"id": "plan"}, {"$set": {"catalogue_dirty": False, "synced_at": now_utc(), "metric_ids": ids}}, upsert=True)
            plan["metric_ids"] = ids
            # Every payer's plan follows the catalogue's prices: all started clients are looked at again (idempotent).
            await db[clients.COLL].update_many({"active": True}, {"$set": {"sync_pending": True}})
            todo = await db[clients.COLL].find({"sync_pending": True}, {"_id": 0}).to_list(1000)
        if todo:
            cat = {**await items.current(), "metric_ids": plan.get("metric_ids") or {}}
            for rec in todo:
                if rec.get("active"):
                    await _provision(lago, rec, cat)
        known = await db[clients.COLL].find({"synced.0": {"$exists": True}}, {"_id": 0, "id": 1, "synced": 1}).to_list(5000)
        payers = {p for r in known for p in r["synced"]}
        if payers:
            await _reconcile(lago, payers)  # before the send, so a refused charge put back is sent in this pass
            await _send(lago, payers)
        for rec in todo:
            if not rec.get("active"):
                await _end(lago, rec)
        await _never_sent(payers)
        # One write: the finished pass and whether it stopped at its limit, so a restart before the follow-on pass
        # still sends the rest (first_wait) instead of counting the slot as done (#1254 review).
        await db[STATE].update_one({"id": "schedule"}, {"$set": {"last_ok_at": started, "more": bool(STATUS["more"])}}, upsert=True)
        STATUS.update(last_pass_ok=True, circuit="closed", last_error=None)
    except LeaseLost:
        STATUS.update(last_pass_ok=True, last_error=None, circuit="closed (another server took over this pass)")
    except Exception as e:  # noqa: BLE001 - never into the app; a LagoError opens the circuit until the next pass  # silent-ok: logged at most every LOG_EVERY_S below; the error stays in STATUS for the cockpit
        # A LagoError's message is a status or an exception class (client.py), never a body or the key.
        error, circuit = (f"LagoError: {e}", "open") if isinstance(e, LagoError) else (type(e).__name__, STATUS["circuit"])
        STATUS.update(last_pass_ok=False, last_error=error, circuit=circuit)
        if not _last_log["at"] or time.monotonic() - _last_log["at"] > LOG_EVERY_S:
            _last_log["at"] = time.monotonic()
            logger.warning("billing: pass failed (%s); tried again later", error)
    finally:
        STATUS["last_done_at"] = governance.now_iso()
        await _release()


def month_end(now: datetime) -> bool:
    """The last day of a UTC month: Lago (unlicensed, #1206) closes and bills the month at its end, so a charge or a
    change made today is sent at once to reach that invoice."""
    return (now + timedelta(days=1)).month != now.month


def until_scheduled(now: datetime) -> float:
    """Seconds until the next daily pass at SYNC_HOUR_UTC."""
    at = now.replace(hour=SYNC_HOUR_UTC, minute=0, second=0, microsecond=0)
    return ((at if at > now else at + timedelta(days=1)) - now).total_seconds()


def due_slot(now: datetime) -> datetime:
    """The latest daily pass time at or before `now`."""
    at = now.replace(hour=SYNC_HOUR_UTC, minute=0, second=0, microsecond=0)
    return at if at <= now else at - timedelta(days=1)


async def first_wait(now: datetime) -> float:
    """At start-up (a deploy or a restart): a pass at once only when the latest 15:00 slot has no finished pass since it
    (the server was down then, or Lago was failing), when the last pass stopped at its limit with charges left, or on a
    month's last day. Otherwise wait for the next slot, so a restart never sends the day's charges early."""
    row = await db[STATE].find_one({"id": "schedule"}, {"_id": 0, "last_ok_at": 1, "more": 1}) or {}
    last = row.get("last_ok_at")
    if last and not STATUS["last_pass_at"]:  # the cockpit shows that pass, not "Not run yet", until the next one
        STATUS.update(last_pass_at=last, last_done_at=last, last_pass_ok=True)
    if month_end(now) or row.get("more") or not last or datetime.fromisoformat(last) < due_slot(now):
        return 0.0
    from core import ops_jobs
    wait = until_scheduled(now)
    ops_jobs.restored(JOB, last, wait)  # the consoles show that run, not "unknown" until the next one
    return wait


def retry_wait(streak: int) -> float:
    """After `streak` failed passes: 1 hour, doubling, at most MAX_WAIT_S. Never stretched by economy mode, whose shared
    six-hour wake-ups could push a retry past the day's billing (#1254 review)."""
    return min(INTERVAL_S * 2 ** (streak - 1), MAX_WAIT_S)


NOW = {"fn": None}  # set by the loop: the admin's Sync now, a pass at once (even while Lago keeps failing)


def request_now() -> None:
    if NOW["fn"]:
        NOW["fn"]()


async def loop() -> None:
    """The one background loop: wait for the daily time or Sync now, then a pass. A charge or an admin's change wakes it
    only on the month's last day. After a failed pass it tries again after retry_wait; only Sync now cuts that short,
    so a Lago that is down is not called for every charge."""
    from core import ops_jobs
    wake, s = asyncio.Event(), {"streak": 0, "asked": False}

    def on_change() -> None:
        if not s["streak"] and month_end(datetime.now(timezone.utc)):
            wake.set()

    def asked() -> None:
        s["asked"] = True
        wake.set()

    capture.WAKE["fn"] = on_change
    NOW["fn"] = asked
    try:
        wait = await first_wait(datetime.now(timezone.utc))
    except Exception as e:  # noqa: BLE001 - the database not answering at start-up: wait for the slot, never send early
        logger.warning("billing: start-up schedule read failed (%s); waiting for the daily pass", type(e).__name__)
        wait = until_scheduled(datetime.now(timezone.utc))
    while True:
        if wait:
            try:
                await asyncio.wait_for(wake.wait(), wait)
                await asyncio.sleep(GATHER_S)
            except asyncio.TimeoutError:
                pass
        wake.clear()
        s["asked"] = False
        ops_jobs.start(JOB)
        try:
            with governance.system_actor("billing"):
                async with Lago(config.api_url(), config.api_key()) as lago:
                    await run_pass(lago)
                if STATUS["last_pass_ok"] and getattr(lago, "changed_payers", None):
                    # No lease or provider client held while estimates are refreshed.
                    from billing import balances
                    balances.after_sync(lago.changed_payers)
        except Exception as e:  # noqa: BLE001 - run_pass never raises; this keeps the loop alive whatever happens
            STATUS.update(last_pass_ok=False, last_error=type(e).__name__)
            logger.warning("billing: loop error (%s); tried again later", type(e).__name__)
        s["streak"] = 0 if STATUS["last_pass_ok"] else min(s["streak"] + 1, 6)
        if s["streak"]:
            wait = retry_wait(s["streak"])
            if not s["asked"]:
                wake.clear()  # a charge that woke the loop during the failed pass must not skip the wait; Sync now may
        elif STATUS.get("more"):
            wait = GATHER_S  # the pass stopped at its limit: send the rest now, not tomorrow
        else:
            wait = until_scheduled(datetime.now(timezone.utc))
        ops_jobs.finish(JOB, wait, error=None if STATUS["last_pass_ok"] else STATUS["last_error"])
