"""The weekly trading summary (dealer portal redesign #211, Profile → Notifications).

Every Monday from 07:00 South African time, each dealer who switched "Weekly trading summary" on gets last week
(Monday to Sunday) for their dealership, by email and push: cars submitted, covers received on them, deals done and
covers the dealership gave. Off unless switched on (owner's decision, 3 December 2026). Each person's week is claimed
with a conditional write before anything is sent, so a restart or a second server never sends it twice.
"""
from __future__ import annotations

import asyncio
import html
import logging
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Optional

from core.db import db
from core.util import SAST

PREF_KEY = "weekly_summary"
SEND_FROM_HOUR = 7  # Monday, SAST
CHECK_EVERY_SECONDS = 600
logger = logging.getLogger(__name__)


def last_week(now: datetime) -> Optional[tuple[datetime, datetime]]:
    """The week to summarise (Monday 00:00 to the next Monday 00:00, SAST), or None outside Monday's sending hours."""
    local = now.astimezone(SAST)
    if local.weekday() != 0 or local.hour < SEND_FROM_HOUR:
        return None
    end = local.replace(hour=0, minute=0, second=0, microsecond=0)
    return end - timedelta(days=7), end


async def week_counts(start: datetime, end: datetime) -> dict[str, Counter]:
    """Per dealership: submitted, covers_received, deals_done, covers_given in [start, end)."""
    rng = {"$gte": start.astimezone(timezone.utc).isoformat(), "$lt": end.astimezone(timezone.utc).isoformat()}
    counts: dict[str, Counter] = {}

    def add(dealership_id, key):
        if dealership_id:
            counts.setdefault(dealership_id, Counter())[key] += 1

    async for s in db.submissions.find({"created_at": rng, "retracted": {"$ne": True}}, {"_id": 0, "dealership_id": 1}):
        add(s.get("dealership_id"), "submitted")
    async for s in db.submissions.find({"deal.done": True, "deal.purchased_at": rng}, {"_id": 0, "dealership_id": 1}):
        add(s.get("dealership_id"), "deals_done")
    covers = await db.cover_offers.find({"created_at": rng}, {"_id": 0, "submission_id": 1, "agent_dealership_id": 1}).to_list(None)
    owner = {s["id"]: s.get("dealership_id") for s in await db.submissions.find(
        {"id": {"$in": list({c["submission_id"] for c in covers})}}, {"_id": 0, "id": 1, "dealership_id": 1}).to_list(None)}
    for c in covers:
        add(c.get("agent_dealership_id"), "covers_given")
        add(owner.get(c["submission_id"]), "covers_received")
    return counts


def _plural(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def lines(c: Counter) -> list[str]:
    return [_plural(c["submitted"], "car submitted", "cars submitted"),
            _plural(c["covers_received"], "cover received", "covers received"),
            _plural(c["deals_done"], "deal done", "deals done"),
            _plural(c["covers_given"], "cover given", "covers given")]


async def send_weekly(now: Optional[datetime] = None) -> int:
    """Send last week's summary to everyone who asked for it and hasn't had this week's. Returns how many were sent."""
    from core.notifications import send_push
    from core.util import send_email
    week = last_week(now or datetime.now(timezone.utc))
    if not week:
        return 0
    start, end = week
    key = start.date().isoformat()
    users = await db.users.find(
        {f"notification_preferences.{PREF_KEY}": True, "role": "dealer", "active": {"$ne": False},
         "deleted_at": None, "archived_at": None, "weekly_summary_week": {"$ne": key}},
        {"_id": 0, "id": 1, "email": 1, "dealership_id": 1, "dealer_info": 1}).to_list(None)
    if not users:
        return 0
    counts = await week_counts(start, end)
    names = {d["id"]: d.get("name") for d in await db.dealerships.find(
        {"id": {"$in": list({u.get("dealership_id") for u in users})}}, {"_id": 0, "id": 1, "name": 1}).to_list(None)}
    sun = end - timedelta(days=1)
    span = f"{start.day} {start:%b} – {sun.day} {sun:%b %Y}"
    sent = 0
    for u in users:
        claimed = await db.users.update_one({"id": u["id"], "weekly_summary_week": {"$ne": key}},
                                            {"$set": {"weekly_summary_week": key}})
        if not getattr(claimed, "modified_count", 0):
            continue  # another server has this one
        c = counts.get(u.get("dealership_id") or "", Counter())
        items = lines(c)
        dealership = names.get(u.get("dealership_id")) or "your dealership"
        first = ((u.get("dealer_info") or {}).get("first_name") or "").strip()
        try:
            if u.get("email"):
                await send_email(
                    to=u["email"], subject=f"Your week on TradeAPP · {span}",
                    html=(f"<p>Hi {html.escape(first) or 'there'},</p>"
                          f"<p>Here is last week ({span}) for <b>{html.escape(dealership)}</b>:</p>"
                          "<ul>" + "".join(f"<li>{i}</li>" for i in items) + "</ul>"
                          "<p>You get this every Monday. Switch it off in TradeAPP under Profile → Notifications.</p>"))
            await send_push([u["id"]], {"title": "Your week on TradeAPP", "message": " · ".join(items), "action_url": "/history"})
            sent += 1
        except Exception:
            logger.warning("Weekly summary send failed (non-blocking)", exc_info=True)
    if sent:
        logger.info("Weekly summaries sent: %d", sent)
    return sent


def start(background: set) -> None:
    """Check every ten minutes; it only sends on Monday from 07:00 SAST, once per person per week."""
    async def run():
        while True:
            try:
                await send_weekly()
            except Exception:
                logger.exception("Weekly summary run failed; it runs again shortly")
            await asyncio.sleep(CHECK_EVERY_SECONDS)
    task = asyncio.create_task(run(), name="weekly-summary")
    background.add(task)
    task.add_done_callback(background.discard)
