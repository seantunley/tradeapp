"""The exact shape each AI feature's answer may take (#108 review): every field the prompt asks for, with its type,
length and range. Anything else is dropped: unknown fields, wrong types, wrong nested shapes, money outside R0 to
R50m, ranges whose low/typical/high are out of order, text with control characters. A field the feature can't do
without is `required`: missing (or invalid), the whole answer is refused and nothing is stored.

Text is stored and shown as plain text (React Native <Text>, never HTML), so a narrative can't carry markup.
"""
from __future__ import annotations

import math
import re
from typing import Optional

MAX_RAND = 50_000_000
_MONEY = re.compile(r"^R?\s*(\d{1,3}(?:[ ,]\d{3})+|\d+)(\.\d{1,2})?$")  # 199 999 / 199,999 / 199999.00 only
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
CONFIDENCE = ("low", "medium", "high")


def number(v) -> Optional[float]:
    """A figure in a format that can't be misread, else None: "199999,00" (a decimal comma) is refused."""
    if isinstance(v, bool) or v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v) if math.isfinite(v) else None
    m = _MONEY.match(str(v).strip())
    return float(m.group(1).replace(" ", "").replace(",", "") + (m.group(2) or "")) if m else None


def money(v):
    n = number(v)
    return round(n) if n is not None and 0 <= n <= MAX_RAND else None


def pct(v):
    n = number(v)
    return n if n is not None and 0 <= n <= 100 else None


def text(limit: int):
    def check(v):
        return _CONTROL.sub("", v).strip()[:limit] or None if isinstance(v, str) else None
    return check


def texts(items: int, limit: int):
    one = text(limit)

    def check(v):  # a list (possibly empty: "none") of texts, every one valid; anything else is not an answer
        if not isinstance(v, list) or len(v) > items:
            return None
        out = [one(x) for x in v]
        return None if any(t is None for t in out) else out
    return check


def choice(*allowed: str):
    def check(v):
        return v.strip().lower() if isinstance(v, str) and v.strip().lower() in allowed else None
    return check


def money_range(v):
    """{"low", "high", "typical"} in rand, all present and low <= typical <= high; else None."""
    if not isinstance(v, dict):
        return None
    got = {k: money(v.get(k)) for k in ("low", "typical", "high")}
    if None in got.values() or not got["low"] <= got["typical"] <= got["high"]:
        return None
    return got


def items(limit: int, schema: dict, required: tuple = ()):
    """A list (possibly empty: "none known") of objects cut to `schema`; one lacking a `required` field is dropped."""
    def check(v):  # every entry valid, or the whole list is not an answer: a broken recall is never "none"
        if not isinstance(v, list) or len(v) > limit:
            return None
        out = [shape(x, schema) for x in v]
        return None if any(not o or not all(k in o for k in required) for o in out) else out
    return check


def shape(value, schema: dict) -> Optional[dict]:
    """The value cut to `schema`: only its fields, each passing its check; None if nothing survives."""
    if not isinstance(value, dict):
        return None
    out = {}
    for key, check in schema.items():
        if key in value:
            got = check(value[key])
            if got is not None:  # an empty list is kept: it says "none", which is an answer
                out[key] = got
    return out or None


SCHEMAS: dict[str, dict] = {
    "market_analysis": {
        "estimated_market_range_zar": money_range, "trade_price_estimate_zar": money,
        "retail_price_estimate_zar": money, "year_positioning": text(600), "mileage_positioning": text(600),
        "listings_summary": text(800), "key_factors": texts(8, 200), "margin_pct": pct, "recon_impact_zar": money,
        "confidence": choice(*CONFIDENCE), "disclaimer": text(400),
    },
    "tyre_estimate": {
        "tyre_spec": text(60), "per_tyre_range_zar": money_range, "set_of_four_zar": money_range,
        "fitment_and_balance_zar": money, "total_replacement_estimate_zar": money,
        "recommended_brands": texts(6, 60), "notes": text(600), "confidence": choice(*CONFIDENCE),
        "disclaimer": text(400),
    },
    "vehicle_insights": {
        "recalls": items(10, {"title": text(120), "summary": text(600), "severity": choice(*CONFIDENCE),
                              "year_range": text(40)}, required=("title", "summary")),
        "common_issues": items(10, {"title": text(120), "summary": text(600), "typical_cost_zar": text(60)},
                               required=("title", "summary")),
        "buying_checklist": texts(12, 200), "confidence": choice(*CONFIDENCE), "disclaimer": text(400),
    },
    "ad_blurb": {
        "headline": text(200), "highlights": texts(10, 200), "facebook": text(3000), "autotrader": text(3000),
        "whatsapp": text(3000),
    },
}

# Required lists that must not be empty (an empty buying checklist is not a useful answer).
NONEMPTY: dict[str, tuple] = {"vehicle_insights": ("buying_checklist",)}

REQUIRED: dict[str, tuple] = {
    "market_analysis": ("retail_price_estimate_zar",),
    "tyre_estimate": ("total_replacement_estimate_zar",),
    "vehicle_insights": ("recalls", "common_issues", "buying_checklist"),
    "ad_blurb": ("headline", "facebook"),
}
