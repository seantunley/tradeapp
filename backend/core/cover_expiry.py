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


async def expire_covers(now: Optional[datetime] = None) -> int:
    """Close every active cover past its 14 days and announce each once. Returns how many closed."""
    from core.notifications import send_push
    now = now or datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=COVER_OPEN_DAYS)).isoformat()
    due = await db.cover_offers.find(
        {"status": "active", "$or": [{"updated_at": {"$lt": cutoff}}, {"updated_at": None, "created_at": {"$lt": cutoff}}]},
        {"_id": 0, "id": 1, "submission_id": 1, "agent_user_id": 1, "price_zar": 1, "updated_at": 1, "created_at": 1},
    ).to_list(1000)
    closed = 0
    for c in due:
        placed = _placed(c)
        if placed and placed + timedelta(days=COVER_OPEN_DAYS) > now:
            continue
        res = await db.cover_offers.update_one({"id": c["id"], "status": "active"},
                                               {"$set": {"status": "expired", "expired_at": now.isoformat()}})
        if not getattr(res, "modified_count", 0):
            continue  # another server closed it first
        closed += 1
        sub = await db.submissions.find_one({"id": c["submission_id"]}, {"_id": 0}) or {}
        if (sub.get("deal") or {}).get("done") is not None or sub.get("retracted"):
            continue  # the car's outcome is recorded: nothing to act on
        price = f"R{int(c.get('price_zar') or 0):,}"
        agent = await db.users.find_one({"id": c.get("agent_user_id")}, {"_id": 0, "dealer_info": 1}) or {}
        name = ((agent.get("dealer_info") or {}).get("first_name") or "A dealer").strip()
        try:
            if sub.get("dealer_id"):
                await send_push([sub["dealer_id"]], {"title": "A cover expired",
                    "message": f"{name}'s cover of {price} on {_title(sub)} closed after 14 days.",
                    "action_url": f"/covers/{c['submission_id']}"})
            if c.get("agent_user_id"):
                await send_push([c["agent_user_id"]], {"title": "Your cover expired",
                    "message": f"Your cover of {price} on {_title(sub)} closed after 14 days. Give cover again to reopen it.",
                    "action_url": "/cover"})
        except Exception:
            logger.warning("Cover expiry push failed (non-blocking)", exc_info=True)
    if closed:
        logger.info("Covers expired: %d", closed)
    return closed


def start(background: set) -> None:
    """Sweep at start-up and then every ten minutes, for as long as the server runs."""
    async def run():
        while True:
            try:
                await expire_covers()
            except Exception:
                logger.exception("Cover expiry sweep failed; it runs again shortly")
            await asyncio.sleep(SWEEP_EVERY_SECONDS)
    task = asyncio.create_task(run(), name="cover-expiry")
    background.add(task)
    task.add_done_callback(background.discard)
