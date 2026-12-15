"""The one time the system, not a dealer, orders an ownership report (owner, 15 Dec 2026, #1114).

A report delivered without an ownership section (`not_included`) is held 15 minutes after ordering
(cartrust_ownership.history_arriving). Then:
  * the owners came in meanwhile: nothing to do;
  * still `not_included`: ordered again once, as the dealer who ordered it, free to the dealer, and held another
    15 minutes. The first report stays in place, now pointed at the re-order (ack.client_guid, ordered_at), so the
    re-order's callbacks take the existing "later callback for a completed report" path: owners in replace it, nothing
    is charged (routes/cartrust._apply_callback charges only a first completion);
  * no owners 15 minutes after the re-order: the report opens with what arrived and TradeAPP staff are alerted (an
    admin finding and an email to SUPPORT_EMAIL) to query the supplier.

This is the only way the system orders. It runs only from a delivery (a timer started by the callback) or the start-up
sweep of the last hour's deliveries; never from a page, a poll or a retry. Flood limits: one automatic re-order per
report for its life (claimed atomically on the record), at most KREDO_AUTO_REORDER_PER_HOUR across the platform
(default 20; 0 switches it off), and one staff alert when that limit is reached."""
from __future__ import annotations

import asyncio
import collections
import html
import os
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

from core import business_events, notify_outbox
from core.car_fields import car_fields
from core.config import SUPPORT_EMAIL, logger
from core.db import db
from core.util import SAST, now_utc, parse_iso
from core.vin import typed_vin
from routes.cartrust import ORDER_FIELDS, _kredo_order
from services.cartrust_ownership import NOT_INCLUDED_WAIT, history_arriving
from services.cartrust_store import trimmed_ack

P = "reports.kredo_cartrust."
CHECK_MARGIN_S = 5  # checked just after the hold ends
RESUME_WINDOW = timedelta(hours=1)  # the start-up sweep looks back this far, never at older reports

# ponytail: the hourly count is this server's memory (the API runs one worker); a restart resets it. Each report is
# still re-ordered at most once (the claim is on the record), so a restart can't repeat one.
_placed: collections.deque = collections.deque()
_cap_alerted_at: Optional[float] = None
_TASKS: set = set()


def _per_hour() -> int:
    try:
        return int(os.environ.get("KREDO_AUTO_REORDER_PER_HOUR", "20"))
    except ValueError:
        return 0  # an unreadable setting is off, never unlimited


def _take_slot() -> Optional[str]:
    """None when a re-order may be placed now (and counts it), else why not."""
    limit = _per_hour()
    if limit <= 0:
        return "off"
    now = time.monotonic()
    while _placed and now - _placed[0] > 3600:
        _placed.popleft()
    if len(_placed) >= limit:
        return "hourly limit"
    _placed.append(now)
    return None


def _when(value) -> str:
    at = value if isinstance(value, datetime) else parse_iso(value if isinstance(value, str) else None)
    if at is None:
        return "unknown"
    if at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    return at.astimezone(SAST).strftime("%d %b %Y %H:%M:%S SAST")


async def _read(sub_id: str) -> Optional[dict]:
    return await db.submissions.find_one({"id": sub_id}, {
        "_id": 0, "id": 1, "reference": 1, "vin": 1, "dealership_id": 1,
        **{P + k: 1 for k in ("status", "ordered_at", "completed_at", "ownership_status", "auto_reorder",
                              "ack.client_guid", "ordered_by_id")}})


def _report(row: Optional[dict]) -> dict:
    return ((row or {}).get("reports") or {}).get("kredo_cartrust") or {}


async def check(sub_id: str) -> None:
    """The 15-minute check: re-order once, or after the re-order alert staff. Safe to run any number of times."""
    row = await _read(sub_id)
    r = _report(row)
    if r.get("status") != "completed" or r.get("ownership_status") == "populated" or history_arriving(
            r.get("status"), r.get("ordered_at"), r.get("ownership_status")):  # still within its 15 minutes
        return
    auto = r.get("auto_reorder")
    if not auto:
        if r.get("ownership_status") == "not_included":
            await _reorder(row)
    elif auto.get("client_guid"):  # re-ordered, and 15 minutes on the owners are still missing
        await _alert(row, "No ownership section 15 minutes after the automatic re-order.")


async def _reorder(row: dict) -> None:
    r = _report(row)
    sub_id, guid = row["id"], (r.get("ack") or {}).get("client_guid")
    # One automatic re-order per report, ever: whoever sets auto_reorder first places it.
    claimed = await db.submissions.update_one(
        {"id": sub_id, P + "ack.client_guid": guid, P + "status": "completed", P + "ownership_status": "not_included",
         P + "auto_reorder": {"$exists": False}},
        {"$set": {P + "auto_reorder": {"at": now_utc(), "first_client_guid": guid,
                                       "first_ordered_at": r.get("ordered_at"),
                                       "first_completed_at": r.get("completed_at")}}})
    if not claimed.matched_count:
        return
    skipped = _take_slot()
    if skipped:
        await db.submissions.update_one({"id": sub_id}, {"$set": {P + "auto_reorder.skipped": skipped}})
        logger.warning("cartrust auto re-order skipped (%s) for %s", skipped, sub_id)
        if skipped == "hourly limit":
            await _alert_limit(row)
        return
    try:
        current = await db.users.find_one({"id": r.get("ordered_by_id")},
                                          {"_id": 0, "id": 1, "email": 1, "role": 1, "dealer_info": 1})
        if not current:
            raise LookupError("the ordering dealer's account is gone")
        sub = await db.submissions.find_one({"id": sub_id}, car_fields(
            *(f for f in ORDER_FIELDS if f != "reports.kredo_cartrust")))
        ack = trimmed_ack(await _kredo_order(current, sub, typed_vin(sub.get("vin"))))
        if not ack:
            raise LookupError("the supplier's acknowledgement has no client_guid")
    except Exception as e:  # noqa: BLE001  (any failure: the report opens as it is, and staff query the supplier)
        logger.warning("cartrust auto re-order failed for %s: %s", sub_id, type(e).__name__)
        await db.submissions.update_one({"id": sub_id}, {"$set": {P + "auto_reorder.skipped": "failed"}})
        await _alert(row, "The automatic re-order could not be placed.")
        return
    # The report stays; it now waits for the re-order: its callbacks match this guid, and the hold restarts.
    await db.submissions.update_one(
        {"id": sub_id, P + "ack.client_guid": guid},
        {"$set": {P + "ack": ack, P + "ordered_at": now_utc(), P + "auto_reorder.client_guid": ack["client_guid"],
                  P + "auto_reorder.ordered_at": now_utc()}})
    schedule(sub_id, datetime.now(timezone.utc))
    await business_events.emit("report.ordered", f"Ownership report re-ordered automatically on "
                               f"{row.get('reference') or sub_id}: delivered without its ownership section",
                               "submissions", sub_id, dealership_id=row.get("dealership_id"), kind="kredo_cartrust",
                               automatic=True)


async def _alert(row: dict, why: str) -> None:
    """Once per report: an admin finding and an email to support, with what the supplier needs to look it up."""
    from core import log_scans
    sub_id = row["id"]
    first = await db.submissions.update_one(
        {"id": sub_id, P + "auto_reorder": {"$exists": True}, P + "auto_reorder.alerted_at": {"$exists": False}},
        {"$set": {P + "auto_reorder.alerted_at": now_utc()}})
    if not first.matched_count:
        return
    r = _report(await _read(sub_id))
    auto = r.get("auto_reorder") or {}
    ref = row.get("reference") or sub_id
    facts = {
        "Car": ref, "VIN": row.get("vin") or r.get("vin") or "unknown",
        "First order": _when(auto.get("first_ordered_at")),
        "First order client GUID": auto.get("first_client_guid") or "unknown",
        "Re-order": _when(auto.get("ordered_at")) if auto.get("client_guid") else "not placed",
        "Re-order client GUID": auto.get("client_guid") or "not placed",
    }
    await log_scans.raise_finding(db, log_scans._finding(
        "ownership_missing", "system", "medium", sub_id, f"Ownership report without owners: {ref}",
        f"{why} Query the supplier with the details below.", submission_id=sub_id, **facts), datetime.now(timezone.utc))
    rows = "".join(f"<tr><td>{html.escape(k)}</td><td>{html.escape(str(v))}</td></tr>" for k, v in facts.items())
    await notify_outbox.enqueue(f"ownership-missing:{sub_id}", "email", SUPPORT_EMAIL, {
        "subject": f"Ownership report without owners: {ref}",
        "html": f"<p>{html.escape(why)} The report has been released without owner details. Please query the "
                f"supplier.</p><table>{rows}</table>"})
    notify_outbox.kick()


async def _alert_limit(row: dict) -> None:
    """The hourly limit was reached: one finding a clock hour (its count grows) and one email per hour."""
    global _cap_alerted_at
    from core import log_scans
    hour = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H")
    await log_scans.raise_finding(db, log_scans._finding(
        "ownership_reorder_limit", "system", "high", hour, "Automatic ownership re-orders hit the hourly limit",
        f"More than {_per_hour()} reports an hour arrived without their ownership section. Those over the limit were "
        "released without a re-order (marked auto_reorder.skipped = 'hourly limit'). Check the supplier.",
        submission_id=row["id"]), datetime.now(timezone.utc))
    if _cap_alerted_at is None or time.monotonic() - _cap_alerted_at > 3600:
        _cap_alerted_at = time.monotonic()
        await notify_outbox.enqueue(f"ownership-reorder-limit:{hour}", "email", SUPPORT_EMAIL, {
            "subject": "Automatic ownership re-orders hit the hourly limit",
            "html": f"<p>More than {_per_hour()} ownership reports arrived without their ownership section within an "
                    "hour. The rest are released without a re-order. Please check with the supplier.</p>"})
        notify_outbox.kick()


def schedule(sub_id: str, ordered_at) -> None:
    """Check the report when its 15-minute hold ends (one timer per delivery, no polling)."""
    if os.environ.get("APP_ENV") == "test":  # tests call check() themselves
        return
    at = ordered_at if isinstance(ordered_at, datetime) else parse_iso(ordered_at if isinstance(ordered_at, str) else None)
    if at is None:
        return
    if at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    delay = max(0.0, (at + NOT_INCLUDED_WAIT - datetime.now(timezone.utc)).total_seconds()) + CHECK_MARGIN_S

    async def later():
        await asyncio.sleep(delay)
        try:
            await check(sub_id)
        except Exception:  # noqa: BLE001
            logger.exception("cartrust auto re-order check failed for %s", sub_id)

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
    """At start-up: timers lost with the last server, for reports ordered within RESUME_WINDOW only (an older report
    is never re-ordered). Returns how many were scheduled."""
    if os.environ.get("APP_ENV") == "test":
        return 0
    since = (datetime.now(timezone.utc) - RESUME_WINDOW).isoformat()
    rows = await db.submissions.find(
        {P + "status": "completed", P + "ownership_status": {"$ne": "populated"}, P + "ordered_at": {"$gt": since},
         P + "auto_reorder.alerted_at": {"$exists": False}, P + "auto_reorder.skipped": {"$exists": False}},
        {"_id": 0, "id": 1, P + "ordered_at": 1}).to_list(500)
    for row in rows:
        schedule(row["id"], _report(row).get("ordered_at"))
    return len(rows)
