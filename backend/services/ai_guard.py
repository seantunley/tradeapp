"""Limits on the text AI, whichever provider runs it, so one dealer or one runaway loop can't use up a shared
account or the API budget:

    quotas      calls per hour per user, per dealership and overall, counted in the database (`ai_usage`, one
                row per scope and hour), so every server shares them. AI_LIMIT_USER_HOUR, AI_LIMIT_DEALERSHIP_HOUR,
                AI_LIMIT_TOTAL_HOUR override the defaults.
    in flight   at most MAX_IN_FLIGHT short calls here. Live sessions use their own shared reservations.
    breaker     after BREAK_AFTER consecutive failures a provider is paused for BREAK_SEC; a 429 pauses it for
                the provider's Retry-After (capped). Calls during a pause fail at once, without retries.

ponytail: in-flight and breaker state are per server; a shared breaker is needed once more than one server runs.
"""
from __future__ import annotations

import contextlib
from core.sast import in_sast  # every time shown is SAST (#671)
import os
import time
from typing import Optional

import docstore
from core.db import db
from services.ai_settings import AiUnavailable

COLLECTION = "ai_usage"
MAX_IN_FLIGHT = 4
BREAK_AFTER = 5
BREAK_SEC = 120
MAX_PAUSE_SEC = 900
KEEP_HOURS = 48

# Dedicated development inspection budgets; never consume the existing text/disc quota.
# Long-running searches have their own hourly counters, slots and breaker.
# Photo and condition calls share two of the four short-request slots.
RECON_RESEARCH = "recon_research"
INSPECTION_LIMITS = {"inspection_api": (90, 360, 1800), "inspection_voice": (6, 24, 120),
                     RECON_RESEARCH: (90, 360, 1800)}
MAX_INSPECTION_IN_FLIGHT = 2
_in_flight = 0
_inspection_in_flight = {"live": 0, RECON_RESEARCH: 0}
_breaker: dict[str, dict] = {}  # provider: {"failures": n, "open_until": ts}
_pruned_hour = 0


def _limit(value: Optional[str], default: int) -> int:
    try:
        return max(1, int(value or default))
    except ValueError:
        return default


async def _reserve(user_id: Optional[str], dealership_id: Optional[str], hour: int, provider: str = "") -> None:
    """Charge one call to every scope, ATOMICALLY: in one transaction, so a call over any limit is rolled back and
    charges none of them (refused work uses up nobody's quota), and concurrent calls can't all slip under it."""
    dedicated = INSPECTION_LIMITS.get(provider)
    limits = dedicated or (_limit(os.environ.get("AI_LIMIT_USER_HOUR"), 30),
                           _limit(os.environ.get("AI_LIMIT_DEALERSHIP_HOUR"), 120),
                           _limit(os.environ.get("AI_LIMIT_TOTAL_HOUR"), 600))
    prefix = provider + ":" if dedicated else ""
    scopes = [(s, k, limit) for (s, k), limit in zip(
        (("user", user_id), ("dealership", dealership_id), ("total", "all")), limits) if k]
    await docstore.prepare(db, [COLLECTION])
    async with docstore.transaction(db):
        for scope, key, limit in scopes:
            row = await db[COLLECTION].find_one_and_update({"id": f"{prefix}{scope}:{key}:{hour}"},
                                                           {"$inc": {"n": 1}, "$set": {"hour": hour, "scope": scope}},
                                                           upsert=True, return_document=True)
            if int((row or {}).get("n") or 1) > limit:
                raise AiUnavailable(f"the hourly AI limit for this {'account' if scope == 'user' else scope} is "
                                    f"reached ({limit} an hour). It resets on the hour.")


@contextlib.asynccontextmanager
async def admitted(provider: str, user_id: Optional[str], dealership_id: Optional[str]):
    """Refuse (AiUnavailable) when paused, too busy or over a quota; otherwise run the call, counting it. The
    in-flight slot is taken BEFORE anything awaits, so concurrent calls can't all pass the check together."""
    global _in_flight, _pruned_hour
    state = _breaker.get(provider) or {}
    if float(state.get("open_until") or 0) > time.time():
        raise AiUnavailable(f"the AI provider is paused after repeated failures or a usage limit; it is retried "
                            f"automatically after {(in_sast(state['open_until']) or in_sast(time.time())):%H:%M} SAST.")
    pool = None
    # Voice already owns a cross-worker slot before provider setup. Still enforce its breaker and
    # hourly quotas. A simultaneous start must not crowd out a dealer finishing their inspection.
    voice = provider == "inspection_voice"
    if provider in INSPECTION_LIMITS and not voice:
        pool = RECON_RESEARCH if provider == RECON_RESEARCH else "live"
    if not voice and (_in_flight >= MAX_IN_FLIGHT or (pool and _inspection_in_flight[pool] >= MAX_INSPECTION_IN_FLIGHT)):
        raise AiUnavailable("too many AI requests are running right now. Try again in a moment.")
    if pool:
        _inspection_in_flight[pool] += 1
    if not voice:
        _in_flight += 1
    try:
        hour = int(time.time() // 3600)
        if hour != _pruned_hour:
            _pruned_hour = hour
            await db[COLLECTION].delete_many({"hour": {"$lt": hour - KEEP_HOURS}})
        await _reserve(user_id, dealership_id, hour, provider)
        yield
    finally:
        if not voice:
            _in_flight -= 1
        if pool:
            _inspection_in_flight[pool] -= 1


def succeeded(provider: str) -> None:
    """A success resets the failure count, but never lifts a pause another call's failure (or a 429) started."""
    state = _breaker.get(provider)
    if state and float(state.get("open_until") or 0) <= time.time():
        _breaker.pop(provider, None)


def failed(provider: str, retry_after: Optional[float] = None) -> None:
    """A provider failure (not a refusal of this input). `retry_after`: the provider asked us to wait (429)."""
    state = _breaker.setdefault(provider, {"failures": 0, "open_until": 0})
    state["failures"] += 1
    if retry_after is not None:
        state["open_until"] = time.time() + min(MAX_PAUSE_SEC, max(1.0, retry_after))
    elif state["failures"] >= BREAK_AFTER:
        state["open_until"] = time.time() + BREAK_SEC
        state["failures"] = 0


def reset() -> None:
    """Tests only: forget breaker and in-flight state."""
    global _in_flight
    _in_flight = 0
    for pool in _inspection_in_flight:
        _inspection_in_flight[pool] = 0
    _breaker.clear()
