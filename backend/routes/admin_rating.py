"""Dealer rating, shadow trial (#584): an admin-only score per dealership, so the weights and tiers can be checked
against what the team already knows about its dealers. It changes nothing in the product, and no dealer sees it:
its one route is under /api/admin, and nothing else imports this module (tests_docstore/test_admin_rating.py).

    GET /api/admin/dealer-rating     every dealership with activity in the window: score, tier, weakest component

The score is read from the named business events already on the audit trail (#282: covers moved, cars submitted,
outcomes recorded). Owner, 8 December 2026 (#575): all data is kept, never deleted by age; scoring reads only the
last 365 days, both ends bounded on the trail's `at` index.

Computed when an admin opens the screen, not stored by a nightly job: one indexed read of the named events in the
window costs nothing while nobody looks, where a nightly job would wake the database every night (economy mode,
#314) and need a table of its own. Store it when the trial ends and dealers see a score (#195's data layer).
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends

from core.auth import require_admin
from core.db import db

router = APIRouter()

WINDOW_DAYS = 365
DUE_AFTER_DAYS = 14  # a car is in the live feed 14 days (#454): until then no outcome is expected
NEW_UNDER = 5  # fewer scored facts (cover moves + cars due an outcome) than this: tier "new"
# The trial's starting values, one table for the owner to tune (#584). component: (weight, what it measures)
COMPONENTS = {
    "covers_held": (0.5, "As the covering agent: share of cover moves that were not reductions"),
    "outcomes_recorded": (0.5, "As the car's owner: share of cars past their 14 days with an outcome recorded"),
}
TIERS = (("A", 85), ("B", 70), ("C", 55))  # the first boundary the score reaches; below all of them: under_review

COVER_MOVES = ("cover.placed", "cover.raised", "cover.reduced", "cover.renewed")
CAR_EVENTS = ("submission.created", "submission.resubmitted", "submission.deleted", "submission.deal_recorded")


def _tier(score: int | None, facts: int) -> str:
    if score is None or facts < NEW_UNDER:
        return "new"
    return next((name for name, floor in TIERS if score >= floor), "under_review")


async def shadow_scores(now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    since, until = (now - timedelta(days=WINDOW_DAYS)).isoformat(), now.isoformat()
    due_by = (now - timedelta(days=DUE_AFTER_DAYS)).isoformat()
    rows = await db.audit_events.find(
        {"event": {"$in": [*COVER_MOVES, *CAR_EVENTS]}, "at": {"$gte": since, "$lte": until}},
        {"_id": 0, "event": 1, "at": 1, "dealership_id": 1, "entity_id": 1, "details.done": 1, "details.replaces": 1},
    ).sort("at", 1).to_list(None)

    moves: dict[str, int] = {}
    reductions: dict[str, int] = {}
    car_owner: dict[str, str] = {}  # cars submitted in the window and past their 14 days -> owning dealership
    gone: set = set()  # withdrawn for a re-submit (the new car carries the outcome) or moved to the trash
    closed: dict[str, bool] = {}  # the car's latest recorded outcome (rows are in time order): set, or reopened
    for r in rows:
        ev, did, eid = r["event"], r.get("dealership_id"), r.get("entity_id")
        details = r.get("details") or {}
        if ev in COVER_MOVES:
            if did:
                moves[did] = moves.get(did, 0) + 1
                reductions[did] = reductions.get(did, 0) + (ev == "cover.reduced")
        elif ev in ("submission.created", "submission.resubmitted"):
            if did and eid and r["at"] <= due_by:
                car_owner[eid] = did
            if details.get("replaces"):
                gone.add(details["replaces"])
        elif ev == "submission.deleted":
            gone.add(eid)
        else:
            closed[eid] = details.get("done") is not None

    due: dict[str, int] = {}
    recorded: dict[str, int] = {}
    for car, did in car_owner.items():
        if car not in gone:
            due[did] = due.get(did, 0) + 1
            recorded[did] = recorded.get(did, 0) + closed.get(car, False)

    ids = sorted(set(moves) | set(due))
    names = {d["id"]: d.get("name") for d in await db.dealerships.find({"id": {"$in": ids}}, {"_id": 0, "id": 1, "name": 1})
             .to_list(None)} if ids else {}
    out = []
    for did in ids:
        rates = {"covers_held": 1 - reductions[did] / moves[did] if moves.get(did) else None,
                 "outcomes_recorded": recorded[did] / due[did] if due.get(did) else None}
        have = {k: v for k, v in rates.items() if v is not None}
        weight = sum(COMPONENTS[k][0] for k in have)
        score = round(100 * sum(COMPONENTS[k][0] * v for k, v in have.items()) / weight) if weight else None
        facts = moves.get(did, 0) + due.get(did, 0)
        out.append({
            "dealership_id": did, "name": names.get(did) or did, "shadow_score": score, "tier": _tier(score, facts),
            "weakest": min(have, key=have.get) if have else None,
            "components": {k: None if v is None else round(v, 3) for k, v in rates.items()},
            "counts": {"cover_moves": moves.get(did, 0), "reductions": reductions.get(did, 0),
                       "cars_due": due.get(did, 0), "outcomes_recorded": recorded.get(did, 0)},
        })
    return {"since": since, "until": until, "window_days": WINDOW_DAYS, "events_read": len(rows),
            "components": [{"key": k, "weight": w, "measures": m} for k, (w, m) in COMPONENTS.items()],
            "tiers": [{"tier": t, "from": f} for t, f in TIERS], "new_under": NEW_UNDER, "dealerships": out}


@router.get("/admin/dealer-rating")
async def admin_dealer_rating(current: dict = Depends(require_admin)):
    """The shadow trial's scores (#584). Admins only; nothing here reaches a dealer."""
    return await shadow_scores()
