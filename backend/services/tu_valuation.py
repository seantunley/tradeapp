"""A dealer's car is valued at its TransUnion trade value (#331). TradeAPP doesn't price or approve it.

Before submitting, the app looks the car up (POST /api/kredo/tu-values, direct form): the lookup is logged in
`tu_lookup_log` and its id comes back as `quote_id`, with the trade value shown to the dealer. Submitting is accepting:
the submission names that quote (`tu_quote_id`) and the car is saved valued and open for cover at once, never
pending. The quote counts only when it is the submitter's own, recent (QUOTE_HOURS), and for this car: the same VIN
and mileage. Otherwise, or when TransUnion had no trade value, the car still goes straight to cover,
without a valuation (owner's decision on #331).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from core.db import db
from core.util import now_utc
from core.vin import clean_vin

QUOTE_HOURS = 24
SOURCE = "transunion"


def _at(value) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        d = datetime.fromisoformat(str(value))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


async def quote_for(quote_id: Optional[str], doc: dict, user_id: str) -> Optional[dict]:
    """The submitter's own recent TransUnion lookup for this car, or None."""
    if not quote_id:
        return None
    from routes.market_values import _extract_vin_from_submission
    q = await db.tu_lookup_log.find_one({"id": str(quote_id)[:64], "user_id": user_id}, {"_id": 0})
    if not q:
        return None
    at = _at(q.get("timestamp"))
    if not at or datetime.now(timezone.utc) - at > timedelta(hours=QUOTE_HOURS):
        return None
    # The VIN names the car (the disc's plate and register number can each be sent as "the registration").
    vin = clean_vin(_extract_vin_from_submission(doc) or "")
    same = bool(vin) and clean_vin(q.get("vin") or "") == vin and q.get("mileage") == doc.get("mileage")
    return q if same else None


async def value(doc: dict, quote_id: Optional[str], user_id: str) -> dict:
    """The fields that value a new submission at once: the TransUnion trade value, or none. Never pending."""
    now = now_utc()
    q = await quote_for(quote_id, doc, user_id)
    trade = q.get("trade") if q else None
    fields = {"status": "priced", "priced_at": now, "price": trade, "price_notes": None, "price_source": SOURCE}
    entry = {"id": str(uuid.uuid4()), "action": "transunion" if trade else "no_valuation", "previous_price": None,
             "new_price": trade, "comment": "TransUnion trade value" if trade else "No TransUnion trade value",
             "admin_id": None, "admin_name": "TransUnion", "at": now}
    fields["price_history"] = [entry]
    if q:
        fields.update({"tu_quote_id": q["id"], "tu_values_trade": trade, "tu_values_retail": q.get("retail"),
                       "tu_values_list_price": q.get("list_price"), "tu_values_mm_code": q.get("mm_code"),
                       "tu_values_result_code": q.get("result_code"),
                       "tu_values_fetched_at": (_at(q.get("timestamp")) or datetime.now(timezone.utc)).isoformat()})
    return fields
