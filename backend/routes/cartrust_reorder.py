"""The one time the system, not a dealer, orders an ownership report (owner, 15 Dec 2026, #1114).

A delivered report with a missing ownership section gets a durable service-hours check.
The original stays visible. After 15 minutes in an open window, verify the latest evidence
before a single automatic order, free to the dealer. Check again after 15 minutes.
A wait that crosses closing restarts at the next opening, spread over five minutes.
A callback for either order can complete ownership at any time.

Durable state, all on the report record: `hold` {open, phase, due_at, alerted_at} and `auto_reorder` {state, ...}. The
re-order's state moves one way, every step a conditional write that names the attempt it belongs to:
    claimed   the one claim per report (a token, and the first guid, VIN and dealership pinned)
    dispatching   ONE fenced compare-and-set in one locked transaction (_dispatch): the claim token, the pinned guid,
              VIN and dealership, the report still completed and `not_included`, its hold open, the car not
              retracted; the dealer's authorization is read on that locked data; the hour's quota slot is reserved,
              with the off switch, in the same transaction. Written before the supplier is called, with a dispatch
              token.
    accepted  (the supplier's guid and the second hold, one write, fenced on the dispatch token)
    skipped   (off, no longer allowed, changed, past the ceiling): hold closed, nothing was sent
    failed    the supplier refused it for good before anything was sent
    unknown   anything else after the dispatching write, or a worker lost mid-call: hold closed and staff alerted to
              reconcile with the supplier. Never sent again: the supplier may already have accepted it, and ordering
              twice pays twice. An acceptance that arrives after that (its write lost to the recovery) is kept as
              auto_reorder.late_ack, with a finding and an email, for the same reconciliation.
A claim that never reached the call is dispatched by the next check; a dispatch that recorded no outcome is unknown
after DISPATCH_STALE. Recovery and every alert are conditional on the exact state, token and deadline they read, so a
stale reader can't undo a newer step. The alert marker, the finding and the email are one transaction.

This is the only way the system orders. It runs from the check job below, never from a page, a poll or a retry.
Flood limits: one automatic re-order per report for its life, at most KREDO_AUTO_REORDER_PER_HOUR PAID sends across
the platform in a rolling hour (default 20; 0 switches it off), reserved when a send is dispatched, counted in the
database under a lock, so it holds across restarts and replicas; one staff alert an hour when it is reached.

The check job (core/job_loop, in the operations console) is the one timer: each pass reads the small set of open holds
that are due (one projected query, paged by id) and checks them; between passes it sleeps until the earliest is due, so
an idle database stays asleep. It does not depend on any dispatch coroutine, so a cancelled or lost one is recovered by
the next pass, and a failed pass runs again on the job's own interval."""
from __future__ import annotations

import asyncio
import html
import os
import uuid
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
from routes.cartrust import ORDER_FIELDS, _kredo_order, never_accepted
from services.cartrust_ownership import HISTORY_WAIT, NOT_INCLUDED_WAIT, OWNERSHIP_DERIVATION_VERSION
from services.cartrust_store import trimmed_ack
from services.ownership_calendar import Calendar, WAIT, read_calendar, plan

P = "reports.kredo_cartrust."
JOB = "cartrust_reorder"
EVERY_S = 60            # the check job's interval while a hold is open
DISPATCH_STALE = timedelta(minutes=5)   # a dispatch with no outcome this long after it began is unknown
PAGE = 200              # due holds read a page at a time, by id, until none are left
QUOTA_ID = "kredo-auto-reorder-quota"   # the one operations_settings row that counts the platform's paid re-orders
CLAIMED, DISPATCHING, ACCEPTED, SKIPPED, FAILED, UNKNOWN = (
    "claimed", "dispatching", "accepted", "skipped", "failed", "unknown")
_wake: Optional[asyncio.Event] = None


def _per_hour() -> int:
    try:
        return int(os.environ.get("KREDO_AUTO_REORDER_PER_HOUR", "20"))
    except ValueError:
        return 0  # an unreadable setting is off, never unlimited


def _dt(value) -> Optional[datetime]:
    at = value if isinstance(value, datetime) else parse_iso(value if isinstance(value, str) else None)
    if at is not None and at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    return at


def _when(value) -> str:
    at = _dt(value)
    return "unknown" if at is None else at.astimezone(SAST).strftime("%d %b %Y %H:%M:%S SAST")


def open_hold(ordered_at, now: datetime) -> Optional[dict]:
    """A delivered report's hold: due 15 minutes from the delivery, never past 30 minutes from the original order.
    None once that ceiling has passed (the report is final, as any report ordered that long ago is, #838)."""
    ceiling = (_dt(ordered_at) or now) + HISTORY_WAIT
    if now >= ceiling:
        return None
    return {"open": True, "phase": 1, "since": now.isoformat(), "due_at": min(now + NOT_INCLUDED_WAIT, ceiling).isoformat()}


def _ceiling(r: dict) -> datetime:
    return _dt((r.get("hold") or {}).get("deadline_at")) or (
        (_dt(r.get("ordered_at")) or datetime.now(timezone.utc)) + HISTORY_WAIT)


async def _read(sub_id: str) -> Optional[dict]:
    return await db.submissions.find_one({"id": sub_id}, {
        "_id": 0, "id": 1, "reference": 1, "vin": 1, "dealership_id": 1, "dealer_id": 1, "retracted": 1, "deleted_at": 1,
        "status": 1,
        **{P + k: 1 for k in ("status", "ordered_at", "completed_at", "ownership_status", "auto_reorder", "hold",
                              "ack.client_guid", "ordered_by_id", "vin", "last_callback_at", "callback_signed_at",
                              "ownership_derivation.v", "ownership_derivation.source", "pdf_key")}})


def _report(row: Optional[dict]) -> dict:
    return ((row or {}).get("reports") or {}).get("kredo_cartrust") or {}


async def _set(sub_id: str, fence: dict, fields: dict) -> bool:
    return bool((await db.submissions.update_one({"id": sub_id, **fence}, {"$set": fields})).matched_count)


def _reference(token) -> str:
    """The order reference sent with the re-order this token dispatched."""
    try:
        return str(uuid.UUID(token))
    except (AttributeError, TypeError, ValueError):  # silent-ok: no dispatch yet, or one from before #1499
        return "not placed"


def _exact(r: dict) -> dict:
    """The fence of a write that decides from what it read (`r`, the report as read): the hold open, in this phase and
    due at this time, the order this GUID, the re-order in this state and attempt, the status and owners as read. A
    reader that went stale (a dispatch, a re-order or a new hold since) matches nothing and changes nothing."""
    hold, auto = r.get("hold") or {}, r.get("auto_reorder") or {}
    fence = {P + "hold.open": True, P + "hold.phase": hold.get("phase"), P + "hold.due_at": hold.get("due_at"),
             P + "ack.client_guid": (r.get("ack") or {}).get("client_guid"), P + "status": r.get("status"),
             P + "ownership_status": r.get("ownership_status"), **_evidence_stamp(r)}
    if not auto.get("state"):
        return {**fence, P + "auto_reorder": {"$exists": False}}
    return {**fence, P + "auto_reorder.state": auto["state"], P + "auto_reorder.token": auto.get("token"),
            P + "auto_reorder.dispatch_token": auto.get("dispatch_token")}


def _evidence_stamp(r: dict) -> dict:
    stamp = r.get("ownership_derivation") or {}
    return {P + "last_callback_at": r.get("last_callback_at"),
            P + "callback_signed_at": r.get("callback_signed_at"),
            P + "pdf_key": r.get("pdf_key"),
            P + "ownership_derivation.v": stamp.get("v"),
            P + "ownership_derivation.source": stamp.get("source")}


async def _verify_latest(sub_id: str) -> Optional[tuple[str, dict]]:
    """Re-open the stored PDF and callback before a paid send; no supplier call.
    A fresh parse is mandatory even if the old fingerprint matches. The evidence fence
    binds dispatch to the exact document checked. Busy, changed or unavailable means no send.
    """
    from routes import cartrust_reports
    doc = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1, **{P + k: 1 for k in (
        "status", "completed_at", "last_callback_at", "callback_signed_at", "ack.client_guid",
        "ownership_status", "ownership_summary", "ownership_derivation", "hold", "pdf_b64", "pdf_key", "callback_payload")}})
    r = _report(doc)
    if r.get("status") != "completed":
        return None
    if r.get("ownership_status") == "populated":
        return "populated", _evidence_stamp(r)
    fields = await cartrust_reports.rederive_ownership(
        db.submissions, doc, P, cartrust_reports.SUB_VERSION, force=True)
    if not fields:
        return None
    stamp = fields.get("ownership_derivation") or {}
    if stamp.get("v") != OWNERSHIP_DERIVATION_VERSION or not stamp.get("source"):
        return None
    status = fields.get("ownership_status")
    if status not in ("populated", "not_included", "no_record", "unknown"):
        return None
    fence = _evidence_stamp({**r, **fields})
    fence.update({P + "completed_at": r.get("completed_at"),
                  P + "ack.client_guid": (r.get("ack") or {}).get("client_guid"),
                  P + "pdf_b64": r.get("pdf_b64")})
    cb = r.get("callback_payload")
    if isinstance(cb, dict):
        fence.update({P + "callback_payload." + k: v for k, v in cb.items()})
    else:
        fence[P + "callback_payload"] = cb
    fence.setdefault(P + "callback_payload.sealed", None)
    return status, fence


async def _defer_verification(sub_id: str, r: dict) -> None:
    """Keep the claim/hold; retry only local verification, never a supplier request."""
    now = datetime.now(timezone.utc)
    if now >= _ceiling(r):
        await _alert(sub_id, "Ownership evidence could not be verified by the verification deadline; no further order will be sent.",
                     state=SKIPPED if (r.get("auto_reorder") or {}).get("state") == CLAIMED else None,
                     expect=_exact(r))
        return
    retries = min(3, max(0, int((r.get("hold") or {}).get("verification_retries") or 0)))
    delay = timedelta(minutes=2 ** retries)
    await _set(sub_id, _exact(r), {
        P + "hold.due_at": min(now + delay, _ceiling(r)).isoformat(),
        P + "hold.verification_retries": min(3, retries + 1)})


async def _close(sub_id: str, r: dict) -> None:
    """The report is no longer waiting on anything: its hold closes (quietly: owners arrived, or nothing was owed), if
    it is still exactly as `r` read it."""
    await _set(sub_id, _exact(r), {P + "hold.open": False})


async def _skip_claim(sub_id: str, r: dict, why: str) -> None:
    """A claim that was never sent is released: nothing goes out and the report opens as it is."""
    if await _set(sub_id, _exact(r), {
            P + "auto_reorder.state": SKIPPED, P + "auto_reorder.skipped": why, P + "hold.open": False}):
        logger.warning("cartrust auto re-order skipped (%s) for %s", why, sub_id)


# --- the job -----------------------------------------------------------------------------------------------------

async def _reschedule(sub_id: str, r: dict, calendar: Calendar, revision: int, now: datetime) -> bool:
    """Fence calendar edits and missed windows on the same attempt as dispatch."""
    hold = r["hold"]
    due = _dt(hold.get("due_at"))
    since = _dt(hold.get("since")) or now
    if not calendar.is_open(now):
        since = now
    elif hold.get("deadline_at") and due and due.astimezone(SAST).date() < now.astimezone(SAST).date():
        # A worker was offline across closing. Give the operator the opening grace period.
        since = now.astimezone(SAST).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    elif hold.get("calendar_revision", 0) == revision and (not due or calendar.is_open(due)):
        return False
    updated = plan(calendar, revision, since, sub_id, hold["phase"])
    if _dt(updated["due_at"]) < now and not calendar.is_open(since):
        updated = plan(calendar, revision, now, sub_id, hold["phase"])
    fence = _exact(r)
    if hold["phase"] == 0:
        fence[P + "hold.open"] = False
    await _set(sub_id, fence, {P + "hold": {**hold, **updated}})
    return True


async def _refresh_calendar(calendar: Calendar, revision: int) -> None:
    """On a settings change, move future checks too, including earlier openings."""
    from services.vin_ownership import refresh_vin_calendar
    await refresh_vin_calendar(db, calendar, revision)
    last = ""
    while True:
        rows = await db.submissions.find(
            {"$or": [{P + "hold.open": True}, {P + "status": "pending", P + "hold.phase": 0,
                                             P + "hold.deadline_at": {"$gt": now_utc()}}],
             P + "hold.calendar_revision": {"$ne": revision}, "id": {"$gt": last}},
            {"_id": 0, "id": 1}).sort("id", 1).limit(PAGE).to_list(None)
        for row in rows:
            r = _report(await _read(row["id"]))
            hold = r.get("hold") or {}
            waiting = hold.get("open") or (hold.get("phase") == 0 and r.get("status") == "pending")
            if waiting and (r.get("auto_reorder") or {}).get("state") not in (DISPATCHING, UNKNOWN, FAILED):
                await _reschedule(row["id"], r, calendar, revision, datetime.now(timezone.utc))
        if len(rows) < PAGE:
            return
        last = rows[-1]["id"]


async def check(sub_id: str) -> None:
    """The report's check, when its hold is due: re-order once, or alert staff. Safe to run any number of times, on any
    number of servers: every step is a conditional write on the state it read."""
    row = await _read(sub_id)
    r = _report(row)
    hold = r.get("hold") or {}
    if not hold.get("open"):
        return
    auto = r.get("auto_reorder") or {}
    state = auto.get("state")
    now, due = datetime.now(timezone.utc), _dt(hold.get("due_at"))
    if r.get("status") != "completed" or r.get("ownership_status") == "populated":
        if state == DISPATCHING:
            pass  # a call may be out: its outcome is reconciled below even though the owners are in
        elif state == CLAIMED:
            await _skip_claim(sub_id, r, "the report no longer needs it")
            return
        else:
            await _close(sub_id, r)
            return
    if state in (None, CLAIMED, ACCEPTED):
        if hold.get("deadline_at") and r.get("ownership_status") == "no_record":
            await _close(sub_id, r)
            return
        calendar, revision = await read_calendar(db)
        if await _reschedule(sub_id, r, calendar, revision, now):
            return
    if due is not None and now < min(due, _ceiling(r)):  # not yet
        return
    if state is None:
        if hold.get("verification_pending") and r.get("ownership_status") != "not_included":
            verified = await _verify_latest(sub_id)
            fresh_row = await _read(sub_id)
            fresh = _report(fresh_row)
            if not (fresh.get("hold") or {}).get("open") or (fresh.get("auto_reorder") or {}).get("state"):
                return
            if verified is None:
                await _defer_verification(sub_id, fresh)
            elif verified[0] in ("populated", "no_record"):
                await _set(sub_id, {**_exact(fresh), **verified[1], P + "ownership_status": verified[0]},
                           {P + "hold.open": False})
            elif verified[0] == "not_included" and datetime.now(timezone.utc) < _ceiling(fresh):
                await _reorder(fresh_row)
            elif datetime.now(timezone.utc) >= _ceiling(fresh):
                await _alert(sub_id, "Ownership evidence was unavailable at the verification deadline.",
                             expect={**_exact(fresh), **verified[1], P + "ownership_status": verified[0]})
            else:
                # Unreadable or explicitly empty: do not buy another report. Allow late callbacks until the ceiling.
                await _set(sub_id, {**_exact(fresh), **verified[1], P + "ownership_status": verified[0]},
                           {P + "hold.due_at": _ceiling(fresh).isoformat()})
            return
        if r.get("ownership_status") != "not_included":
            # The evidence changed (the document became unreadable, or "no record"): the 30-minute rule (#838) holds
            # it, with no re-order.
            await db.submissions.update_one({"id": sub_id, **_exact(r)}, {"$unset": {P + "hold": ""}})
        elif now >= _ceiling(r):
            await _alert(sub_id, "No ownership section by the verification deadline; the report was not re-ordered.",
                         expect=_exact(r))
        else:
            await _reorder(row)
    elif state == CLAIMED:  # claimed, then the worker was lost before the call: nothing was sent, so it goes now
        await _dispatch(sub_id)
    elif state == DISPATCHING:
        began = _dt(auto.get("dispatch_at"))
        if began is None or now - began >= DISPATCH_STALE:
            # No outcome recorded: the supplier may have accepted it, so it is never sent again. Fenced on this exact
            # dispatch: an acceptance that landed meanwhile has moved the state, and this finds nothing to do.
            await _alert(sub_id, "The automatic re-order was started but its outcome was not recorded. The supplier may "
                                 "have accepted it. Check the supplier for an order on this VIN before ordering again.",
                         state=UNKNOWN, force=True,
                         expect=_exact(r))
    elif state == ACCEPTED:  # verify the final delivery before declaring ownership unavailable
        verified = await _verify_latest(sub_id)
        fresh = _report(await _read(sub_id))
        if (fresh.get("auto_reorder") or {}).get("state") != ACCEPTED:
            return
        if verified is None:
            await _defer_verification(sub_id, fresh)
        elif verified[0] in ("populated", "no_record"):
            await _set(sub_id, {**_exact(fresh), **verified[1], P + "ownership_status": verified[0]},
                       {P + "hold.open": False})
        else:
            await _alert(sub_id, "Ownership information remains unavailable after the automatic re-order.",
                         expect={**_exact(fresh), **verified[1], P + "ownership_status": verified[0]})
    elif state in (FAILED, UNKNOWN):  # their alert is written with the state; only an alert that did not commit gets here
        await _alert(sub_id, "The automatic re-order could not be placed.", force=state == UNKNOWN,
                     expect=_exact(r))
    else:
        await _close(sub_id, r)


async def _run_check(sub_id: str) -> None:
    """One check, as its own task. A child that is cancelled (a call cancelled under it) or fails ends only itself: the
    pass goes on, and the report is recovered by a later pass (a dispatch left `dispatching` becomes unknown after
    DISPATCH_STALE). Only the pass's own cancellation, the server shutting down, is passed on, and it takes the child
    with it."""
    child = asyncio.ensure_future(check(sub_id))
    try:
        await asyncio.wait({child})
    except BaseException:  # the pass itself was cancelled: stop the child and let the shutdown through
        child.cancel()
        raise
    if child.cancelled():
        logger.warning("cartrust auto re-order check for %s was cancelled; a later pass recovers it", sub_id)
    elif child.exception() is not None:
        logger.error("cartrust auto re-order check failed for %s; the next pass tries again", sub_id,
                     exc_info=child.exception())


_last_revision: int | None = None


async def drain() -> int:
    """One pass of the check job: every open hold that is due, in pages by id, each checked on its own (one failing
    never stops the rest). Returns how many were checked."""
    global _last_revision
    calendar, revision = await read_calendar(db)
    if revision != _last_revision:
        if revision:
            await _refresh_calendar(calendar, revision)
        _last_revision = revision
    if not calendar.is_open(datetime.now(timezone.utc)):
        return 0
    now, last, n = now_utc(), "", 0
    while True:
        rows = await db.submissions.find(
            {P + "hold.open": True, P + "hold.due_at": {"$lte": now}, "id": {"$gt": last}},
            {"_id": 0, "id": 1}).sort("id", 1).limit(PAGE).to_list(None)
        for row in rows:
            await _run_check(row["id"])
            n += 1
        if len(rows) < PAGE:
            return n
        last = rows[-1]["id"]


def nudge() -> None:
    """A hold was opened: the job looks again for its next due time."""
    if _wake is not None:
        _wake.set()


async def _next_wait() -> float:
    """EVERY_S, or in economy mode until the earliest open hold is due, else the shared wake-up (as report_ai)."""
    from core import economy
    calendar, _ = await read_calendar(db)
    now = datetime.now(timezone.utc)
    if not calendar.is_open(now):
        # Local calendar edits nudge the job immediately. Share the idle wake with other jobs.
        return min(economy.until_shared_wake() if economy.enabled() else 900,
                   max(1, (calendar.next_open(now) - now).total_seconds()))
    if not economy.enabled():
        return EVERY_S
    wait = economy.until_shared_wake()
    first = await db.submissions.find({P + "hold.open": True}, {"_id": 0, P + "hold.due_at": 1}) \
        .sort(P + "hold.due_at", 1).limit(1).to_list(1)
    due = _dt(_report(first[0]).get("hold", {}).get("due_at")) if first else None
    if due is not None:
        wait = min(wait, max(EVERY_S, (due - datetime.now(timezone.utc)).total_seconds()))
    return wait


def start(background: set) -> Optional[asyncio.Task]:
    """The check job, through the shared tracked job loop (recorded in the operations console, woken by nudge)."""
    global _wake
    if os.environ.get("APP_ENV") == "test":  # tests call drain themselves
        return None
    from core import job_loop
    _wake = asyncio.Event()
    return job_loop.start(JOB, EVERY_S, drain, background, logger, next_wait=_next_wait, wake=_wake)


# --- the one re-order ----------------------------------------------------------------------------------------------

async def _authorize(row: Optional[dict]) -> tuple[Optional[str], Optional[dict]]:
    """(why the system may not order this report now, or None, and the ordering dealer as a request of theirs sees
    them). Read on the row as given: the dealer (account, dealership, a group's reach: routes/report_ai._actor, then the
    car's write scope), the car not retracted, and the VIN the ordered, valid one."""
    from routes import report_ai
    if not row:
        return "the car is gone", None
    r = _report(row)
    if r.get("status") != "completed" or r.get("ownership_status") != "not_included":
        return "the report no longer needs it", None
    if row.get("retracted") is True:
        return "the car was edited and re-submitted", None
    if row.get("deleted_at") or row.get("status") == "draft":  # as the car lifecycle marks them (live_changes, condition)
        return "the car was deleted or is not submitted", None
    try:
        me = await report_ai._actor(r.get("ordered_by_id"), row)
        if me.get("role") == "admin" or not await owns(me, row, write=True):
            return "the dealer who ordered it may no longer order for this car", None
    except HTTPException:
        return "the dealer who ordered it may no longer order", None
    vin = typed_vin(row.get("vin"))
    if not VIN_RE.match(vin) or vin != typed_vin(r.get("vin")):
        return "the car's VIN is not the ordered one", None
    return None, me


async def _reorder(row: dict) -> None:
    """Claim the one re-order for the report (pinning what it was ordered for), then dispatch it."""
    sub_id, r = row["id"], _report(row)
    guid = (r.get("ack") or {}).get("client_guid")
    why, _me = await _authorize(row)  # before the claim, so an order that can't be placed is claimed as skipped
    claim = {"state": SKIPPED if why else CLAIMED, "token": uuid.uuid4().hex, "at": now_utc(),
             "first_client_guid": guid, "first_ordered_at": r.get("ordered_at"), "first_completed_at": r.get("completed_at"),
             "pinned_vin": row.get("vin"), "pinned_report_vin": r.get("vin"), "pinned_dealership_id": row.get("dealership_id")}
    if why:
        claim["skipped"] = why
    claimed = await db.submissions.update_one(
        {"id": sub_id, **_exact(r), P + "ack.client_guid": guid, P + "status": "completed",
         P + "ownership_status": "not_included", P + "hold.phase": 1},
        {"$set": {P + "auto_reorder": claim, **({P + "hold.open": False} if why else {})}})
    if not claimed.matched_count:
        return  # another worker holds the claim
    if why:
        logger.warning("cartrust auto re-order skipped (%s) for %s", why, sub_id)
        return
    await _dispatch(sub_id)


async def _take_slot(sub_id: str, token: str, now: datetime) -> Optional[str]:
    """Inside the dispatch transaction, holding the quota lock: None when a paid send may go now (the slot is
    reserved, in a rolling hour), else why not. The off switch is read here, on every dispatch."""
    limit = _per_hour()
    if limit <= 0:
        return "off"
    since = (now - timedelta(hours=1)).isoformat()
    row = await db.operations_settings.find_one({"id": QUOTA_ID}, {"_id": 0, "slots": 1}) or {}
    slots = [s for s in row.get("slots") or [] if isinstance(s, dict) and (s.get("at") or "") > since]
    if len(slots) >= limit:
        return "hourly limit"
    await db.operations_settings.update_one(
        {"id": QUOTA_ID}, {"$set": {"id": QUOTA_ID, "slots": [*slots, {"sub": sub_id, "token": token, "at": now.isoformat()}]}},
        upsert=True)
    return None


async def _dispatch(sub_id: str) -> None:
    """Send the claimed re-order, once. The fenced step is a single locked transaction: it moves the row to
    `dispatching` only if everything the claim pinned still holds on the row as it is NOW, reads the dealer's
    authorization on that locked data, and reserves the quota slot. Whatever is read before it is only a hint."""
    row = await _read(sub_id)
    auto = _report(row).get("auto_reorder") or {}
    if auto.get("state") != CLAIMED:
        return
    # Another worker may have deferred this same claim after our scan.
    due = _dt((_report(row).get("hold") or {}).get("due_at"))
    if due and due > datetime.now(timezone.utc):
        return
    calendar, revision = await read_calendar(db)
    if await _reschedule(sub_id, _report(row), calendar, revision, datetime.now(timezone.utc)):
        return
    if datetime.now(timezone.utc) >= _ceiling(_report(row)):
        await _alert(sub_id, "The verification deadline passed before a verified re-order could be sent.",
                     state=SKIPPED, expect=_exact(_report(row)))
        return
    verified = await _verify_latest(sub_id)
    if verified is None:
        fresh = _report(await _read(sub_id))
        if (fresh.get("auto_reorder") or {}).get("token") == auto.get("token"):
            await _defer_verification(sub_id, fresh)
        return
    evidence_status, evidence = verified
    if evidence_status != "not_included":
        fresh = _report(await _read(sub_id))
        if (fresh.get("auto_reorder") or {}).get("token") != auto.get("token"):
            return
        if evidence_status == "unknown":
            await _defer_verification(sub_id, fresh)
        else:
            await _set(sub_id, {**_exact(fresh), **evidence, P + "ownership_status": evidence_status}, {
                P + "auto_reorder.state": SKIPPED, P + "auto_reorder.skipped": "fresh evidence: " + evidence_status,
                P + "auto_reorder.verified_at": now_utc(),
                P + "auto_reorder.verified_source": evidence.get(P + "ownership_derivation.source"),
                P + "auto_reorder.verified_status": evidence_status,
                P + "hold.open": False})
        return
    token = uuid.uuid4().hex
    fence = {**evidence, "id": sub_id, P + "auto_reorder.state": CLAIMED, P + "auto_reorder.token": auto.get("token"),
             P + "auto_reorder.first_client_guid": auto.get("first_client_guid"),
             P + "ack.client_guid": auto.get("first_client_guid"), P + "status": "completed",
             P + "ownership_status": "not_included", P + "hold.open": True, P + "hold.phase": 1,
             P + "hold.due_at": (_report(row).get("hold") or {}).get("due_at"),
             P + "ordered_at": _report(row).get("ordered_at"),
             "vin": auto.get("pinned_vin"), P + "vin": auto.get("pinned_report_vin"),
             "dealership_id": auto.get("pinned_dealership_id"), "retracted": {"$ne": True}, "deleted_at": None,
             "status": {"$ne": "draft"}}
    if datetime.now(timezone.utc) >= _ceiling(_report(row)):  # never a paid call past the original 30 minutes
        await _alert(sub_id, "The verification deadline passed before dispatch.", state=SKIPPED,
                     expect=_exact(_report(row)))
        return
    why = me = sub = None
    moved = False
    # Every table the dispatch, the stored acceptance and its recovery or alert touch, opened before the transaction and
    # before the supplier is paid (#326 review 4): the outbox and the audit table come with prepare().
    await business_events.prepare("submissions", "operations_settings", "audit_findings")
    async with docstore.transaction(db):
        await docstore.lock(QUOTA_ID)  # one dispatch at a time across workers and replicas
        now = datetime.now(timezone.utc)  # read after the wait for the lock: the quota's hour and the dispatch time
        calendar, revision = await read_calendar(db)
        if await _reschedule(sub_id, _report(row), calendar, revision, now):
            return
        if now >= _ceiling(_report(row)):
            return  # next check closes the hold and alerts without sending
        moved = bool((await db.submissions.update_one(fence, {"$set": {
            P + "auto_reorder.state": DISPATCHING, P + "auto_reorder.dispatch_token": token,
            P + "auto_reorder.dispatch_at": now.isoformat(),
            P + "auto_reorder.verified_at": now.isoformat(),
            P + "auto_reorder.verified_source": evidence.get(P + "ownership_derivation.source"),
            P + "auto_reorder.verified_status": evidence_status}})).matched_count)
        if moved:
            fresh = await _read(sub_id)  # the row, locked by the write above: nothing changes it until this commits
            why, me = await _authorize(fresh)
            if not why and datetime.now(timezone.utc) >= _ceiling(_report(fresh)):
                why = "the verification deadline passed"
            why = why or await _take_slot(sub_id, token, now)
            if why == "hourly limit":
                # No slot was reserved and nothing went to the supplier. Restore this exact claim,
                # with a fresh verification deadline when a full rolling hour has elapsed. The
                # calendar moves a retry crossing closing to the staggered opening checks.
                retry = plan(calendar, revision, now + timedelta(hours=1) - WAIT, sub_id, 1)
                await db.submissions.update_one({"id": sub_id, P + "auto_reorder.dispatch_token": token}, {"$set": {
                    P + "auto_reorder": auto, P + "hold": {**_report(fresh)["hold"], **retry}}})
                await _alert_limit(sub_id, now)
                return
            if why:
                await db.submissions.update_one({"id": sub_id, P + "auto_reorder.dispatch_token": token}, {"$set": {
                    P + "auto_reorder.state": SKIPPED, P + "auto_reorder.skipped": why, P + "hold.open": False}})
            else:
                sub = await db.submissions.find_one({"id": sub_id}, car_fields(
                    *(f for f in ORDER_FIELDS if f != "reports.kredo_cartrust")))
    if not moved:  # the report changed since verification; never send on stale evidence
        again_row = await _read(sub_id)
        again = _report(again_row)
        claim = again.get("auto_reorder") or {}
        if claim.get("state") == CLAIMED and claim.get("token") == auto.get("token"):
            invalid = (
                (again.get("ack") or {}).get("client_guid") != auto.get("first_client_guid")
                or (again_row or {}).get("vin") != auto.get("pinned_vin")
                or again.get("vin") != auto.get("pinned_report_vin")
                or (again_row or {}).get("dealership_id") != auto.get("pinned_dealership_id")
                or (again_row or {}).get("retracted") is True
                or (again_row or {}).get("deleted_at")
                or (again_row or {}).get("status") == "draft"
                or again.get("status") != "completed"
                or again.get("ownership_status") == "populated"
            )
            if invalid:
                await _skip_claim(sub_id, again, "the report or vehicle no longer qualifies")
            else:
                await _defer_verification(sub_id, again)
        return
    if why:
        logger.warning("cartrust auto re-order skipped (%s) for %s", why, sub_id)
        return
    dispatched = {P + "auto_reorder.state": DISPATCHING, P + "auto_reorder.dispatch_token": token}
    if datetime.now(timezone.utc) >= _ceiling(_report(row)):
        await _alert(sub_id, "The verification deadline passed before the supplier call; no order was sent.",
                     state=SKIPPED, force=True, expect=dispatched)
        return

    class WindowClosed(Exception):
        pass

    async def before_send():
        # Plate recovery and quota locking can take us past closing. No network
        # request has occurred at this point, so the same claim can be deferred.
        matches = await db.submissions.find_one(
            {"id": sub_id, **dispatched, **evidence, P + "hold.open": True,
             P + "ownership_status": "not_included"}, {"_id": 0, "id": 1})
        if not matches:
            await _set(sub_id, dispatched, {P + "auto_reorder.state": CLAIMED})
            nudge()
            raise WindowClosed
        current, rev = await read_calendar(db)
        at = datetime.now(timezone.utc)
        if not current.is_open(at) or revision != rev:
            next_hold = plan(current, rev, at, sub_id, 1)
            await _set(sub_id, dispatched, {P + "auto_reorder.state": CLAIMED, P + "hold": next_hold})
            raise WindowClosed
        if at >= _ceiling(_report(row)):
            await _alert(sub_id, "The verification deadline passed before the supplier call.",
                         state=SKIPPED, expect=dispatched)
            raise WindowClosed

    # Our reference for this order is its dispatch token (stored above, before the call): known even when the answer is
    # lost, so staff can ask the supplier for it and match a report that arrives (#1499).
    reference = _reference(token)
    try:
        ack = trimmed_ack(await _kredo_order(me, sub, typed_vin(auto.get("pinned_report_vin")), before_send, reference))
    except WindowClosed:
        # This attempt stopped before the network call. Release only its own reservation.
        async with docstore.transaction(db):
            await docstore.lock(QUOTA_ID)
            quota = await db.operations_settings.find_one({"id": QUOTA_ID}, {"slots": 1}) or {}
            slots = [slot for slot in quota.get("slots", []) if slot.get("token") != token]
            await db.operations_settings.update_one({"id": QUOTA_ID}, {"$set": {"slots": slots}})
        return
    except Exception as e:  # noqa: BLE001  (any failure: the report opens as it is, and staff query the supplier)
        # A refusal before anything was sent (no plate: a 4xx of ours), or by the supplier, is a failure; anything else
        # may have reached the supplier, so its outcome is unknown and is reconciled, not retried.
        sure = never_accepted(e) or (isinstance(e, HTTPException) and e.status_code < 500)
        logger.warning("cartrust auto re-order %s for %s: %s", "failed" if sure else "outcome unknown", sub_id,
                       type(e).__name__)
        await _alert(sub_id, "The automatic re-order could not be placed." if sure else
                     "The automatic re-order failed part-way and the supplier may have accepted it. Check the supplier "
                     "for an order on this VIN before ordering again.", state=FAILED if sure else UNKNOWN,
                     force=not sure, expect=dispatched)
        return
    ack = ack or {"client_guid": reference}  # accepted without naming one: its callback carries ours
    # The report stays; it now waits for the re-order: its callbacks match this guid, and the hold restarts.
    later = datetime.now(timezone.utc)
    next_hold = plan(calendar, revision, later, sub_id, 2)
    try:
        async with business_events.change("submissions"):  # the accepted re-order and its named event commit together (#326)
            kept = await _set(sub_id, {**dispatched, P + "ack.client_guid": auto.get("first_client_guid")}, {
                P + "ack": ack, P + "auto_reorder.state": ACCEPTED, P + "auto_reorder.client_guid": ack["client_guid"],
                P + "auto_reorder.ordered_at": later.isoformat(),
                P + "hold": next_hold})
            if kept:
                await business_events.emit_paid("report.ordered", f"Ownership report re-ordered automatically on "
                                                f"{row.get('reference') or sub_id}: delivered without its ownership section",
                                                "submissions", sub_id, dealership_id=row.get("dealership_id"), kind="kredo_cartrust",
                                                automatic=True)
    except (Exception, asyncio.CancelledError) as exc:  # noqa: BLE001  the supplier accepted: never lose its guid (#326 review 3, 4)
        # Said first, before any further database step that the same outage could also fail: the guid is in the log.
        logger.error("cartrust auto re-order for %s was accepted (client GUID %s) but storing it %s (%s); recovering",
                     sub_id, ack["client_guid"], "was cancelled" if isinstance(exc, asyncio.CancelledError) else "failed",
                     type(exc).__name__)
        recovery = asyncio.ensure_future(_recover_accepted(sub_id, token, ack["client_guid"]))
        try:
            # Shielded: a second cancellation (shutdown) stops this wait, not the bounded recovery itself.
            await asyncio.shield(recovery)
        finally:
            if isinstance(exc, asyncio.CancelledError):
                raise exc  # the cancellation goes on, as the manual order's dropped request does, after the guid is kept
        return
    if not kept:  # recovery marked it unknown first, or the record moved: kept for staff to reconcile, never sent again
        await _late_ack(sub_id, token, ack["client_guid"])
        return
    nudge()


RECOVER_ATTEMPTS = 3


async def _recover_accepted(sub_id: str, token: str, guid: str) -> None:
    """After storing an accepted re-order failed (#326 review 4): on every attempt, read the row again and decide by
    this dispatch's exact token. Stored as accepted with this guid means the commit landed and only its answer was
    lost: nothing more. Otherwise the guid is kept as `late_ack` under the token, with the finding and the email.
    Bounded; each failed attempt is logged, and the last one names the guid again. Nothing is ever sent again."""
    for attempt in range(RECOVER_ATTEMPTS):
        try:
            now = (_report(await _read(sub_id)).get("auto_reorder") or {})
            if now.get("dispatch_token") == token and now.get("state") == ACCEPTED and now.get("client_guid") == guid:
                logger.warning("cartrust auto re-order for %s: the acceptance was stored; only its answer was lost",
                               sub_id)
                nudge()
                return
            await _store_late_ack(sub_id, token, guid, True)
            return
        except Exception:  # noqa: BLE001  tried again; every failure is logged
            if attempt + 1 == RECOVER_ATTEMPTS:
                logger.exception("cartrust auto re-order for %s: could not keep the accepted client GUID %s on the "
                                 "record; reconcile it with the supplier. Its dispatch state keeps it from being sent "
                                 "again", sub_id, guid)
            else:
                logger.warning("cartrust auto re-order for %s: recovering the accepted GUID failed (attempt %d); "
                               "trying again", sub_id, attempt + 1, exc_info=True)
                await asyncio.sleep(0.2 * (attempt + 1))


LATE_ACK_ATTEMPTS = 3


async def _late_ack(sub_id: str, token: str, guid: str, *, stored_failed: bool = False) -> None:
    """The supplier accepted the re-order, but the record had already moved on (recovery called it unknown), or storing
    the acceptance failed (`stored_failed`, #326 review 3). The guid is stored on the record under this dispatch's own
    token and staff are told, in one transaction, to reconcile it. Nothing is sent again. Tried a few times; if the
    database refuses every time, the error log keeps the guid, and the dispatch's state keeps it from being resent."""
    logger.error("cartrust auto re-order for %s was accepted %s (%s); kept for reconciliation", sub_id,
                 "but could not be stored" if stored_failed else "late", guid)
    for attempt in range(LATE_ACK_ATTEMPTS):
        try:
            await _store_late_ack(sub_id, token, guid, stored_failed)
            return
        except Exception:  # noqa: BLE001  tried again; the last failure is logged with the guid
            if attempt + 1 == LATE_ACK_ATTEMPTS:
                logger.exception("cartrust auto re-order for %s: could not keep the accepted client GUID %s on the "
                                 "record; reconcile it with the supplier", sub_id, guid)
            else:
                logger.warning("cartrust auto re-order for %s: keeping the accepted GUID failed (attempt %d); trying "
                               "again", sub_id, attempt + 1, exc_info=True)
                await asyncio.sleep(0.2 * (attempt + 1))


async def _store_late_ack(sub_id: str, token: str, guid: str, stored_failed: bool) -> None:
    from core import log_scans
    async with docstore.transaction(db):
        stored = await db.submissions.update_one(
            {"id": sub_id, P + "auto_reorder.dispatch_token": token},
            {"$set": {P + "auto_reorder.late_ack": {"client_guid": guid, "at": now_utc()}}})
        if not stored.matched_count:
            return
        row = await _read(sub_id)
        what = "but storing it failed" if stored_failed else "after it had been recorded as unknown"
        ref = row.get("reference") or sub_id
        facts = {"Car": ref, "VIN": row.get("vin") or "unknown", "Re-order client GUID": guid,
                 "First order client GUID": (_report(row).get("auto_reorder") or {}).get("first_client_guid") or "unknown"}
        await log_scans.raise_finding(db, log_scans._finding(
            "ownership_reorder_late_ack", "system", "medium", sub_id, f"Automatic re-order accepted late: {ref}",
            f"The supplier accepted the automatic re-order {what}. The order is paid for "
            "and its client GUID is on the record (auto_reorder.late_ack). It is not matched to callbacks yet; "
            "reconcile it with the supplier.", submission_id=sub_id, **facts), datetime.now(timezone.utc))
        rows = "".join(f"<tr><td>{html.escape(k)}</td><td>{html.escape(str(v))}</td></tr>" for k, v in facts.items())
        await notify_outbox.enqueue(f"ownership-reorder-late-ack:{sub_id}", "email", SUPPORT_EMAIL, {
            "subject": f"Automatic ownership re-order accepted late: {ref}",
            "html": f"<p>The supplier accepted an automatic re-order {what}. Please reconcile "
                    f"it.</p><table>{rows}</table>"})


async def _alert(sub_id: str, why: str, state: Optional[str] = None, *, expect: Optional[dict] = None,
                 force: bool = False) -> None:
    """Once per report: the alert marker (which closes the hold), an admin finding and the email to support with what
    the supplier needs to look it up, in ONE transaction, so a failure anywhere leaves no marker and the next check
    alerts again. Conditional on `expect` (the exact attempt, state and deadline the caller read), so a stale caller
    changes nothing, and, unless `force` (an outcome to reconcile whether or not owners came), only while the owners
    are still missing."""
    from core import log_scans
    async with docstore.transaction(db):
        marked = await db.submissions.update_one(
            {"id": sub_id, P + "hold": {"$exists": True}, P + "hold.alerted_at": {"$exists": False},
             **({} if force else {P + "ownership_status": {"$ne": "populated"}}), **(expect or {})},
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
            "Re-order client GUID": auto.get("client_guid") or _reference(auto.get("dispatch_token")),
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
    """Inside the dispatch transaction: the hourly limit was reached. One finding a clock hour (its count grows) and one
    email a clock hour (its key), both durable with the dispatch."""
    from core import log_scans
    hour = now.strftime("%Y-%m-%dT%H")
    await log_scans.raise_finding(db, log_scans._finding(
        "ownership_reorder_limit", "system", "high", hour, "Automatic ownership re-orders hit the hourly limit",
        f"More than {_per_hour()} reports an hour arrived without their ownership section. Those over the limit were "
        "queued for another check in service hours. Check the supplier.",
        submission_id=sub_id), now)
    await notify_outbox.enqueue(f"ownership-reorder-limit:{hour}", "email", SUPPORT_EMAIL, {
        "subject": "Automatic ownership re-orders hit the hourly limit",
        "html": f"<p>More than {_per_hour()} ownership reports arrived without their ownership section within an "
                "hour. The rest are queued for another check in service hours. Please check with the supplier.</p>"})
