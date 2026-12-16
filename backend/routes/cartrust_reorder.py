"""The one time the system, not a dealer, orders an ownership report (owner, 15 Dec 2026, #1114).

A car's report delivered without an ownership section (`not_included`) gets a `hold` record from its delivery
(open_hold, written in the callback's own transaction): held 15 minutes from the delivery, never past 90 minutes from
the original order. The report stays held (history_arriving reads `hold.open`) until check() closes the hold, so it
never opens and then turns pending again. Then:
  * the owners came in meanwhile: the hold closes, nothing to do;
  * still `not_included`: ordered again once, as the dealer who ordered it (checked again just before the call), free
    to the dealer, and held 15 more minutes (never past the original 90). The first report stays in place, its `ack` now
    the re-order's, the first order's guid kept in auto_reorder.first_client_guid: callbacks of either order are
    matched (routes/cartrust._apply_callback) and each attempt keeps its own signing order. The re-order's parts take
    the existing "later callback for a completed report" path: owners in replace it, nothing is charged;
  * no owners when the re-order's wait ends, or the re-order can't be placed: the hold closes, the report opens with
    what arrived and TradeAPP staff are alerted (an admin finding and an email to SUPPORT_EMAIL).

Durable state, all on the report record: `hold` {open, phase, due_at, alerted_at} and `auto_reorder` {state, ...}. The
re-order's state moves one way and every step is a conditional write:
    claimed (the one claim, with the hourly quota, in one transaction) -> dispatching (written before the supplier is
    called) -> accepted (the supplier's guid and the second hold, one write)
    claimed, then skipped (off, hourly limit, no longer allowed, past the ceiling): hold closed, no call
    dispatching, then failed (the supplier refused it for good: nothing was placed) or unknown (anything else, or a
    worker lost mid-call): hold closed and staff alerted to reconcile with the supplier. An unknown order is never
    sent again: the supplier may already have accepted it, and ordering twice pays twice.
A claim that never reached the call (a crash between the two) is dispatched by the next check; a dispatch that never
recorded an outcome is unknown after DISPATCH_STALE. The alert marker, the finding and the email are one transaction.

This is the only way the system orders. It runs from a delivery (a timer started by the callback) or the start-up
sweep of every open hold (paged, nothing dropped); never from a page, a poll or a retry. Flood limits: one automatic
re-order per report for its life (the claim on the record), at most KREDO_AUTO_REORDER_PER_HOUR across the platform in
a rolling hour (default 20; 0 switches it off), counted in the database under a lock, so it holds across restarts and
replicas, and one staff alert an hour when that limit is reached."""
from __future__ import annotations

import asyncio
import html
import os
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException

import docstore
from core import business_events, notify_outbox
from core.car_fields import car_fields
from core.config import SUPPORT_EMAIL, logger
from core.db import db
from core.tenancy import owns
from core.util import SAST, now_utc, parse_iso
from core.vin import VIN_RE, typed_vin
from routes.cartrust import ORDER_FIELDS, _kredo_order
from services.cartrust_ownership import HISTORY_WAIT, NOT_INCLUDED_WAIT
from services.cartrust_store import trimmed_ack

P = "reports.kredo_cartrust."
CHECK_MARGIN_S = 5      # a check runs just after its hold is due
DISPATCH_STALE = timedelta(minutes=5)   # a dispatch with no outcome this long after it began is unknown
SWEEP_PAGE = 200        # the start-up sweep reads this many open holds a page, by id, until none are left
RETRY_S = 300           # a check that failed (the database busy) is tried again after this
RETRIES = 12            # ... at most this many times in one server's life; the start-up sweep takes it up again
QUOTA_ID = "kredo-auto-reorder-quota"   # the one operations_settings row that counts the platform's re-orders
CLAIMED, DISPATCHING, ACCEPTED, SKIPPED, FAILED, UNKNOWN = (
    "claimed", "dispatching", "accepted", "skipped", "failed", "unknown")
_TASKS: set = set()


def _per_hour() -> int:
    try:
        return int(os.environ.get("KREDO_AUTO_REORDER_PER_HOUR", "20"))
    except ValueError:
        return 0  # an unreadable setting is off, never unlimited


def _timers_on() -> bool:
    return os.environ.get("APP_ENV") != "test"  # tests call check() themselves, and one test turns this on


def _dt(value) -> Optional[datetime]:
    at = value if isinstance(value, datetime) else parse_iso(value if isinstance(value, str) else None)
    if at is not None and at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    return at


def _when(value) -> str:
    at = _dt(value)
    return "unknown" if at is None else at.astimezone(SAST).strftime("%d %b %Y %H:%M:%S SAST")


def open_hold(ordered_at, now: datetime) -> Optional[dict]:
    """A delivered report's hold: due 15 minutes from the delivery, never past 90 minutes from the original order.
    None once that ceiling has passed (the report is final, as any report ordered that long ago is, #838)."""
    ceiling = (_dt(ordered_at) or now) + HISTORY_WAIT
    if now >= ceiling:
        return None
    return {"open": True, "phase": 1, "since": now.isoformat(), "due_at": min(now + NOT_INCLUDED_WAIT, ceiling).isoformat()}


def _ceiling(r: dict) -> datetime:
    return (_dt(r.get("ordered_at")) or datetime.now(timezone.utc)) + HISTORY_WAIT


async def _read(sub_id: str) -> Optional[dict]:
    return await db.submissions.find_one({"id": sub_id}, {
        "_id": 0, "id": 1, "reference": 1, "vin": 1, "dealership_id": 1, "dealer_id": 1,
        **{P + k: 1 for k in ("status", "ordered_at", "completed_at", "ownership_status", "auto_reorder", "hold",
                              "ack.client_guid", "ordered_by_id", "vin")}})


def _report(row: Optional[dict]) -> dict:
    return ((row or {}).get("reports") or {}).get("kredo_cartrust") or {}


async def _set(sub_id: str, fence: dict, fields: dict) -> bool:
    return bool((await db.submissions.update_one({"id": sub_id, **fence}, {"$set": fields})).matched_count)


async def _close(sub_id: str) -> None:
    """The report is no longer waiting on anything: its hold closes (quietly: owners arrived, or nothing was owed)."""
    await _set(sub_id, {P + "hold.open": True}, {P + "hold.open": False})


async def check(sub_id: str) -> None:
    """The report's check, when its hold is due: re-order once, or alert staff. Safe to run any number of times, on any
    number of servers: every step is a conditional write."""
    row = await _read(sub_id)
    r = _report(row)
    hold = r.get("hold") or {}
    if not hold.get("open"):
        return
    if r.get("status") != "completed" or r.get("ownership_status") == "populated":
        await _close(sub_id)
        return
    now, due = datetime.now(timezone.utc), _dt(hold.get("due_at"))
    if due is not None and now < due:  # early (a timer for an older due time)
        schedule(sub_id, due)
        return
    auto = r.get("auto_reorder") or {}
    state = auto.get("state")
    if state is None:
        if r.get("ownership_status") != "not_included":
            # The evidence changed (the document became unreadable, or "no record"): the 90-minute rule (#838) holds
            # it, with no re-order.
            await db.submissions.update_one({"id": sub_id, P + "hold.open": True, P + "auto_reorder": {"$exists": False}},
                                            {"$unset": {P + "hold": ""}})
        elif now >= _ceiling(r):
            await _alert(sub_id, "No ownership section by the 90-minute limit; the report was not re-ordered.")
        else:
            await _reorder(row)
    elif state == CLAIMED:  # claimed, then the worker was lost before the call: nothing was sent, so it goes now
        await _dispatch(sub_id)
    elif state == DISPATCHING:
        began = _dt(auto.get("dispatch_at"))
        if began is not None and now - began < DISPATCH_STALE:  # another worker is in the call
            schedule(sub_id, began + DISPATCH_STALE)
        else:  # no outcome recorded: the supplier may have accepted it, so it is never sent again
            await _alert(sub_id, "The automatic re-order was started but its outcome was not recorded. The supplier may "
                                 "have accepted it. Check the supplier for an order on this VIN before ordering again.",
                         state=UNKNOWN)
    elif state == ACCEPTED:  # the re-order's wait is over and the owners are still missing
        await _alert(sub_id, "No ownership section 15 minutes after the automatic re-order.")
    elif state in (FAILED, UNKNOWN):  # their alert is written with the state; only an alert that did not commit gets here
        await _alert(sub_id, "The automatic re-order could not be placed.")
    else:
        await _close(sub_id)


async def _ineligible(row: dict) -> Optional[str]:
    """Why the system may not order this report now, or None. The ordering dealer is checked as a request of theirs is
    (the account, its dealership, a group's reach: routes/report_ai._actor, then the car's write scope), and the car's
    VIN is the order's own, valid and unchanged."""
    from routes import report_ai
    r = _report(row)
    if r.get("status") != "completed" or r.get("ownership_status") != "not_included":
        return "the report no longer needs it"
    try:
        me = await report_ai._actor(r.get("ordered_by_id"), row)
        if me.get("role") == "admin" or not await owns(me, row, write=True):
            return "the dealer who ordered it may no longer order for this car"
    except HTTPException:
        return "the dealer who ordered it may no longer order"
    vin = typed_vin(row.get("vin"))
    if not VIN_RE.match(vin) or vin != typed_vin(r.get("vin")):
        return "the car's VIN is not the ordered one"
    return None


async def _take_slot(sub_id: str, now: datetime) -> Optional[str]:
    """Inside the caller's transaction, holding the quota lock: None when a re-order may be placed now (and the slot
    is counted, in a rolling hour), else why not."""
    limit = _per_hour()
    if limit <= 0:
        return "off"
    since = (now - timedelta(hours=1)).isoformat()
    row = await db.operations_settings.find_one({"id": QUOTA_ID}, {"_id": 0, "slots": 1}) or {}
    slots = [s for s in row.get("slots") or [] if isinstance(s, dict) and (s.get("at") or "") > since]
    if len(slots) >= limit:
        return "hourly limit"
    await db.operations_settings.update_one(
        {"id": QUOTA_ID}, {"$set": {"id": QUOTA_ID, "slots": [*slots, {"sub": sub_id, "at": now.isoformat()}]}},
        upsert=True)
    return None


async def _reorder(row: dict) -> None:
    """Claim the one re-order, with its place in the hourly quota, in one transaction; then place it."""
    sub_id, r = row["id"], _report(row)
    guid = (r.get("ack") or {}).get("client_guid")
    why = await _ineligible(row)  # before the claim: nothing is counted for a re-order that can't be placed
    now = datetime.now(timezone.utc)
    skipped = None
    async with docstore.transaction(db):
        await docstore.lock(QUOTA_ID)  # one claim at a time across workers and replicas
        claimed = await db.submissions.update_one(
            {"id": sub_id, P + "ack.client_guid": guid, P + "status": "completed", P + "ownership_status": "not_included",
             P + "hold.open": True, P + "hold.phase": 1, P + "auto_reorder": {"$exists": False}},
            {"$set": {P + "auto_reorder": {"state": CLAIMED, "at": now.isoformat(), "first_client_guid": guid,
                                           "first_ordered_at": r.get("ordered_at"),
                                           "first_completed_at": r.get("completed_at")}}})
        if not claimed.matched_count:
            return  # another worker holds the claim
        skipped = why or await _take_slot(sub_id, now)
        if skipped:  # released in the same transaction as the claim: the report opens as it is
            await db.submissions.update_one({"id": sub_id}, {"$set": {
                P + "auto_reorder.state": SKIPPED, P + "auto_reorder.skipped": skipped, P + "hold.open": False}})
            if skipped == "hourly limit":
                await _alert_limit(sub_id, now)
    if skipped:
        logger.warning("cartrust auto re-order skipped (%s) for %s", skipped, sub_id)
        return
    await _dispatch(sub_id)


async def _dispatch(sub_id: str) -> None:
    """Call the supplier for a claimed re-order, once. The state is `dispatching` before the call, so a worker lost
    anywhere after it leaves a state that is reconciled, never resent."""
    row = await _read(sub_id)
    r = _report(row)
    auto = r.get("auto_reorder") or {}
    if auto.get("state") != CLAIMED:
        return
    guid = auto.get("first_client_guid")
    now = datetime.now(timezone.utc)
    why = None
    if (r.get("ack") or {}).get("client_guid") != guid or not (r.get("hold") or {}).get("open"):
        why = "the report changed"
    elif now >= _ceiling(r):
        why = "the 90-minute limit passed"
    else:
        why = await _ineligible(row)
    if why:  # nothing is sent; the report opens as it is (the claim stays: still once per report)
        if await _set(sub_id, {P + "auto_reorder.state": CLAIMED}, {
                P + "auto_reorder.state": SKIPPED, P + "auto_reorder.skipped": why, P + "hold.open": False}):
            logger.warning("cartrust auto re-order skipped (%s) for %s", why, sub_id)
        return
    if not await _set(sub_id, {P + "auto_reorder.state": CLAIMED}, {
            P + "auto_reorder.state": DISPATCHING, P + "auto_reorder.dispatch_at": now.isoformat()}):
        return  # another worker is dispatching it
    try:
        from routes import report_ai
        me = await report_ai._actor(r.get("ordered_by_id"), row)
        sub = await db.submissions.find_one({"id": sub_id}, car_fields(
            *(f for f in ORDER_FIELDS if f != "reports.kredo_cartrust")))
        ack = trimmed_ack(await _kredo_order(me, sub, typed_vin(sub.get("vin"))))
    except Exception as e:  # noqa: BLE001  (any failure: the report opens as it is, and staff query the supplier)
        # A refusal before anything was sent (no plate: a 4xx of ours) is a failure; anything else may have reached
        # the supplier, so its outcome is unknown and is reconciled, not retried.
        sure = isinstance(e, HTTPException) and e.status_code < 500
        logger.warning("cartrust auto re-order %s for %s: %s", "failed" if sure else "outcome unknown", sub_id,
                       type(e).__name__)
        await _alert(sub_id, "The automatic re-order could not be placed." if sure else
                     "The automatic re-order failed part-way and the supplier may have accepted it. Check the supplier "
                     "for an order on this VIN before ordering again.", state=FAILED if sure else UNKNOWN)
        return
    if not (ack or {}).get("client_guid"):  # accepted, but nothing to match its callbacks by
        await _alert(sub_id, "The supplier accepted the automatic re-order without a reference to match it by. Check "
                             "the supplier for an order on this VIN before ordering again.", state=UNKNOWN)
        return
    # The report stays; it now waits for the re-order: its callbacks match this guid, and the hold restarts.
    later = datetime.now(timezone.utc)
    due = min(later + NOT_INCLUDED_WAIT, _ceiling(r))
    kept = await _set(sub_id, {P + "ack.client_guid": guid, P + "auto_reorder.state": DISPATCHING}, {
        P + "ack": ack, P + "auto_reorder.state": ACCEPTED, P + "auto_reorder.client_guid": ack["client_guid"],
        P + "auto_reorder.ordered_at": later.isoformat(),
        P + "hold": {"open": True, "phase": 2, "since": later.isoformat(), "due_at": due.isoformat()}})
    if not kept:  # the record moved under the call: left as it is, to be reconciled by staff
        logger.error("cartrust auto re-order for %s was accepted but its record changed; left for reconciliation", sub_id)
        return
    schedule(sub_id, due)
    await business_events.emit("report.ordered", f"Ownership report re-ordered automatically on "
                               f"{row.get('reference') or sub_id}: delivered without its ownership section",
                               "submissions", sub_id, dealership_id=row.get("dealership_id"), kind="kredo_cartrust",
                               automatic=True)


async def _alert(sub_id: str, why: str, state: Optional[str] = None) -> None:
    """Once per report: the alert marker (which closes the hold), an admin finding and the email to support with what
    the supplier needs to look it up, in ONE transaction, so a failure anywhere leaves no marker and the next check
    alerts again. Only while the owners are still missing."""
    from core import log_scans
    async with docstore.transaction(db):
        marked = await db.submissions.update_one(
            {"id": sub_id, P + "hold": {"$exists": True}, P + "hold.alerted_at": {"$exists": False},
             P + "ownership_status": {"$ne": "populated"}},
            {"$set": {P + "hold.alerted_at": now_utc(), P + "hold.open": False,
                      **({P + "auto_reorder.state": state} if state else {})}})
        if not marked.matched_count:
            return
        row = await _read(sub_id)
        r = _report(row)
        auto = r.get("auto_reorder") or {}
        ref = row.get("reference") or sub_id
        facts = {
            "Car": ref, "VIN": row.get("vin") or r.get("vin") or "unknown",
            "First order": _when(auto.get("first_ordered_at") or r.get("ordered_at")),
            "First order client GUID": auto.get("first_client_guid") or (r.get("ack") or {}).get("client_guid") or "unknown",
            "Re-order": _when(auto.get("ordered_at")) if auto.get("client_guid") else "not placed",
            "Re-order client GUID": auto.get("client_guid") or "not placed",
        }
        await log_scans.raise_finding(db, log_scans._finding(
            "ownership_missing", "system", "medium", sub_id, f"Ownership report without owners: {ref}",
            f"{why} Query the supplier with the details below.", submission_id=sub_id, **facts),
            datetime.now(timezone.utc))
        rows = "".join(f"<tr><td>{html.escape(k)}</td><td>{html.escape(str(v))}</td></tr>" for k, v in facts.items())
        await notify_outbox.enqueue(f"ownership-missing:{sub_id}", "email", SUPPORT_EMAIL, {
            "subject": f"Ownership report without owners: {ref}",
            "html": f"<p>{html.escape(why)} The report has been released without owner details. Please query the "
                    f"supplier.</p><table>{rows}</table>"})  # the sender wakes once this commits


async def _alert_limit(sub_id: str, now: datetime) -> None:
    """Inside the claim's transaction: the hourly limit was reached. One finding a clock hour (its count grows) and one
    email a clock hour (its key), both durable with the claim."""
    from core import log_scans
    hour = now.strftime("%Y-%m-%dT%H")
    await log_scans.raise_finding(db, log_scans._finding(
        "ownership_reorder_limit", "system", "high", hour, "Automatic ownership re-orders hit the hourly limit",
        f"More than {_per_hour()} reports an hour arrived without their ownership section. Those over the limit were "
        "released without a re-order (marked auto_reorder.skipped = 'hourly limit'). Check the supplier.",
        submission_id=sub_id), now)
    await notify_outbox.enqueue(f"ownership-reorder-limit:{hour}", "email", SUPPORT_EMAIL, {
        "subject": "Automatic ownership re-orders hit the hourly limit",
        "html": f"<p>More than {_per_hour()} ownership reports arrived without their ownership section within an "
                "hour. The rest are released without a re-order. Please check with the supplier.</p>"})


def schedule(sub_id: str, due, tries: int = 0) -> None:
    """Check the report when its hold is due (one timer per due time, no polling, no database read until it fires)."""
    if not _timers_on():
        return
    at = _dt(due)
    if at is None:
        return
    delay = max(0.0, (at - datetime.now(timezone.utc)).total_seconds()) + CHECK_MARGIN_S

    async def later():
        await asyncio.sleep(delay)
        try:
            await check(sub_id)
        except Exception:  # noqa: BLE001
            logger.exception("cartrust auto re-order check failed for %s", sub_id)
            if tries < RETRIES:  # not lost: the hold is still open, so it is looked at again
                schedule(sub_id, datetime.now(timezone.utc) + timedelta(seconds=RETRY_S - CHECK_MARGIN_S), tries + 1)

    task = asyncio.get_running_loop().create_task(later(), name=f"ownership-check:{sub_id}")
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)


_resumed = False


def start_resume(background: set) -> None:
    """Once per server, from the ownership start-up worker (cartrust_reports.start_ownership_rederive): resume()."""
    global _resumed
    if _resumed:
        return
    _resumed = True

    async def run():
        try:
            await resume()
        except Exception:  # noqa: BLE001
            logger.exception("cartrust auto re-order: the start-up sweep failed")
    task = asyncio.get_running_loop().create_task(run(), name="ownership-check-resume")
    background.add(task)
    task.add_done_callback(background.discard)


async def resume() -> int:
    """At start-up: a timer for every open hold (the last server's timers are gone), overdue or not, however old. Read
    in pages by id until none are left, so nothing is dropped. Returns how many were scheduled."""
    if not _timers_on():
        return 0
    n, last = 0, ""
    while True:
        rows = await db.submissions.find({P + "hold.open": True, "id": {"$gt": last}},
                                         {"_id": 0, "id": 1, P + "hold.due_at": 1}).sort("id", 1).limit(SWEEP_PAGE).to_list(None)
        for row in rows:
            schedule(row["id"], (_report(row).get("hold") or {}).get("due_at") or datetime.now(timezone.utc))
        n += len(rows)
        if len(rows) < SWEEP_PAGE:
            return n
        last = rows[-1]["id"]
