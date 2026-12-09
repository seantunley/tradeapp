"""Kredo Vehicle Values + VIN accident/claim history + CarTrust routes.

Extracted from `backend/server.py` on 2026-08-09 as the third
proof-of-concept in the Phase 2 route-splitting effort.

Owns 10 routes:
    * GET  /kredo/makes, /kredo/models, /kredo/years, /kredo/derivatives
    * POST /kredo/value
    * POST /kredo/vin-history
    * POST /kredo/cartrust/order
    * GET  /kredo/cartrust/status/{submission_id}
    * POST /kredo/cartrust/callback     (public — HMAC-guarded)
    * GET  /kredo/cartrust/pdf/{submission_id}

All external secrets (Kredo access token, CarTrust HMAC keys) stay in
`backend/.env`; this module never handles them directly — it delegates
to `services/kredo_client.py`.
"""

from __future__ import annotations

import asyncio
import re
from difflib import SequenceMatcher
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

# Kredo / SA-ID / referral service clients — imported directly so that
# a future refactor of `server.py` won't break this module's
# dependencies. Also imported at the top of `server.py` because they're
# also needed by the auth/register flows.
from services.kredo_client import get_kredo_client, KredoAPIError
from services.sa_id import validate_sa_id  # noqa: F401 (kept for parity)
from services.referral import allocate_unique_code  # noqa: F401 (kept for parity)

# Late-import from `server` — safe because by the time this module is
# imported (at the bottom of `server.py`), the parent module has fully
# defined every name we pull in below.
from core.auth import get_current_user, get_user_flexible
from core.car_fields import car_fields
from core.config import logger
from core.db import db
from core.dealerships import _can_access_submission
from core.util import now_utc
from core.value_estimate import guide_inputs, guide_stale
from services.kredo_support import _kredo_502


# Relative to this repo (was the container path /app/backend/logs).


router = APIRouter()


# Strong references to in-flight background tasks. Python's asyncio can
# garbage-collect a task whose only reference lives on the call stack of
# a request handler that already returned — silently killing the fetch.
# Store each background market-values fetch here (keyed by submission
# id) and remove it in the task's own done-callback.
_IN_FLIGHT_MARKET_VALUES: dict[str, "asyncio.Task[dict]"] = {}

# After the 1st, 2nd and 3rd failed market-values fetch in a row, opening the car calls Kredo again only once this
# long has passed (5 min, 1 h, 24 h); after the 4th, only the dealer's Refresh does (#551).
MV_RETRY_AFTER_S = (300, 3600, 86400)

# What the background market-values fetch reads of the car (#555): what it sends, and the failures in a row that its
# back-off counts (market_values.failures, #551/#571).
_MV_FETCH_FIELDS = car_fields("mileage", "make_name", "model_name", "derivative_name", "year_of_production",
                              "mm_code", "market_values.failures")  # mm_code: kept in the guide's inputs (#709 review)


def _select_kredo_model_by_year(candidates: list[str], year: int) -> Optional[str]:
    """Kredo's model list bakes production year ranges into the name, e.g.
    `HILUX 2005 - 2016`, `HILUX 2016 ON`. Pick the candidate whose range
    contains the given `year`, else fall back to the first candidate."""
    for m in candidates:
        range_match = re.search(r"(\d{4})\s*-\s*(\d{4})", m)
        if range_match:
            start, end = int(range_match.group(1)), int(range_match.group(2))
            if start <= year <= end:
                return m
        on_match = re.search(r"(\d{4})\s+ON\b", m, re.IGNORECASE)
        if on_match:
            start = int(on_match.group(1))
            if year >= start:
                return m
    return candidates[0] if candidates else None


async def _resolve_kredo_identifiers(sub: dict) -> tuple[str, str, str, str]:
    """Map our internal (make_name, model_name, derivative_name, year) onto
    the exact identifiers Kredo Vehicle Values expects.

    Kredo uses ALL-CAPS make + year-ranged model names (e.g. `HILUX 2016
    ON`) + derivatives that carry the model prefix (e.g. `HILUX 2.4 GD-6
    RAIDER 4X4 A/T P/U D/C`). Submissions created through the flatfile
    picker already carry those Kredo-shaped strings; older submissions
    with simplified names need a best-effort resolve.

    Raises `ValueError` with a human-readable message if we can't match.
    """
    make = (sub.get("make_name") or "").strip()
    model = (sub.get("model_name") or "").strip()
    derivative = (sub.get("derivative_name") or "").strip()
    year_raw = sub.get("year_of_production")
    if not (make and model and derivative and year_raw):
        raise ValueError("Missing vehicle fields required for a market lookup.")
    try:
        year = int(year_raw)
    except (TypeError, ValueError) as e:
        raise ValueError(f"Bad year: {year_raw}") from e

    kc = get_kredo_client()
    k_make = make.upper()

    # Model — try direct case-insensitive match, then look for models that
    # start with our name (with a year range appended), then substring.
    r = await kc.models(k_make)
    kredo_models: list[str] = r.get("data") or []
    if not kredo_models:
        raise ValueError(f"The market guide has no models for {k_make}.")

    # Build a list of candidate model tokens to try. Our internal
    # `model_name` sometimes carries a compound family name like
    # "TIGUAN / TAYRON" (VW ships the Tiguan and its long-wheelbase
    # sibling Tayron under one M&M line), while Kredo lists them
    # separately as just "TIGUAN". Splitting on "/" (and normalising
    # whitespace) lets us match either side without altering the raw
    # `model_name` on the submission. Order matters — we try the full
    # string first so submissions carrying an exact Kredo string still
    # win on the first pass.
    upper_model = model.upper()
    model_candidates: list[str] = [upper_model]
    if "/" in upper_model:
        for part in upper_model.split("/"):
            p = re.sub(r"\s+", " ", part).strip()
            if p and p not in model_candidates:
                model_candidates.append(p)

    k_model: Optional[str] = None
    tried: list[str] = []
    for cand in model_candidates:
        tried.append(cand)
        direct = [m for m in kredo_models if m.upper() == cand]
        if direct:
            k_model = direct[0]
            break
        prefixed = [m for m in kredo_models if m.upper().startswith(cand + " ")]
        substring = [m for m in kredo_models if cand in m.upper()]
        pool = prefixed or substring
        if pool:
            k_model = _select_kredo_model_by_year(pool, year) or pool[0]
            break
    if not k_model:
        raise ValueError(
            f"The market guide has no {k_make} model matching '{model}'."
            + (f" Tried: {tried}" if len(tried) > 1 else "")
        )

    # Year sanity — Kredo's `years` list is authoritative.
    r = await kc.years(k_make, k_model)
    kredo_years = {int(y) for y in (r.get("data") or []) if str(y).strip().isdigit()}
    if kredo_years and year not in kredo_years:
        raise ValueError(f"The market guide has no {year} {k_make} {k_model}.")

    # Derivative — try exact, then strip the Kredo model prefix and compare,
    # then fall back to a similarity match.
    r = await kc.derivatives(make=k_make, model=k_model, year=str(year))
    kredo_derivs: list[str] = r.get("data") or []
    if not kredo_derivs:
        raise ValueError(f"The market guide has no derivatives for the {year} {k_make} {k_model}.")

    upper_deriv = derivative.upper().strip()
    direct_d = [d for d in kredo_derivs if d.upper().strip() == upper_deriv]
    if direct_d:
        return k_make, k_model, str(year), direct_d[0]

    model_prefix = k_model.split(" ")[0]  # e.g. "HILUX"
    def _strip(d: str) -> str:
        s = d.upper()
        if s.startswith(model_prefix + " "):
            s = s[len(model_prefix) + 1:]
        return re.sub(r"\s+", " ", s).strip()

    stripped = [(d, _strip(d)) for d in kredo_derivs]
    exact_stripped = [d for d, s in stripped if s == upper_deriv]
    if exact_stripped:
        return k_make, k_model, str(year), exact_stripped[0]

    scored = sorted(
        ((d, SequenceMatcher(None, s, upper_deriv).ratio()) for d, s in stripped),
        key=lambda x: x[1],
        reverse=True,
    )
    best_d, best_score = scored[0]
    # We're lenient here — older submissions used simplified derivative
    # names (e.g. "2.4 GD-6 SR") that don't line up perfectly with Kredo's
    # verbose format (e.g. "HILUX 2.4 GD-6 RB SR P/U D/C"). Anything at or
    # above 0.55 is a plausible match; the resolved identifier is echoed
    # in the cached market_values so admins can audit the choice.
    if best_score >= 0.55:
        return k_make, k_model, str(year), best_d

    raise ValueError(
        f"Could not match derivative '{derivative}' to any market guide derivative "
        f"for {k_make} {k_model} {year}. Best match: '{best_d}' "
        f"({int(best_score * 100)}%)."
    )


def _parse_kredo_value(raw: dict) -> dict:
    """Kredo's /value response nests the pricing JSON inside `data` as a
    string. Parse it out and normalise the keys to camel-friendly ints
    the frontend can use directly, and preserve the raw values for audit."""
    import json as _json
    body = raw.get("data")
    parsed: dict = {}
    if isinstance(body, str):
        try:
            parsed = _json.loads(body)
        except _json.JSONDecodeError:
            parsed = {}
    elif isinstance(body, dict):
        parsed = body
    # Convert stringy prices to numbers where possible so the client can
    # format them without extra parsing steps.
    def _num(v: Any) -> Optional[float]:
        try:
            return float(v) if v not in (None, "", 0) else float(v) if v == 0 else None
        except (TypeError, ValueError):
            return None

    # M&M code (Mead & McGrouther) — the SA trade's canonical vehicle
    # identifier. Kredo has varied the key name across responses, so try
    # a handful of plausible spellings before giving up.
    def _mm(*candidates: str) -> Optional[str]:
        for k in candidates:
            v = parsed.get(k)
            if v not in (None, "", 0, "0"):
                return str(v).strip() or None
        return None

    mm_code = _mm(
        "truetrade_mmCode",
        "mmCode",
        "mm_code",
        "MMCode",
        "MM_Code",
        "truetrade_mm_code",
    )

    return {
        "make": parsed.get("make"),
        "model": parsed.get("model"),
        "variant": parsed.get("variant"),
        "year": parsed.get("year"),
        "mm_code": mm_code,
        "new_price_zar": _num(parsed.get("truetrade_newPrice")),
        "retail_price_zar": _num(parsed.get("truetrade_retailPrice")),
        "market_price_zar": _num(parsed.get("truetrade_marketPrice")),
        "adjusted_retail_zar": _num(parsed.get("truetrade_adjustedRetailPrice")),
        "adjusted_trade_zar": _num(parsed.get("truetrade_adjustedTradePrice")),
        # Kredo also returns a full PDF valuation of the vehicle. We
        # forward it as-is (base64) so the client can offer it as an
        # optional preview without an extra round-trip.
        "pdf_base64": raw.get("file_base64"),
    }


async def _ensure_market_values(sub: dict, *, background: bool = False) -> dict:
    """Lazily populate a submission's cached Kredo Vehicle Values.

    Called from every GET /submissions/{id}. If we've already got a
    successful cached fetch, returns immediately. If the last attempt
    errored we back off (MV_RETRY_AFTER_S) so an open doesn't pay Kredo again. If
    the value hasn't been fetched yet we set a `loading` placeholder,
    kick off the real fetch as a background task, and return the
    placeholder so the caller can respond fast — the frontend will
    poll until `status` transitions to `ok` or `error`.

    Never raises — errors are captured in the cached document so the UI
    can render them, and the endpoint the caller was serving stays fast.
    """
    existing = sub.get("market_values") or {}
    # Already have a good snapshot. One priced (since #704) for details since corrected (make, model, derivative, year,
    # mileage or M&M code) is fetched again: it is the car's estimate when TransUnion has no value, so it must be for
    # this car. A snapshot from before #704 stays locked as it always was (core.value_estimate.guide_stale).
    if isinstance(existing, dict) and existing.get("status") == "ok" and not guide_stale(sub, existing):
        return existing

    # If a fetch is currently in-flight (loading placeholder recently set),
    # don't kick off another one. `fetched_at` is stored as an ISO
    # string via now_utc(), so parse before comparing — the previous
    # `isinstance(last_at, datetime)` check always evaluated False and
    # let concurrent fetches pile up.
    def _age_seconds(raw: Any) -> Optional[float]:
        try:
            if isinstance(raw, datetime):
                dt = raw if raw.tzinfo else raw.replace(tzinfo=timezone.utc)
            elif isinstance(raw, str):
                dt = datetime.fromisoformat(raw)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
            else:
                return None
            return (datetime.now(timezone.utc) - dt).total_seconds()
        except (TypeError, ValueError):  # not a timestamp
            return None

    last_at = existing.get("fetched_at") if isinstance(existing, dict) else None
    age = _age_seconds(last_at)

    if existing.get("status") == "loading":
        # A fetch is running here, or was started (on this or another server) less than 90 s ago: ride on it
        # rather than paying Kredo twice. An older placeholder is orphaned (e.g. a restart) and is refetched.
        if sub["id"] in _IN_FLIGHT_MARKET_VALUES or (age is not None and age < 90):
            return existing

    failures = int(existing.get("failures") or (1 if existing.get("status") == "error" else 0))
    if existing.get("status") == "error" and not background:
        # Each Kredo call is paid, so opening a car never re-calls it straight after a failure (#551). Kredo can't
        # identify this vehicle: only a manual refresh tries again. Otherwise the wait grows with each failure in a row
        # (MV_RETRY_AFTER_S), and past the last step only the dealer's Refresh tries again.
        if existing.get("unresolvable") or failures > len(MV_RETRY_AFTER_S):
            return existing
        if age is None or age < MV_RETRY_AFTER_S[failures - 1]:
            return existing

    # Claim the fetch with a loading placeholder, only if the record is still as read: of two opens at once, one
    # calls Kredo and the other rides on it. The failure count carries over so the back-off keeps growing.
    placeholder = {"status": "loading", "fetched_at": now_utc(), **({"failures": failures} if failures else {})}
    prev_at = existing.get("fetched_at")
    claim = await db.submissions.update_one(
        {"id": sub["id"], "market_values.fetched_at": prev_at if prev_at else {"$exists": False}},
        {"$set": {"market_values": placeholder}})
    if not claim.matched_count:
        return {"status": "loading", "fetched_at": placeholder["fetched_at"]}
    sub["market_values"] = placeholder

    # Kick off the real Kredo fetch as a background task so the caller
    # returns fast. The frontend polls GET /submissions/{id}/market-values until the
    # status transitions out of "loading". CRITICAL: we retain a
    # strong reference to the task in `_IN_FLIGHT_MARKET_VALUES` so
    # Python's asyncio doesn't garbage-collect it mid-flight (a
    # well-known 3.11+ pitfall that manifested as market values
    # getting stuck at "loading" forever on the admin cockpit).
    if not background:
        task = asyncio.create_task(_run_market_values_fetch(sub["id"], failures, placeholder["fetched_at"]))
        _IN_FLIGHT_MARKET_VALUES[sub["id"]] = task

        def _cleanup(_t: "asyncio.Task[dict]", sid: str = sub["id"]) -> None:
            _IN_FLIGHT_MARKET_VALUES.pop(sid, None)

        task.add_done_callback(_cleanup)
        return placeholder

    # `background=True` code path — run synchronously (used by the
    # manual refresh endpoint so we can return the fresh result inline).
    return await _run_market_values_fetch(sub["id"], failures, placeholder["fetched_at"])


async def _run_market_values_fetch(sub_id: str, failures: int = 0, claimed_at: Optional[str] = None) -> dict:
    """The real Kredo Vehicle Values fetch. Reads the current submission
    fresh from Mongo so concurrent updates don't clobber each other,
    resolves the Kredo identifiers, hits `/value`, joins the flatfile row
    for M&M code + new_list_price, and writes the result back onto the
    submission. Always returns the persisted `market_values` dict. `failures`: failed fetches in a row before this one
    (#551); `claimed_at`: the placeholder this fetch claimed."""
    sub = await db.submissions.find_one({"id": sub_id}, _MV_FETCH_FIELDS)
    if not sub:
        return {"status": "error", "error": "Submission not found", "fetched_at": now_utc()}

    mileage = sub.get("mileage") or 0
    try:
        k_make, k_model, k_year, k_derivative = await _resolve_kredo_identifiers(sub)

        # Flatfile lookup for M&M code + canonical new list price. Kredo's
        # Vehicle Values endpoint does not return `mm_code`, so this is
        # the only place it comes from.
        flat = await db.vehicle_specs.find_one(
            {
                "make": {"$regex": f"^{re.escape(str(sub.get('make_name') or ''))}$", "$options": "i"},
                "model": k_model,
                "derivative": k_derivative,
                "year_of_production": int(k_year),
                "spec_source": "kredo",
            },
            {"_id": 0, "mm_code": 1, "new_list_price_zar": 1},
        )
        flat_mm = (flat or {}).get("mm_code")
        flat_new = (flat or {}).get("new_list_price_zar")

        raw = await get_kredo_client().value(
            make=k_make,
            model=k_model,
            year=k_year,
            derivative=k_derivative,
            mileage=int(mileage),
            condition="clean",
        )
        parsed = _parse_kredo_value(raw)
        mv = {
            "status": "ok",
            "new_list_price_zar": flat_new if flat_new is not None else parsed.get("new_price_zar"),
            "retail_price_zar": parsed.get("retail_price_zar"),
            "trade_price_zar": parsed.get("adjusted_trade_zar"),
            "adjusted_retail_zar": parsed.get("adjusted_retail_zar"),
            "market_price_zar": parsed.get("market_price_zar"),
            "mm_code": flat_mm or parsed.get("mm_code"),
            "fetched_at": now_utc(),
            "source": "kredo_vehicle_values",
            "input_condition": "clean",
            "input_mileage": int(mileage),
            "resolved_make": k_make,
            "resolved_model": k_model,
            "resolved_year": k_year,
            "resolved_derivative": k_derivative,
            "inputs": guide_inputs(sub),  # the car's details it was priced for (#704: guide_current)
        }
    except ValueError as e:  # the vehicle couldn't be mapped to Kredo's vocabulary
        mv = {"status": "error", "error": str(e)[:240], "fetched_at": now_utc(), "unresolvable": True}
    except KredoAPIError as e:
        logger.warning("_run_market_values_fetch: market guide call failed", exc_info=True)
        # The vendor's raw error stays in the system log; the user sees a plain message (RPT-17..24).
        mv = {"status": "error", "error": "Market values are unavailable for this vehicle right now.", "fetched_at": now_utc()}
    except Exception as e:  # noqa: BLE001
        logger.warning("_run_market_values_fetch: handled failure, continuing with: mv = {'status': 'error', 'error': f'Unexpected market-value ", exc_info=True)
        mv = {
            "status": "error",
            "error": "Market values are unavailable for this vehicle right now.",
            "fetched_at": now_utc(),
        }
    # Only `market_values`. This guide is not TransUnion: it never writes the car's TransUnion fields (`tu_values_*`),
    # which only the TransUnion lookup sets (#652: the Feb 2026 copy into them let this guide's figures show as the
    # car's TransUnion trade and retail, whichever lookup was written last).
    if mv.get("status") == "error":  # failures in a row, for the back-off in _ensure_market_values (#551)
        mv["failures"] = failures + 1
    update_set: dict = {"market_values": mv}
    # Written only while this fetch's placeholder is still the one on record: a fetch taken over (an orphan restarted, a
    # Refresh) never overwrites the newer one.
    await db.submissions.update_one({"id": sub_id, **({"market_values.fetched_at": claimed_at} if claimed_at else {})},
                                    {"$set": update_set})
    return mv


@router.get("/kredo/makes")
async def kredo_makes(current: dict = Depends(get_current_user)):
    """Return the list of vehicle makes Kredo supports."""
    _ = current
    try:
        raw = await get_kredo_client().makes()
    except KredoAPIError as e:
        raise _kredo_502(e, "catalogue_makes") from e
    return {"makes": raw.get("data") or [], "source": "kredo"}


@router.get("/kredo/models")
async def kredo_models(make: str, current: dict = Depends(get_current_user)):
    if not make:
        raise HTTPException(400, "make is required")
    try:
        raw = await get_kredo_client().models(make)
    except KredoAPIError as e:
        raise _kredo_502(e, "catalogue_models") from e
    return {"models": raw.get("data") or [], "make": make, "source": "kredo"}


@router.get("/kredo/years")
async def kredo_years(make: str, model: str, current: dict = Depends(get_current_user)):
    if not (make and model):
        raise HTTPException(400, "make and model are required")
    try:
        raw = await get_kredo_client().years(make, model)
    except KredoAPIError as e:
        raise _kredo_502(e, "catalogue_years") from e
    return {"years": raw.get("data") or [], "make": make, "model": model, "source": "kredo"}


@router.get("/kredo/derivatives")
async def kredo_derivatives(
    make: str,
    model: str,
    year: str,
    current: dict = Depends(get_current_user),
):
    if not (make and model and year):
        raise HTTPException(400, "make, model and year are required")
    try:
        raw = await get_kredo_client().derivatives(make, model, year)
    except KredoAPIError as e:
        raise _kredo_502(e, "catalogue_derivatives") from e
    return {
        "derivatives": raw.get("data") or [],
        "make": make,
        "model": model,
        "year": year,
        "source": "kredo",
    }


class KredoValueRequest(BaseModel):
    make: str
    model: str
    year: str
    derivative: str
    mileage: int
    # Kredo condition labels — kept as free-form string on the API so we
    # can accept both "Excellent" and any other label Kredo introduces.
    condition: str = "Good"


@router.post("/kredo/value")
async def kredo_value(
    payload: KredoValueRequest,
    current: dict = Depends(get_current_user),
):
    """Fetch a real Kredo valuation for a fully specified vehicle."""
    try:
        raw = await get_kredo_client().value(
            make=payload.make,
            model=payload.model,
            year=payload.year,
            derivative=payload.derivative,
            mileage=payload.mileage,
            condition=payload.condition,
        )
    except KredoAPIError as e:
        raise _kredo_502(e, "value") from e
    return _parse_kredo_value(raw)


# ---------- VIN History (accident data) ----------


# ---------- CarTrust PDF (async, webhook) ----------


# ===================== END TEMPORARY DIAGNOSTIC ======================


__all__ = ["router"]
