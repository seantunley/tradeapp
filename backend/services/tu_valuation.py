"""A dealer's car is valued at its TransUnion trade value (#331). TradeAPP doesn't price or approve it.

Before submitting, the app looks the car up (POST /api/kredo/tu-values, direct form). The lookup is logged in
`tu_lookup_log` with its canonical inputs, and its id comes back as `quote_id` with the trade value shown to the
dealer. Submitting is accepting: the submission names that quote (`tu_quote_id`), and the car is saved valued and
open for cover at once, never pending.

A quote counts only when all of these hold (quote_for):
- it is the submitter's own lookup, for the dealership the car is submitted for;
- it is at most QUOTE_HOURS old and not dated in the future;
- it is for this car: the same VIN and mileage; the same manufacture year when both are known; and, when the car's
  licence disc gives its numbers, one of them (plate or register number);
- it is on the guide the server chose (services/tu_guide.py), with no newer one out since (#1593), in the standard
  condition ("G", no guide year or month override);
- it is for the car's M&M code: one asked by a code (TransUnion found no car for the VIN, #1120, or another variant,
  #1591) only for a car that still has that code, and the VIN's own answer only when it names no other code;
- its trade value is a finite positive number.

A submission that names a quote which fails any of these is refused (QuoteRefused, 409 at the route): the dealer was
shown a value, so it is never silently saved without one. A submission that names no quote (TransUnion had no value,
couldn't be reached, the car had no VIN, registration or mileage, or an older app) goes straight to cover without a
valuation, as the screen said (owner's decision on #331). Legacy `pending` cars stay open for cover as before.

Paid lookups: the same car asked again by the same person and dealership within the quote's life gets the lookup
already paid for (recent_quotes), and each person has an hourly cap on fresh lookups (charge_lookup).

The rewards point for a valued car is queued in the same transaction as the car (notify_outbox channel
"reward_award"), so a crash can't lose it, and awarding is idempotent per car (the ledger's `sub_id`).
"""
from __future__ import annotations

import asyncio
import contextlib
import math
import os
import time
import uuid
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException

from core import notify_outbox
from core.db import db
from core.util import now_utc
from core.vin import clean_vin
from services import tu_guide

QUOTE_HOURS = 24
UNCLEAR_MINUTES = 10  # as long as a loaded car's answer is reused on Refresh (market_values.TU_REUSE_S)
FUTURE_SKEW_S = 120
SOURCE = "transunion"
LOOKUPS_PER_HOUR = int(os.environ.get("TU_LOOKUPS_PER_HOUR", "40"))
# ponytail: per-process hourly cap; a shared counter if the backend runs more than one replica.
_lookups: dict[str, deque] = defaultdict(deque)


def mm_code_of(raw) -> Optional[str]:
    """A car's M&M code as TransUnion knows it, or None. TransUnion's codes are 8 digits; the catalogue stores some
    without their leading zeros (5020560 for 05020560), which TransUnion doesn't recognise (#1120, tested 15 Dec 2026).
    Six to eight digits only: every one of the catalogue's 53,999 codes is (measured 16 Dec 2026), and nothing longer is
    a code TransUnion could have meant."""
    s = str(raw or "").strip()
    return s.zfill(8) if s.isascii() and s.isdigit() and 6 <= len(s) <= 8 else None


def found_by(mm_used) -> str:
    """How TransUnion found the car a value is for, kept with a car's last good valuation (`tu_values_found_by`): by
    the car's M&M code, or by the VIN. A car valued before this was kept has no such field: unknown, never assumed."""
    return "mm_code" if mm_used else "vin"


def answers_its_code(row: dict) -> bool:
    """A reply asked by an M&M code (`mm_used`) is for that code only when TransUnion's own returned code is the same
    one: it values whatever it resolves, so a reply naming another code, or none, is not this car's value (#1120)."""
    return mm_code_of(row.get("mm_code")) == row.get("mm_used")


class QuoteRefused(Exception):
    """The quote the dealer accepted can't value this car. The message says why, for the dealer."""


def _plate(value) -> str:
    return "".join(str(value or "").split()).replace("-", "").upper()


def _at(value) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        d = datetime.fromisoformat(str(value))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def _valid_trade(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and v > 0


def _fresh(q: dict, now: datetime) -> bool:
    at = _at(q.get("timestamp"))
    return bool(at) and at <= now + timedelta(seconds=FUTURE_SKEW_S) and now - at <= timedelta(hours=QUOTE_HOURS)


def _disc_numbers(doc: dict) -> set[str]:
    """The car's registration numbers: the plate the dealer typed, and the disc's plate and register number when
    its disc was scanned."""
    from core.licence_disc_parser import _parse_license_disk_string
    out = {_plate(doc["license_number"])} if doc.get("license_number") else set()
    raw = doc.get("license_disk_data")
    if not (isinstance(raw, str) and "%" in raw):
        return out
    try:
        parsed = _parse_license_disk_string(raw) or {}
    except Exception:  # silent-ok: a disc string that can't be read adds no plates; the scan itself reports unreadable discs
        return out
    return out | {_plate(parsed.get(k)) for k in ("licenseNumber", "registerNumber", "registration") if parsed.get(k)}


def quote_problem(q: Optional[dict], doc: dict, user_id: str, now: Optional[datetime] = None) -> Optional[str]:
    """Why this quote can't value this car, or None when it can."""
    from routes.market_values import _extract_vin_from_submission
    now = now or datetime.now(timezone.utc)
    if not q or q.get("user_id") != user_id:
        return "it isn't your lookup"
    if q.get("dealership_id") != doc.get("dealership_id"):
        return "it was looked up for another dealership"
    if not _fresh(q, now):
        return "it is out of date"
    vin = clean_vin(_extract_vin_from_submission(doc) or "")
    if not vin or clean_vin(q.get("vin") or "") != vin:
        return "the VIN changed"
    if q.get("mileage") != doc.get("mileage"):
        return "the mileage changed"
    year = doc.get("year_of_production")
    if q.get("manufacture_year") and year and q["manufacture_year"] != year:
        return "the year changed"
    numbers = _disc_numbers(doc)
    if numbers and _plate(q.get("plate")) not in numbers:
        return "the registration changed"
    if q.get("mm_used") and q["mm_used"] != mm_code_of(doc.get("mm_code")):
        return "the vehicle changed"  # valued by an M&M code (#1120): only for a car with that code
    if q.get("mm_used") and not answers_its_code(q):
        return "TransUnion valued a different vehicle"  # asked by a code, answered for another or none
    picked, valued = mm_code_of(doc.get("mm_code")), mm_code_of(q.get("mm_code"))
    if picked and valued and picked != valued:
        return "TransUnion valued a different vehicle"  # the VIN was matched to another variant (#1591)
    if (q.get("condition") or "G") != "G" or q.get("guide_year") or q.get("guide_month"):
        return "it wasn't on the current guide"
    if not _valid_trade(q.get("trade")):
        return "TransUnion gave no trade value"
    return None


async def value(doc: dict, quote_id: Optional[str], user_id: str) -> dict:
    """The fields that value a new submission at once: the accepted TransUnion trade value, or none when no quote
    was named. Never pending. Raises QuoteRefused when a named quote can't value this car."""
    now = now_utc()
    q = None
    if quote_id:
        q = await db.tu_lookup_log.find_one({"id": str(quote_id)[:64]}, {"_id": 0})
        problem = quote_problem(q, doc, user_id)
        if not problem and tu_guide.older(q, (await tu_guide.in_use())["month"]):
            problem = "TransUnion has newer values"  # the guide month is for admins only (#1593)
        if problem:
            raise QuoteRefused(f"The TransUnion value you accepted can't be used for this car: {problem}. "
                               "Go back to the last step to look it up again.")
    trade = q.get("trade") if q else None
    fields = {"status": "priced", "priced_at": now, "price": trade, "price_notes": None, "price_source": SOURCE}
    fields["price_history"] = [{
        "id": str(uuid.uuid4()), "action": "transunion" if trade else "no_valuation", "previous_price": None,
        "new_price": trade, "comment": "TransUnion trade value" if trade else "No TransUnion trade value",
        "admin_id": None, "admin_name": "TransUnion", "at": now}]
    if q:
        fields.update({"tu_quote_id": q["id"], "tu_values_trade": trade, "tu_values_retail": q.get("retail"),
                       "tu_values_estimated": bool(q.get("estimated")),  # TransUnion's own estimated figures (#1013)
                       "tu_values_list_price": q.get("list_price"), "tu_values_mm_code": q.get("mm_code"),
                       "tu_values_adjusted": q.get("adjusted"),
                       "tu_values_guide": q.get("guide"),  # the guide month (#1593); None: a quote from before it was kept
                       "tu_values_result_code": q.get("result_code"),
                       "tu_values_fetched_at": (_at(q.get("timestamp")) or datetime.now(timezone.utc)).isoformat()})
        if "mm_used" in q:  # a quote from before the code was recorded (#1120) doesn't say: left unknown
            fields["tu_values_found_by"] = found_by(q["mm_used"])
            # Why it was asked by the code (market_values._vin_said); empty: by the VIN, or not kept with the quote (#1596).
            fields["tu_values_vin_match"] = {k: q[k] for k in ("vin_vehicle", "vin_missed") if q.get(k)}
            if trade:
                # The valuation set on the car (`price`) keeps how its own quote was found: a later refresh changes
                # tu_values_found_by but never the set valuation (#1182).
                fields["price_found_by"] = found_by(q["mm_used"])
    return fields


async def queue_reward(doc: dict) -> None:
    """Inside the car's transaction: its rewards point, durably (a valued car only, and only while the rewards module
    is on: #440)."""
    from core.config import rewards_enabled
    if doc.get("price") is not None and rewards_enabled():
        await notify_outbox.enqueue(f"reward:{doc['id']}", "reward_award", doc["id"], {})


async def _award(to, _payload: dict) -> bool:
    from core.config import rewards_enabled
    from routes.admin_submissions import award_reward_point_for_submission
    if not rewards_enabled():  # queued while on, switched off since: kept for when it is on again, never lost (#440)
        raise notify_outbox.Defer("the rewards module is switched off")
    sub = await db.submissions.find_one({"id": str(to)}, {"_id": 0})
    if sub and sub.get("price") is not None:
        await award_reward_point_for_submission(sub)  # idempotent per car
    return True


notify_outbox.SENDERS["reward_award"] = _award


def _answered(row: dict) -> bool:
    """A paid answer can be reused even when quote_problem still forbids accepting it as a price."""
    if _valid_trade(row.get("trade")):
        return True
    if row.get("source") != "tu-values-guide" or row.get("trade") is not None:
        return False
    code = str(row.get("result_code") or "").strip().upper()
    # Asked by an M&M code and no price: TransUnion's last word for that code (no car, no price, or another car's
    # figures, which are dropped: market_values), so it isn't paid for again within the quote's life (#1120).
    return code == "MSG039" or bool(row.get("mm_used")) or (bool(row.get("mm_code")) and code in ("", "MSG000"))


async def recent_quotes(canonical: dict) -> list[dict]:
    """Fresh answers for the same user, dealership and lookup inputs, including definite misses, newest first: the
    caller reuses the newest that fits the car's M&M code (#1120). A miss TransUnion left unclear counts for
    UNCLEAR_MINUTES: the last step of loading a car asks each time it is opened, and must not pay each time (#1592 review)."""
    # The filter still matches every original input. Only decision and response fields leave storage.
    fields = {"_id": 0, **dict.fromkeys((
        "id", "timestamp", "source", "dealership_id", "mm_code", "mm_used", "trade", "retail",
        "list_price", "result_code", "result_description", "make", "model", "derivative", "year", "fetched_at",
        "vin_vehicle", "vin_missed", "guide",
    ), 1)}
    rows = await db.tu_lookup_log.find(canonical, fields).sort("timestamp", -1).to_list(50)
    now = datetime.now(timezone.utc)
    unclear = now - timedelta(minutes=UNCLEAR_MINUTES)
    return sorted((r for r in rows if _fresh(r, now) and (
        _answered(r) or (r.get("source") == "tu-values-guide" and _at(r.get("timestamp")) > unclear))),
                  key=lambda r: _at(r.get("timestamp")), reverse=True)


_locks: dict[tuple, list] = {}  # key -> [lock, users]


@contextlib.asynccontextmanager
async def lookup_lock(user_id, dealership_id, payload):
    """One pre-submit lookup at a time per person, dealership and car (the request's own inputs, normalised as the
    lookup does), so a second identical request waits and then finds the first's quote (recent_quotes) instead of
    paying again. Per process; the reuse in recent_quotes still covers other servers. The M&M code is left out
    (#1120): every request for the VIN starts with the same paid VIN lookup, so requests naming any code, or none, wait
    their turn and then take the stored answer that fits their code.
    ponytail: per-process lock; a shared lock (advisory lock) if the backend runs more than one replica."""
    key = (user_id, dealership_id, clean_vin(getattr(payload, "vin", "") or ""),
           (getattr(payload, "reg", "") or "").strip().upper(), int(getattr(payload, "mileage", 0) or 0),
           # An omitted year may resolve to an explicit one, and an unknown condition to G.
           # Serialise variants, but recent_quotes still checks the exact resolved year and condition.
           getattr(payload, "guide_year", None), getattr(payload, "guide_month", None))
    entry = _locks.setdefault(key, [asyncio.Lock(), 0])
    entry[1] += 1
    try:
        async with entry[0]:
            yield
    finally:
        entry[1] -= 1
        if entry[1] <= 0:
            _locks.pop(key, None)


async def charge_lookup(user_id: Optional[str]) -> None:
    """One fresh (paid) lookup for this person, refused past LOOKUPS_PER_HOUR."""
    now = time.monotonic()
    seen = _lookups[str(user_id or "anonymous")]
    while seen and now - seen[0] > 3600:
        seen.popleft()
    if len(seen) >= LOOKUPS_PER_HOUR:
        raise HTTPException(429, "Too many TransUnion lookups in the last hour. Try again later.")
    seen.append(now)
