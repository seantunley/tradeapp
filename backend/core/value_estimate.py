"""Estimated trade and retail when TransUnion has none (owner, 9 Dec 2026, #704).

TransUnion's live lookup is by VIN and plate and sometimes comes back with no trade and retail (MSG039, #702). The
supplier's second price guide (`market_values`, routes/kredo) prices by M&M code, year and model instead. When the car
has no current TransUnion trade and retail, those figures stand in as `value_estimate`, always shown as an estimate and
never as TransUnion's value: in the app (mobile tuAnswer.carValues) and in the Trust Report (pdf_valuation/market.py).

It is its own field. It never writes the TransUnion fields (`tu_values_*`, #652), and an official TransUnion price
replaces it. It is used only while the guide was priced for the car's details as they are now (`guide_current`).
The owner and every covering dealer see the same: a cover agent's view (core/cover_view.for_cover_agent) is worked
out from the same record by the same rule, and never shows a TransUnion price the latest answer superseded.
"""
from __future__ import annotations

import math
from typing import Any, Optional

# The car's details the second guide is priced from (routes/kredo._resolve_kredo_identifiers, and the mileage).
GUIDE_INPUTS = ("make_name", "model_name", "derivative_name", "year_of_production", "mileage")


def _num(v: Any) -> Optional[float]:
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def _price(v: Any) -> Optional[float]:
    n = _num(v)
    return n if n is not None and math.isfinite(n) and n > 0 else None


def _int(v: Any) -> Optional[int]:
    try:
        return int(v) if v not in (None, "") and not isinstance(v, bool) else None
    except (TypeError, ValueError):
        return None


def _code(v: Any) -> Optional[str]:
    s = str(v).strip() if v is not None else ""
    return s if s not in ("", "[]", "0") else None


def guide_inputs(sub: dict) -> dict:
    """The car's details as the guide is priced from them, normalised so a re-read compares equal."""
    return {"make_name": str(sub.get("make_name") or "").strip().lower(),
            "model_name": str(sub.get("model_name") or "").strip().lower(),
            "derivative_name": str(sub.get("derivative_name") or "").strip().lower(),
            "year_of_production": _int(sub.get("year_of_production")),
            "mileage": _int(sub.get("mileage")) or 0}


def guide_current(sub: dict, mv: Any) -> bool:
    """The stored guide was priced for the car's details as they are now. A guide fetched before #704 kept no inputs:
    it counts only when its M&M code is the car's (the code names the make, model and derivative) and its year and
    mileage are still the car's; otherwise it is fetched again."""
    if not isinstance(mv, dict):
        return False
    if isinstance(mv.get("inputs"), dict):
        return mv["inputs"] == guide_inputs(sub)
    code, year = _code(mv.get("mm_code")), _int(mv.get("resolved_year"))
    return (code is not None and code == _code(sub.get("mm_code"))
            and year is not None and year == _int(sub.get("year_of_production"))
            and mv.get("input_mileage") is not None and _int(mv.get("input_mileage")) == (_int(sub.get("mileage")) or 0))


def latest_no_price(sub: dict) -> bool:
    """The app's rule (#571, mobile tuAnswer.latestNoPrice): TransUnion's latest answer for the car's details is newer
    than its last good valuation and had no price, so there is no current TransUnion value."""
    a = sub.get("tu_values_attempt")
    if not isinstance(a, dict) or not a.get("at") or any(_num(a.get(k)) is not None
                                                          for k in ("trade", "retail", "list_price")):
        return False
    valued_at = sub.get("tu_values_fetched_at")
    return not (valued_at and str(a["at"]) <= str(valued_at))


def estimate(sub: dict) -> Optional[dict]:
    """The estimated trade and retail to show, or None when TransUnion's own values stand (or there is no current
    guide). From the full record: the owner's view and every cover agent's are worked out the same way."""
    no_tu = latest_no_price(sub) or (_price(sub.get("tu_values_trade")) is None
                                     and _price(sub.get("tu_values_retail")) is None)
    if not no_tu:
        return None
    mv = sub.get("market_values")
    if not isinstance(mv, dict) or mv.get("status") != "ok" or not guide_current(sub, mv):
        return None
    trade, retail = _price(mv.get("trade_price_zar")), _price(mv.get("retail_price_zar"))
    if trade is None and retail is None:
        return None
    return {"trade": trade, "retail": retail, "mm_code": _code(mv.get("mm_code")), "year": _int(mv.get("resolved_year")),
            "mileage": _int(mv.get("input_mileage")), "at": mv.get("fetched_at")}
