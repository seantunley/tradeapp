"""The weekly trading summary (dealer portal redesign #211, Profile → Notifications; review of #228, #245).

From Monday 07:00 South African time, each dealer who switched "Weekly trading summary" on gets last week (Monday to
Sunday) by email and by push. It is off unless switched on (owner's decision, 3 December 2026).

- **Durable:** the sweep only queues. Each person's week gets one `notify_outbox` row per channel, keyed
  `weekly:<monday>:<user>:<channel>`, so queueing twice is a no-op and each channel is retried on its own by the
  outbox worker (core/notify_outbox.py) until sent, refused for good or dead. A sweep missed on Monday (an outage)
  catches up until the end of Wednesday; after that the week is skipped.
- **Checked when sent, not when queued:** just before each attempt the sender re-reads the person and sends nothing
  if they have switched it off, are no longer an active dealer, are locked or on hold, or their dealership is
  suspended, archived or deleted. The figures and the email address are read then too, so a move to another
  dealership or a new address is honoured.
- **Whose figures:** managers (and group managers) get their dealerships' totals; everyone else gets their own: cars
  they submitted, covers on those cars, deals done on them and covers they gave. Each figure is one count in the
  database over last week.
"""
from __future__ import annotations

import asyncio
import html
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from core.db import db
from core.util import SAST

PREF_KEY = "weekly_summary"
SEND_FROM_HOUR = 7    # Monday, SAST
CATCH_UP_DAYS = 3     # queued Monday, Tuesday or Wednesday; a week not queued by then is skipped
CHECK_EVERY_SECONDS = 600
CHANNELS = ("email", "push")
logger = logging.getLogger(__name__)


def last_week(now: datetime) -> Optional[tuple[datetime, datetime]]:
    """The week to summarise (Monday 00:00 to the next Monday 00:00, SAST), or None outside the queueing window."""
    local = now.astimezone(SAST)
    if local.weekday() >= CATCH_UP_DAYS or (local.weekday() == 0 and local.hour < SEND_FROM_HOUR):
        return None
    end = (local - timedelta(days=local.weekday())).replace(hour=0, minute=0, second=0, microsecond=0)
    return end - timedelta(days=7), end


def week_of(key: str) -> tuple[datetime, datetime]:
    start = datetime.fromisoformat(key).replace(tzinfo=SAST)
    return start, start + timedelta(days=7)


async def _recipient(user_id) -> Optional[dict]:
    """The person as they are now, if they should still get the summary; None otherwise."""
    from core.tenancy import attach_group, live
    user = await db.users.find_one({"id": user_id}, {"_id": 0})
    if not user or user.get("role") != "dealer" or not live(user) or user.get("security_locked_at"):
        return None
    if (user.get("security_hold_until") or "") > datetime.now(timezone.utc).isoformat():
        return None
    if (user.get("notification_preferences") or {}).get(PREF_KEY) is not True:
        return None
    if not live(await db.dealerships.find_one({"id": user.get("dealership_id")}, {"_id": 0})):
        return None
    if user.get("dealer_group_id"):
        await attach_group(user, None)  # the group's live dealerships, as for a request
    return user


async def figures(user: dict, start: datetime, end: datetime) -> dict:
    """Last week's four counts for this person: their dealerships' totals for a manager, their own otherwise."""
    from core.auth import is_manager
    from core.tenancy import dealership_scope
    rng = {"$gte": start.astimezone(timezone.utc).isoformat(), "$lt": end.astimezone(timezone.utc).isoformat()}
    if is_manager(user):
        scope = sorted(await dealership_scope(user) or [])
        mine, gave = {"dealership_id": {"$in": scope}}, {"agent_dealership_id": {"$in": scope}}
    else:
        mine, gave = {"dealer_id": user["id"]}, {"agent_user_id": user["id"]}
    # Covers received: the week's covers, narrowed to cars of theirs. Bounded by one week's covers (ids only).
    # ponytail: a week's cover ids in memory; store the car's dealership on each cover if that grows large.
    covered = {c["submission_id"] for c in await db.cover_offers.find({"created_at": rng}, {"_id": 0, "submission_id": 1}).to_list(None)}
    theirs = [s["id"] for s in await db.submissions.find({"id": {"$in": list(covered)}, **mine}, {"_id": 0, "id": 1}).to_list(None)]
    return {
        "submitted": await db.submissions.count_documents({**mine, "created_at": rng, "retracted": {"$ne": True}}),
        "covers_received": await db.cover_offers.count_documents({"created_at": rng, "submission_id": {"$in": theirs}}) if theirs else 0,
        "deals_done": await db.submissions.count_documents({**mine, "deal.done": True, "deal.purchased_at": rng}),
        "covers_given": await db.cover_offers.count_documents({**gave, "created_at": rng}),
    }


def _plural(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def lines(c: dict) -> list[str]:
    return [_plural(c["submitted"], "car submitted", "cars submitted"),
            _plural(c["covers_received"], "cover received", "covers received"),
            _plural(c["deals_done"], "deal done", "deals done"),
            _plural(c["covers_given"], "cover given", "covers given")]


async def _send(channel: str, user_id, payload: dict) -> bool:
    """The outbox sender: re-check the person, count their week as it stands, then send on this channel."""
    from core import notify_outbox
    from core.auth import is_manager
    user = await _recipient(user_id)
    if not user:
        return True  # switched off or no longer allowed: nothing to send, nothing to retry
    start, end = week_of(payload["week"])
    items = lines(await figures(user, start, end))
    if channel == "push":
        import push_direct
        result = await push_direct.send(db, [user["id"]], {"title": "Your week on TradeAPP", "message": " · ".join(items),
                                                           "action_url": "/history"}, tokens=payload.get("tokens"))
        if result and result.get("retry"):
            raise notify_outbox.Retry(f"{len(result['retry'])} device(s) to try again", {**payload, "tokens": result["retry"]})
        if result and result.get("refused") and not result.get("delivered"):
            raise notify_outbox.Failed(f"refused by the provider on {result['refused']} device(s)")
        return True
    if not user.get("email"):
        return True
    from core.util import send_email
    dship = await db.dealerships.find_one({"id": user.get("dealership_id")}, {"_id": 0, "name": 1}) or {}
    whose = (f"for <b>{html.escape(dship.get('name') or 'your dealership')}</b>" if is_manager(user)
             else f"for your own cars and covers at <b>{html.escape(dship.get('name') or 'your dealership')}</b>")
    sun = end - timedelta(days=1)
    span = f"{start.day} {start:%b} – {sun.day} {sun:%b %Y}"
    first = ((user.get("dealer_info") or {}).get("first_name") or "").strip()
    return await send_email(
        to=user["email"], subject=f"Your week on TradeAPP · {span}",
        html=(f"<p>Hi {html.escape(first) or 'there'},</p><p>Here is last week ({span}) {whose}:</p>"
              "<ul>" + "".join(f"<li>{i}</li>" for i in items) + "</ul>"
              "<p>You get this every Monday. Switch it off in TradeAPP under Profile → Notifications.</p>"))


def _register() -> None:
    from core import notify_outbox
    for ch in CHANNELS:
        notify_outbox.SENDERS[f"weekly_{ch}"] = (lambda c: lambda to, p: _send(c, to, p))(ch)


_register()


async def queue_weekly(now: Optional[datetime] = None) -> int:
    """Queue last week's summary for everyone who has it on and hasn't had it queued. Returns how many rows it queued
    (delivery, and so what was actually sent, is the outbox's)."""
    from core import notify_outbox
    week = last_week(now or datetime.now(timezone.utc))
    if not week:
        return 0
    key = week[0].date().isoformat()
    users = await db.users.find(
        {f"notification_preferences.{PREF_KEY}": True, "role": "dealer", "active": {"$ne": False},
         "deleted_at": None, "archived_at": None}, {"_id": 0, "id": 1}).to_list(None)
    rows = {f"weekly:{key}:{u['id']}:{ch}": (u["id"], ch) for u in users for ch in CHANNELS}
    if not rows:
        return 0
    done = {r["id"] for r in await db[notify_outbox.COLL].find({"id": {"$in": list(rows)}}, {"_id": 0, "id": 1}).to_list(None)}
    queued = 0
    for row_id, (user_id, ch) in rows.items():
        if row_id not in done and await notify_outbox.enqueue(row_id, f"weekly_{ch}", user_id, {"week": key}):
            queued += 1
    if queued:
        logger.info("Weekly summaries queued: %d", queued)
        notify_outbox.kick()
    return queued


def start(background: set) -> None:
    """Check every ten minutes; it queues only from Monday 07:00 to the end of Wednesday (SAST), once per person per
    week and channel."""
    async def run():
        while True:
            try:
                await queue_weekly()
            except Exception:
                logger.exception("Weekly summary run failed; it runs again shortly")
            await asyncio.sleep(CHECK_EVERY_SECONDS)
    task = asyncio.create_task(run(), name="weekly-summary")
    background.add(task)
    task.add_done_callback(background.discard)
