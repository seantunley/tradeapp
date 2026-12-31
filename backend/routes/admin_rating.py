"""Dealer rating, shadow trial (#584): an admin-only score per dealership, so the weights and tiers can be checked
against what the team already knows about its dealers. It changes nothing in the product, and no dealer sees it:
its one route is under /api/admin, and nothing else imports this module (tests_docstore/test_admin_rating.py).

    GET /api/admin/dealer-rating     every dealership with activity in the window: score, tier, weakest component

Owner, 8 December 2026 (#575): all data is kept, never deleted by age; scoring reads only the last 365 days, both
ends bounded on an indexed date. Two reads per view, each one bounded range on its own index:

- Outcomes come from the cars themselves (`submissions.created_at`), as they are now: a car in the trash isn't
  there, a restored one is back, a withdrawn one (`retracted`) is left out, and a reopened outcome is no outcome.
  The cars are the record, so this covers the whole 365 days.
- Cover moves come from the named business events on the audit trail (#282, `audit_events.at`), the only record of
  every price a cover had. One fact per cover: its final price against its first in the window, so editing a cover
  many times counts once. A proxy for "covers that held". The trail only has these events since they were
  deployed, so the answer says when the first one in the window is (`covers_observed_from`).

Computed when an admin opens the screen, not stored by a nightly job: nothing is read while nobody looks, where a
nightly job would wake the database every night (economy mode, #314) and need a table of its own. One result per
process is kept CACHE_S, so reopening or several admins at once cost one read. Store it when the trial ends and
dealers see a score (#195's data layer).
"""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends

from core.auth import require_admin
from core.db import db
from core.deals import COUNTED, feed_until

router = APIRouter()

WINDOW_DAYS = 365
NEW_UNDER = 5  # fewer scored facts (covers + cars due an outcome) than this: tier "new"
MAX_ROWS = 100_000  # per read; more than this in a year is reported as `truncated`, never read unbounded
CACHE_S = 60
# The trial's starting values, one table for the owner to tune (#584; owner, 8 Dec: fine for the trial; recency #602).
# component: (weight, what it measures)
COMPONENTS = {
    "covers_held": (0.5, "As the covering agent (proxy): share of its covers whose final price is not below the "
                         "first price recorded in the window, one per cover"),
    "outcomes_recorded": (0.5, "As the car's owner: share of its cars whose days open for covers are over (still "
                               "listed, not withdrawn) that have an outcome recorded now"),
}
TIERS = (("A", 85), ("B", 70), ("C", 55))  # the first boundary the score reaches; below all of them: under_review

COVER_MOVES = ("cover.placed", "cover.raised", "cover.reduced", "cover.renewed")

_cache: tuple | None = None  # (database, expires, result)
_lock: tuple | None = None  # (event loop, its lock), as governance._one_retry_at_a_time


def _one_read_at_a_time() -> asyncio.Lock:
    global _lock
    loop = asyncio.get_running_loop()
    if _lock is None or _lock[0] is not loop:
        _lock = (loop, asyncio.Lock())
    return _lock[1]


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _tier(score: int | None, facts: int) -> str:
    if score is None or facts < NEW_UNDER:
        return "new"
    return next((name for name, floor in TIERS if score >= floor), "under_review")


async def shadow_scores(now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    since, until = (now - timedelta(days=WINDOW_DAYS)).isoformat(), now.isoformat()

    moves = await db.audit_events.find(
        {"event": {"$in": list(COVER_MOVES)}, "at": {"$gte": since, "$lte": until}},
        {"_id": 0, "event": 1, "at": 1, "dealership_id": 1, "entity_id": 1, "details.price_was": 1,
         "details.price_now": 1},
        sort=[("at", 1), ("id", 1)], limit=MAX_ROWS + 1).to_list(None)  # same-time events in a fixed order
    cars = await db.submissions.find(
        {"created_at": {"$gte": since, "$lte": until}, **COUNTED},
        {"_id": 0, "id": 1, "dealership_id": 1, "retracted": 1, "deal.done": 1, "deal.auto_expired": 1, "created_at": 1, "cover_relisted_at": 1,
         "feed_days": 1}, limit=MAX_ROWS + 1).to_list(None)
    truncated = len(moves) > MAX_ROWS or len(cars) > MAX_ROWS
    moves, cars = moves[:MAX_ROWS], cars[:MAX_ROWS]

    covers: dict[str, dict] = {}  # cover id -> its dealership, first and final price in the window
    for r in moves:
        cid, did, d = r.get("entity_id"), r.get("dealership_id"), r.get("details") or {}
        if not cid or not did:
            continue
        c = covers.setdefault(cid, {"dealership": did, "first": None, "final": None})
        if c["first"] is None:
            first = d.get("price_now") if r["event"] == "cover.placed" else d.get("price_was")
            c["first"] = first if _num(first) else d.get("price_now") if _num(d.get("price_now")) else None
        if _num(d.get("price_now")):
            c["final"] = d["price_now"]
    given: dict[str, int] = {}
    reduced: dict[str, int] = {}
    for c in covers.values():
        did = c["dealership"]
        given[did] = given.get(did, 0) + 1
        reduced[did] = reduced.get(did, 0) + (c["first"] is not None and c["final"] is not None
                                              and c["final"] < c["first"])

    due: dict[str, int] = {}
    recorded: dict[str, int] = {}
    for car in cars:
        did = car.get("dealership_id")
        ends = feed_until(car)  # until then no outcome is expected (#454, #1063)
        if did and car.get("retracted") is not True and ends and datetime.fromisoformat(ends) <= now:
            due[did] = due.get(did, 0) + 1
            deal = car.get("deal") or {}  # a car that closed by itself has no recorded outcome (#1499)
            recorded[did] = recorded.get(did, 0) + (deal.get("done") is not None and deal.get("auto_expired") is not True)

    ids = sorted(set(given) | set(due))
    names = {d["id"]: d.get("name") for d in await db.dealerships.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "name": 1})
             .to_list(None)} if ids else {}
    out = []
    for did in ids:
        rates = {"covers_held": 1 - reduced[did] / given[did] if given.get(did) else None,
                 "outcomes_recorded": recorded[did] / due[did] if due.get(did) else None}
        have = {k: v for k, v in rates.items() if v is not None}
        weight = sum(COMPONENTS[k][0] for k in have)
        score = round(100 * sum(COMPONENTS[k][0] * v for k, v in have.items()) / weight) if weight else None
        out.append({
            "dealership_id": did, "name": names.get(did) or did, "shadow_score": score,
            "tier": _tier(score, given.get(did, 0) + due.get(did, 0)),
            "weakest": min(have, key=have.get) if have else None,
            "components": {k: None if v is None else round(v, 3) for k, v in rates.items()},
            "counts": {"covers": given.get(did, 0), "covers_reduced": reduced.get(did, 0),
                       "cars_due": due.get(did, 0), "outcomes_recorded": recorded.get(did, 0)},
        })
    return {"since": since, "until": until, "due_by": until, "window_days": WINDOW_DAYS,
            "covers_observed_from": moves[0]["at"] if moves else None, "computed_at": until,
            "rows_read": len(moves) + len(cars), "truncated": truncated,
            "components": [{"key": k, "weight": w, "measures": m} for k, (w, m) in COMPONENTS.items()],
            "tiers": [{"tier": t, "from": f} for t, f in TIERS], "new_under": NEW_UNDER, "dealerships": out}


@router.get("/admin/dealer-rating")
async def admin_dealer_rating(current: dict = Depends(require_admin)):
    """The shadow trial's scores (#584). Admins only; nothing here reaches a dealer."""
    global _cache
    async with _one_read_at_a_time():  # one read at a time; the others wait and take its result
        if _cache and _cache[0] is db and _cache[1] > time.monotonic():
            return _cache[2]
        result = await shadow_scores()
        _cache = (db, time.monotonic() + CACHE_S, result)
        return result
