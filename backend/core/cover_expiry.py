"""Covers stay open 14 days from when their dealer last placed them (dealer portal redesign #211, README §5).

A cover past that closes as `expired`, and both sides get a push (owner's decision, 3 December 2026): the dealer
who submitted the car, and the dealer whose cover it was. A cover on a car whose outcome is already recorded closes
quietly. The status change is conditional, so each cover is announced once even with several servers running.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

import docstore
from core.db import db

COVER_OPEN_DAYS = 14
SWEEP_EVERY_SECONDS = 600
logger = logging.getLogger(__name__)


def _placed(cover: dict) -> Optional[datetime]:
    try:
        at = datetime.fromisoformat(cover.get("updated_at") or cover.get("created_at"))
    except (TypeError, ValueError):
        return None
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def cover_expires_at(cover: dict) -> Optional[str]:
    placed = _placed(cover)
    return (placed + timedelta(days=COVER_OPEN_DAYS)).isoformat() if placed else None


def _title(sub: dict) -> str:
    return " ".join(str(sub[k]) for k in ("year", "make_name", "model_name") if sub.get(k)) or sub.get("reference") or "a vehicle"


def is_expired(cover: dict, now: datetime) -> bool:
    placed = _placed(cover)
    return bool(placed and placed + timedelta(days=COVER_OPEN_DAYS) <= now)


async def _expire_one(cover_id: str, sub_id: str, now: datetime) -> bool:
    """One cover, under its car's lock (the lock outcomes and cover placement take), in one transaction with its
    notices: it closes only if it is still active and still the version that is past its 14 days, so a renewal made
    meanwhile wins (#232). Each recipient's notice is its own outbox row, sent and retried on its own."""
    from core import notify_outbox
    from routes.submission_edits import cover_state_lock
    async with docstore.transaction(db):
        await docstore.lock(cover_state_lock(sub_id))
        c = await db.cover_offers.find_one({"id": cover_id, "status": "active"}, {"_id": 0})
        if not c or not is_expired(c, now):
            return False
        res = await db.cover_offers.update_one(
            {"id": cover_id, "status": "active", "updated_at": c.get("updated_at")},
            {"$set": {"status": "expired", "expired_at": now.isoformat()}})
        if not res.modified_count:
            return False
        sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0}) or {}
        if (sub.get("deal") or {}).get("done") is not None or sub.get("retracted"):
            return True  # the car's outcome is recorded: it closes quietly
        price = f"R{int(c.get('price_zar') or 0):,}"
        agent = await db.users.find_one({"id": c.get("agent_user_id")}, {"_id": 0, "dealer_info": 1}) or {}
        name = ((agent.get("dealer_info") or {}).get("first_name") or "A dealer").strip()
        version = f"{cover_id}:{c.get('updated_at') or c.get('created_at')}"
        if sub.get("dealer_id"):
            await notify_outbox.enqueue(f"cover-expired:{version}:owner", "push", [sub["dealer_id"]], {
                "title": "A cover expired", "message": f"{name}'s cover of {price} on {_title(sub)} closed after 14 days.",
                "action_url": f"/covers/{sub_id}"})
        if c.get("agent_user_id"):
            await notify_outbox.enqueue(f"cover-expired:{version}:agent", "push", [c["agent_user_id"]], {
                "title": "Your cover expired",
                "message": f"Your cover of {price} on {_title(sub)} closed after 14 days. Give cover again to reopen it.",
                "action_url": "/cover"})
        return True


async def expire_covers(now: Optional[datetime] = None) -> int:
    """Close every active cover past its 14 days and announce each once. Returns how many closed."""
    from core import notify_outbox
    now = now or datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=COVER_OPEN_DAYS)).isoformat()
    due = await db.cover_offers.find(
        # Inclusive, as is_expired is: a sweep woken at the deadline itself (next_wait) finds the cover.
        {"status": "active", "$or": [{"updated_at": {"$lte": cutoff}}, {"updated_at": None, "created_at": {"$lte": cutoff}}]},
        {"_id": 0, "id": 1, "submission_id": 1, "updated_at": 1, "created_at": 1},
    ).to_list(1000)
    await docstore.prepare(db, ["cover_offers", "submissions", "users", notify_outbox.COLL])
    closed = 0
    for c in due:
        if is_expired(c, now) and await _expire_one(c["id"], c["submission_id"], now):
            closed += 1
    if closed:
        logger.info("Covers expired: %d", closed)
        notify_outbox.kick()
    return closed


async def next_wait(now: Optional[datetime] = None) -> float:
    """Seconds to the next sweep: SWEEP_EVERY_SECONDS, or in economy mode until the next active cover falls due (a
    second past its deadline; else the shared wake-up), so the database can suspend in between. One already overdue
    (its close failed) is retried every SWEEP_EVERY_SECONDS, never in a busy loop.

    Placing or re-placing a cover sets its time to now, so its deadline is 14 days out and never earlier than the one
    slept towards. A write that makes an older cover active again (reopening a deal outcome, routes/submission_edits)
    can, so it calls wake() after its commit."""
    from core import economy
    if not economy.enabled():
        return SWEEP_EVERY_SECONDS
    now = now or datetime.now(timezone.utc)
    wait = economy.until_shared_wake(now.timestamp())
    for c in await db.cover_offers.find({"status": "active"}, {"_id": 0, "updated_at": 1, "created_at": 1}).to_list(None):
        placed = _placed(c)
        if placed:
            due = (placed + timedelta(days=COVER_OPEN_DAYS) - now).total_seconds()
            wait = min(wait, due + 1 if due > 0 else SWEEP_EVERY_SECONDS)
    return wait


_wake: Optional[asyncio.Event] = None


def wake() -> None:
    """An older cover is active again: work out the next deadline now (use with docstore.after_commit)."""
    if _wake is not None:
        _wake.set()


def start(background: set) -> None:
    """Sweep at start-up and then every ten minutes (in economy mode, when the next cover falls due), for as long as
    the server runs."""
    async def run():
        global _wake
        _wake = asyncio.Event()
        while True:
            _wake.clear()
            try:
                await expire_covers()
            except Exception:
                logger.exception("Cover expiry sweep failed; it runs again shortly")
            try:
                wait = await next_wait()
            except Exception:
                logger.exception("Cover expiry: the next due time could not be read; sweeping again shortly")
                wait = SWEEP_EVERY_SECONDS
            try:
                await asyncio.wait_for(_wake.wait(), wait)
            except asyncio.TimeoutError:
                pass
    task = asyncio.create_task(run(), name="cover-expiry")
    background.add(task)
    task.add_done_callback(background.discard)
