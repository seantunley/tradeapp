"""Dealer rating: the data layer (phase 1 of docs/architecture/dealer-rating.md).

Dealerships are scored on what the platform records, not on opinions. Three collections:

  * `cover_outcomes`        one per cover the owning dealer takes: what each side says happened, the agreed
                            outcome and, where they disagree, the operations ruling.
  * `dealer_rating_events`  append-only. One row per scored fact about a dealership (a cover honoured, a
                            response time, a peer answer), each with a value between 0 (bad) and 1 (good).
  * `dealer_scores`         one per dealership: the latest snapshot, rebuilt from the events.

Scores are internal: nothing here is shown to a dealer, no route reads these collections yet and nothing
records events yet. This module is the rules (pure functions, tested on their own) and the storage.

A dealership has two scores. As a cover agent ("give"): honour rate, bid realism, ease of dealing and
responsiveness. As the owner of the car ("get"): description accuracy and follow-through. Each component
is a recency-weighted success rate, blended with the network average so that a dealership with few deals
sits near the average until it has a record of its own.

The weights, thresholds and tier boundaries are starting values, to be tuned while the scores run unseen
(shadow mode) against what the team already knows about its dealers.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Iterable, Optional

from pymongo.errors import DuplicateKeyError

from core.util import now_utc, parse_iso

logger = logging.getLogger(__name__)

GIVE, GET = "give", "get"

# Component weights per side; each side's weights sum to 1.
WEIGHTS = {
    GIVE: {"honour": 0.45, "realism": 0.25, "ease": 0.20, "responsiveness": 0.10},
    GET: {"accuracy": 0.50, "follow_through": 0.50},
}
# The component that counts completed deals on each side: a dealership is "new" until it has enough of them.
LEAD_COMPONENT = {GIVE: "honour", GET: "follow_through"}
MIN_DEALS_FOR_TIER = 5

# Recency: (age in days up to and including, weight). Older events are dropped.
RECENCY_BANDS = ((90, 1.0), (180, 0.6), (365, 0.3))
WINDOW_DAYS = RECENCY_BANDS[-1][0]

# Smoothing: the network average counts as this many deals in every dealership's record.
PRIOR_STRENGTH = 10.0
# The network average used for a component nobody has an event for yet.
DEFAULT_PRIOR = 0.85

# Tiers, best first: (name, lowest score). Below the last boundary is "under_review".
TIERS = (("A", 85.0), ("B", 70.0), ("C", 55.0))
UNDER_REVIEW, NEW = "under_review", "new"
_RANK = {"A": 3, "B": 2, "C": 1, UNDER_REVIEW: 0}
# A dealership moves down a tier only after this many consecutive runs below the boundary; up at once.
RUNS_BEFORE_DOWNGRADE = 2

# A cover is an outlier when it is further than this from the reference price.
REALISM_OUTLIER = 0.15

OUTCOMES = ("honoured", "renegotiated", "withdrawn_by_giver", "withdrawn_by_getter", "disputed")
FAULTS = ("giver", "getter", "none")


# ----------------------------------------------------------------------------- the rules (pure)

def recency_weight(at: Optional[str], now: datetime) -> float:
    """How much an event counts, by its age. 0 for events outside the window, undated or dated in the future
    by more than a day (a clock error, not a fact about the dealer)."""
    when = parse_iso(at)
    if when is None:
        return 0.0
    age_days = (now - when).total_seconds() / 86400
    if age_days < -1:
        return 0.0
    for limit, weight in RECENCY_BANDS:
        if age_days <= limit:
            return weight
    return 0.0


def smoothed_rate(successes: float, events: float, prior: float, strength: float = PRIOR_STRENGTH) -> float:
    """The dealership's weighted success rate, blended with the network average (`prior`)."""
    return (strength * prior + successes) / (strength + events)


def overall_score(rates: dict, side: str) -> float:
    """0-100 from a side's component rates. A missing component is an error: callers smooth every component,
    so each has a rate even with no events."""
    return round(100 * sum(weight * rates[name] for name, weight in WEIGHTS[side].items()), 1)


def tier_for(score: float, deals: int) -> str:
    if deals < MIN_DEALS_FOR_TIER:
        return NEW
    for name, floor in TIERS:
        if score >= floor:
            return name
    return UNDER_REVIEW


def settle_tier(previous: Optional[dict], computed: str) -> dict:
    """The tier to show, given the last snapshot's side (`tier`, `pending_tier`, `pending_runs`) and the tier
    this run computed. Upgrades and first tiers apply at once; a downgrade waits until the score has been
    below the boundary for RUNS_BEFORE_DOWNGRADE consecutive runs, so a tier doesn't flicker on one bad day."""
    shown = (previous or {}).get("tier")
    if computed == NEW or shown in (None, NEW) or _RANK[computed] >= _RANK[shown]:
        return {"tier": computed, "pending_tier": None, "pending_runs": 0}
    runs = ((previous or {}).get("pending_runs") or 0) + 1
    if runs >= RUNS_BEFORE_DOWNGRADE:
        return {"tier": computed, "pending_tier": None, "pending_runs": 0}
    return {"tier": shown, "pending_tier": computed, "pending_runs": runs}


def realism_value(price_zar: float, reference_zar: Optional[float], honoured: Optional[bool]) -> Optional[float]:
    """Bid realism for one cover: 1 for a cover near the reference price, or one far above it that was
    honoured (a high cover that is paid is a good cover); 0 for a high outlier that was not honoured;
    0.5 for a low outlier (unhelpful, not harmful). None when it can't be judged: no reference, or a high
    outlier nobody has taken yet."""
    if not reference_zar or reference_zar <= 0:
        return None
    distance = (price_zar - reference_zar) / reference_zar
    if abs(distance) <= REALISM_OUTLIER:
        return 1.0
    if distance < 0:
        return 0.5
    if honoured is None:
        return None
    return 1.0 if honoured else 0.0


def outcome_credits(outcome: str, fault: Optional[str] = None) -> dict:
    """What a closed cover outcome is worth to each side: {(side, component): value}.

    Honoured: both sides in full. Renegotiated: half for the giver, unless operations ruled that the car was
    misdescribed (then the getter carries it). Withdrawn: against whoever withdrew. Disputed: nothing until
    operations rules; then against the side at fault, or neither when no one was."""
    if outcome not in OUTCOMES:
        raise ValueError(f"unknown outcome: {outcome}")
    if fault is not None and fault not in FAULTS:
        raise ValueError(f"unknown fault: {fault}")
    give, get, acc = (GIVE, "honour"), (GET, "follow_through"), (GET, "accuracy")
    if outcome == "honoured":
        return {give: 1.0, get: 1.0, acc: 1.0}
    if outcome == "renegotiated":
        if fault == "getter":
            return {give: 1.0, get: 1.0, acc: 0.0}
        return {give: 0.5, get: 1.0, acc: 1.0}
    if outcome == "withdrawn_by_giver":
        if fault == "getter":  # the agent backed out because the car was not as described
            return {give: 1.0, acc: 0.0}
        return {give: 0.0}
    if outcome == "withdrawn_by_getter":
        return {get: 0.0}
    if fault == "giver":
        return {give: 0.0}
    if fault == "getter":
        return {acc: 0.0}
    return {}


def outcome_events(outcome_doc: dict) -> list[dict]:
    """The rating events a closed `cover_outcomes` row produces. Keys are stable per outcome and component,
    so recording them twice (a retry, a re-run) stores them once."""
    credits = outcome_credits(outcome_doc["outcome"], outcome_doc.get("fault"))
    events = []
    for (side, component), value in credits.items():
        who = "giver" if side == GIVE else "getter"
        events.append({
            "event_key": f"outcome:{outcome_doc['id']}:{side}:{component}",
            "dealership_id": outcome_doc.get(f"{who}_dealership_id"),
            "user_id": outcome_doc.get(f"{who}_user_id"),
            "side": side,
            "component": component,
            "value": value,
            "at": outcome_doc.get("closed_at") or outcome_doc.get("updated_at") or outcome_doc.get("created_at"),
            "source": {"type": "cover_outcome", "id": outcome_doc["id"]},
            "submission_id": outcome_doc.get("submission_id"),
            "cover_offer_id": outcome_doc.get("cover_offer_id"),
        })
    return [e for e in events if e["dealership_id"]]


def score_side(side: str, tallies: dict, priors: dict, previous: Optional[dict]) -> dict:
    """One side of a dealership's snapshot. `tallies` is {component: [weighted successes, weighted events,
    event count]}; `priors` is {component: network average}."""
    components, rates = {}, {}
    for name in WEIGHTS[side]:
        successes, events, count = tallies.get(name, (0.0, 0.0, 0))
        rates[name] = smoothed_rate(successes, events, priors[name])
        components[name] = {"rate": round(rates[name], 4), "events": count,
                            "raw_rate": round(successes / events, 4) if events else None}
    score = overall_score(rates, side)
    deals = components[LEAD_COMPONENT[side]]["events"]
    # The component pulling the score down the most: furthest below the network average, by weight.
    weakest = min(WEIGHTS[side], key=lambda n: WEIGHTS[side][n] * (rates[n] - priors[n]))
    return {"score": score, "deals": deals, "computed_tier": tier_for(score, deals), "components": components,
            "weakest": weakest if rates[weakest] < priors[weakest] else None,
            **settle_tier(previous, tier_for(score, deals))}


# ----------------------------------------------------------------------------- storage

def _valid_event(side: str, component: str, value: float) -> None:
    if side not in WEIGHTS or component not in WEIGHTS[side]:
        raise ValueError(f"unknown rating component: {side}/{component}")
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not 0 <= value <= 1:
        raise ValueError("a rating event's value is a number from 0 to 1")


async def record_event(db, *, event_key: str, dealership_id: str, side: str, component: str, value: float,
                       at: Optional[str] = None, user_id: Optional[str] = None, source: Optional[dict] = None,
                       submission_id: Optional[str] = None, cover_offer_id: Optional[str] = None) -> bool:
    """Store one scored fact. `event_key` names the fact (for example "outcome:<id>:give:honour"): the same key
    is stored once, so callers may retry. Returns False when it was already recorded."""
    _valid_event(side, component, value)
    if not event_key or not dealership_id:
        raise ValueError("a rating event needs an event_key and a dealership_id")
    try:
        await db.dealer_rating_events.insert_one({
            "id": str(uuid.uuid4()), "event_key": event_key, "dealership_id": dealership_id, "user_id": user_id,
            "side": side, "component": component, "value": float(value), "at": at or now_utc(),
            "source": source, "submission_id": submission_id, "cover_offer_id": cover_offer_id,
            "voided": False, "recorded_at": now_utc(),
        })
    except DuplicateKeyError:
        return False
    return True


async def record_outcome_events(db, outcome_doc: dict) -> int:
    """Record the events of a closed cover outcome; returns how many were new."""
    return sum([await record_event(db, **event) for event in outcome_events(outcome_doc)])


async def void_events(db, source_type: str, source_id: str, *, reason: str, by: Optional[str] = None) -> int:
    """Take a source's events out of the scores (an upheld appeal, a ruling replaced). Events are never
    deleted: the row stays, marked, with who voided it and why."""
    result = await db.dealer_rating_events.update_many(
        {"source.type": source_type, "source.id": source_id, "voided": {"$ne": True}},
        {"$set": {"voided": True, "voided_at": now_utc(), "voided_reason": reason, "voided_by": by}})
    return getattr(result, "modified_count", 0) or 0


def _tally(events: Iterable[dict], now: datetime) -> tuple[dict, dict]:
    """({dealership: {side: {component: [successes, events, count]}}}, {(side, component): [successes, events]})."""
    per_dealer: dict = {}
    network: dict = {}
    for e in events:
        side, component, value = e.get("side"), e.get("component"), e.get("value")
        if side not in WEIGHTS or component not in WEIGHTS[side] or not isinstance(value, (int, float)):
            continue
        weight = recency_weight(e.get("at"), now)
        if weight <= 0 or not e.get("dealership_id"):
            continue
        cell = per_dealer.setdefault(e["dealership_id"], {}).setdefault(side, {}).setdefault(component, [0.0, 0.0, 0])
        cell[0] += weight * value
        cell[1] += weight
        cell[2] += 1
        total = network.setdefault((side, component), [0.0, 0.0])
        total[0] += weight * value
        total[1] += weight
    return per_dealer, network


async def recompute_scores(db, now: Optional[datetime] = None) -> int:
    """Rebuild every dealership's snapshot from the events in the window. Safe to run at any time and any
    number of times: a run reads events and writes snapshots, nothing else. Returns the number written.

    A dealership whose events have all aged out keeps its last snapshot, marked `stale`, so an admin still
    sees what it was."""
    now = now or datetime.now(timezone.utc)
    cutoff = (now - timedelta(days=WINDOW_DAYS + 1)).isoformat()
    events = await db.dealer_rating_events.find(
        {"at": {"$gte": cutoff}, "voided": {"$ne": True}},
        {"_id": 0, "dealership_id": 1, "side": 1, "component": 1, "value": 1, "at": 1}).to_list(None)
    per_dealer, network = _tally(events, now)
    priors = {side: {name: (network[(side, name)][0] / network[(side, name)][1]
                            if network.get((side, name), [0, 0])[1] else DEFAULT_PRIOR)
                     for name in WEIGHTS[side]} for side in WEIGHTS}
    stamp = now.isoformat()
    written = 0
    for dealership_id, sides in per_dealer.items():
        previous = await db.dealer_scores.find_one({"dealership_id": dealership_id}, {"_id": 0}) or {}
        snapshot = {side: score_side(side, sides.get(side, {}), priors[side], previous.get(side))
                    for side in WEIGHTS}
        await db.dealer_scores.update_one(
            {"dealership_id": dealership_id},
            {"$set": {**snapshot, "priors": priors, "computed_at": stamp, "stale": False},
             "$setOnInsert": {"id": str(uuid.uuid4()), "created_at": stamp}},
            upsert=True)
        written += 1
    if per_dealer:
        await db.dealer_scores.update_many(
            {"dealership_id": {"$nin": list(per_dealer)}, "stale": {"$ne": True}}, {"$set": {"stale": True}})
    else:
        await db.dealer_scores.update_many({"stale": {"$ne": True}}, {"$set": {"stale": True}})
    logger.info("Dealer rating: %d snapshot(s) from %d event(s)", written, len(events))
    return written
