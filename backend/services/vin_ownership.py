"""Standalone orders have a single 30-minute wait and never place a paid follow-up."""
from datetime import datetime, timezone

from core.util import SAST, parse_iso
from services.cartrust_ownership import HISTORY_WAIT, history_arriving
from services.ownership_calendar import Calendar


def start_of_wait(calendar: Calendar, ordered: datetime) -> datetime:
    """Reserve a full wait within service hours. A populated callback always releases early."""
    window = calendar.window(ordered.astimezone(SAST).date())
    if window and window[0] <= ordered and ordered + HISTORY_WAIT <= window[1]:
        return ordered
    return calendar.next_open(ordered)


def active_order_start(row: dict, now: datetime | None = None) -> datetime | None:
    """Keep the original duplicate-purchase guard even for a delivered no-record answer."""
    start = parse_iso(row.get("ownership_starts_at")) or parse_iso(row.get("ordered_at"))
    owners = (row.get("result_data") or {}).get("ownership_status")
    if start and history_arriving(row.get("status"), start, owners, now or datetime.now(timezone.utc)):
        return start
    return None


def progress(row: dict, now: datetime | None = None) -> dict:
    """Time the ownership update independently of the delivered document."""
    if row.get("report_type") != "kredo_cartrust":
        return {}
    owners = (row.get("result_data") or {}).get("ownership_status")
    if owners == "no_record":
        return {}
    if row.get("status") == "pending" and row.get("reconcile"):  # sent, never answered: staff are checking (#1499)
        return {"ownership_unconfirmed": True}
    now = now or datetime.now(timezone.utc)
    start = active_order_start(row, now)
    if start:
        scheduled = start > now
        return {"ownership_stage": "scheduled" if scheduled else "processing",
                "ownership_resumes_at": start.isoformat() if scheduled else None,
                "ownership_next_check_at": (start + HISTORY_WAIT).isoformat()}
    if row.get("status") == "completed" and owners == "populated":
        return {"ownership_stage": "received"}
    return {}


async def refresh_vin_calendar(db, calendar: Calendar, revision: int) -> None:
    """On an hours change only, move outstanding waits without reopening a released report."""
    now = datetime.now(timezone.utc)
    active = {"report_type": "kredo_cartrust", "status": {"$in": ["completed", "pending"]},
              "result_data.ownership_status": {"$nin": ["populated", "no_record"]},
              "ownership_starts_at": {"$gt": (now - HISTORY_WAIT).isoformat()},
              "ownership_calendar_revision": {"$lt": revision}}
    last = ""
    while True:
        rows = await db.vin_report_orders.find({**active, "id": {"$gt": last}}, {
            "_id": 0, "id": 1, "ordered_at": 1}).sort("id", 1).limit(100).to_list(None)
        for row in rows:
            start = start_of_wait(calendar, parse_iso(row.get("ordered_at")) or now)
            if start + HISTORY_WAIT <= now:
                start = start_of_wait(calendar, now)
            await db.vin_report_orders.update_one({**active, "id": row["id"]}, {"$set": {
                "ownership_starts_at": start.isoformat(), "ownership_calendar_revision": revision}})
        if len(rows) < 100:
            return
        last = rows[-1]["id"]
