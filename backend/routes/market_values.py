"""TransUnion market values for a submission: fetching, refreshing and the raw Kredo lookup."""
from __future__ import annotations

import asyncio
import math
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from routes.kredo import MV_RETRY_AFTER_S, _ensure_market_values
from services.kredo_client import get_kredo_client, KredoAPIError

from core import vin_match
from core.auth import get_current_user
from core.car_fields import car_fields
from core.config import logger
from core.db import db
from core.tenancy import owns
from core.licence_disc_parser import _parse_license_disk_string
from core.util import now_utc
from core.value_estimate import GUIDE_INPUTS, guide_stale
from core.vin import VIN_RE, VIN_RULE, typed_vin, vin_unknown
from services import tu_valuation
from services.kredo_support import log_supplier_failure

router = APIRouter()

TU_DOWN = "TransUnion values are unavailable right now. Try again in a moment."
# A car's TransUnion lookup is paid per call (#553). An answer for the same inputs under 10 minutes old is reused, even
# on Refresh. A lookup claim older than 90 s (longer than the supplier's 60 s timeout) was left by a crash.
TU_REUSE_S = 600
TU_CLAIM_S = 90
# A notification only. The database claim and its fenced write remain authoritative across processes.
_lookup_finished: dict[str, asyncio.Event] = {}


@router.post("/submissions/{sub_id}/market-values/refresh")
async def refresh_market_values(sub_id: str, current: dict = Depends(get_current_user)):
    """Trigger a Kredo Vehicle Values fetch — but ONLY when we don't
    already hold a successful snapshot.

    Trade + retail values form part of this submission's valuation record
    and must not drift after the fact. So once
    `market_values.status == "ok"` this endpoint becomes a no-op and
    returns the cached snapshot with `locked: true`. Loading placeholders
    and previously-errored snapshots can still be retried.
    """
    # the fetch reads its own (#555); the car's details tell whether the snapshot is still for this car (#704)
    sub = await db.submissions.find_one({"id": sub_id}, car_fields("market_values", "mm_code", *GUIDE_INPUTS))
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if not await owns(current, sub):
        raise HTTPException(403, "Not authorized")
    existing = sub.get("market_values") or {}
    if isinstance(existing, dict) and existing.get("status") == "ok" and not guide_stale(sub, existing):
        return {"market_values": existing, "locked": True}
    # Through the same compare-and-set claim as opening the car (#704 review): a fetch already running is ridden on, not
    # paid for twice, and of a Refresh and an open at once only one calls the supplier. A manual Refresh skips the
    # failure back-off (background=True), as before; the record is no longer cleared first.
    mv = await _ensure_market_values(sub, background=True)
    return {"market_values": mv, "locked": False}


class TUValuesRequest(BaseModel):
    # Form 1 (preferred): resolve VIN/reg/mileage/year from a submission.
    submission_id: Optional[str] = None
    # Form 2 (alternative): caller supplies the fields directly.
    vin: Optional[str] = None
    reg: Optional[str] = None
    mileage: Optional[int] = None
    manufacture_year: Optional[int] = None
    # Common optional overrides.
    guide_year: Optional[int] = None
    guide_month: Optional[int] = None
    condition: Optional[str] = None  # "G" | "F" | "P"; defaults to "G"
    # Direct form: the car's M&M code, asked by only when TransUnion finds no car for the VIN (#1120).
    mm_code: Optional[str] = None
    # The car page's own lookup on opening (not a dealer's Refresh): never repeats an answer already stored (#553).
    auto: bool = False


def _parse_tu_price(raw: Any) -> Optional[float]:
    """Kredo returns prices as strings. A finite positive number is a price; '0' / '0.0' / '' / negative / infinite /
    non-numeric all mean 'unavailable' -> None."""
    if raw is None:
        return None
    s = str(raw).strip()
    if not s:
        return None
    try:
        v = float(s)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) and v > 0 else None


def _tu_prices(vv: dict) -> tuple[Optional[float], Optional[float], bool]:
    """TransUnion's trade and retail, and whether they are its own estimated figures. For some cars the normal prices
    come back "0" and the figures are in the Estimated fields of the same reply (#1013). Always one pair: a normal
    price is never shown beside an estimated one."""
    trade, retail = _parse_tu_price(vv.get("TradePrice")), _parse_tu_price(vv.get("RetailPrice"))
    if trade is not None or retail is not None:
        return trade, retail, False
    trade, retail = _parse_tu_price(vv.get("EstimatedTradePrice")), _parse_tu_price(vv.get("EstimatedRetailPrice"))
    return trade, retail, trade is not None or retail is not None


def _extract_reg_number_from_submission(sub: dict) -> Optional[str]:
    """Resolve a vehicle registration plate from a submission doc.
    Falls through four sources (first non-empty wins):
      1. license_disk_info.licenseNumber   (eNaTIS 'licence number' —
         the paper-disc ID; some scans put the plate here too)
      2. license_number                    (legacy top-level field)
      3. license_plate                     (alternate legacy field)
      4. license_disk_data raw blob        (SA licence-disc PDF-417
         string, parsed via `_parse_license_disk_string` which also
         powers POST /api/vehicles/license-disk/decode)
    Returns None if all four come up empty — Kredo rejects the TU
    values call with a 'Missing mandatory fields' upstream 400 in that
    case; the route should surface a specific user-facing message.
    """
    if not isinstance(sub, dict):
        return None
    info = sub.get("license_disk_info") or {}
    if isinstance(info, dict):
        v = (info.get("licenseNumber") or info.get("licenceNo")
             or info.get("registerNumber") or info.get("registration"))
        if isinstance(v, str) and v.strip():
            return v.strip()
    for key in ("license_number", "license_plate", "registration"):
        v = sub.get(key)
        if isinstance(v, str) and v.strip():
            return v.strip()
    raw = sub.get("license_disk_data")
    if isinstance(raw, str) and raw.strip() and "%" in raw:
        try:
            parsed = _parse_license_disk_string(raw)
            v = parsed.get("registerNumber") or parsed.get("registration")
            if isinstance(v, str) and v.strip():
                return v.strip()
        except Exception:
            logger.exception("tu_values_reg_parse_failed")
    return None


def _extract_vin_from_submission(sub: dict) -> Optional[str]:
    """Symmetrical VIN cascade: top-level `vin` -> scan-structured
    `license_disk_info.vin` -> parsed `license_disk_data` blob. Returns
    None if the sentinel `TBC` is all we have — the route treats both
    None and 'TBC' as 'no VIN available'.
    """
    if not isinstance(sub, dict):
        return None
    for v in (sub.get("vin"),
              (sub.get("license_disk_info") or {}).get("vin")
              if isinstance(sub.get("license_disk_info"), dict) else None):
        if isinstance(v, str) and v.strip() and v.strip().upper() != "TBC":
            return v.strip()
    raw = sub.get("license_disk_data")
    if isinstance(raw, str) and raw.strip() and "%" in raw:
        try:
            parsed = _parse_license_disk_string(raw)
            v = parsed.get("vin")
            if isinstance(v, str) and v.strip() and v.strip().upper() != "TBC":
                return v.strip()
        except Exception:
            logger.exception("tu_values_vin_parse_failed")
    return None


@router.post("/kredo/tu-values")
async def fetch_tu_values(
    payload: TUValuesRequest, request: Request, current: dict = Depends(get_current_user)
):
    """A pre-submit lookup (#331) runs one at a time per person, dealership and car, so two identical requests
    (two tabs, a double tap) can't both pay: the second finds the first's quote (services/tu_valuation). A car's
    lookup is claimed on its record (_tu_answer_or_claim), across servers, and the claim is let go here (#553)."""
    if payload.submission_id:
        token = uuid.uuid4().hex

        async def actor() -> dict:
            """The signed-in user as now, loaded as get_current_user loads them (session, account, acting dealership)."""
            return await get_current_user(request, request.headers.get("authorization"),
                                          request.headers.get("x-dealership-id"))

        finished = _lookup_finished[token] = asyncio.Event()
        try:
            reply = await _fetch_tu_values(payload, current, token, actor)
        finally:  # only this request's claim, if it took one
            try:
                await db.submissions.update_one({"id": payload.submission_id, "tu_values_claim.by": token},
                                                {"$unset": {"tu_values_claim": ""}})
            finally:
                _lookup_finished.pop(token, None)
                finished.set()
        # The estimate dealers see, from the car as it is after this answer (set, or None when TransUnion's value
        # stands), for a fresh or a reused answer alike: a screen shows it with the answer, without reading the car
        # again, a read that can start the market guide's own supplier fetch (#1126). One small projected read.
        from core.value_estimate import estimate
        from routes.submissions import _LIST_VALUE_FIELDS
        car = await db.submissions.find_one({"id": payload.submission_id}, {
            "_id": 0, **_LIST_VALUE_FIELDS, **dict.fromkeys((
                "make_name", "model_name", "derivative_name", "year_of_production", "mileage", "mm_code",
                "tu_values_trade", "tu_values_retail"), 1)})
        return {**reply, "value_estimate": estimate(car) if car else None}
    async with tu_valuation.lookup_lock(current.get("id"), current.get("dealership_id"), payload):
        return await _fetch_tu_values(payload, current)


def _age_s(iso: Optional[str]) -> float:
    try:
        return (datetime.now(timezone.utc) - datetime.fromisoformat(iso)).total_seconds()
    except (TypeError, ValueError):
        return float("inf")


def _stored_tu_reply(attempt: dict) -> dict:
    """A stored TransUnion answer (`tu_values_attempt`), in the lookup's reply shape, exactly as it came: its own
    prices (None when TransUnion gave none) and time, never the car's last good valuation. Reused, not paid for again."""
    return {**{k: attempt.get(k) for k in ("trade", "retail", "list_price", "mm_code", "result_code",
                                           "result_description")},
            # How it was asked, only when recorded (#1122): an older answer leaves it out, so it reads as unknown, not
            # as the VIN (#1182).
            **({"mm_used": attempt["mm_used"]} if "mm_used" in attempt else {}),
            "vin_vehicle": attempt.get("vin_vehicle"),
            "make": None, "model": None, "derivative": None, "year": None, "raw": None, "source": "kredo-tu-values",
            "fetched_at": attempt.get("at"), "last_attempt_at": attempt.get("at"), "key": attempt.get("key"),
            "quote_id": None, "dealership_id": None, "reused": True}


# A car's TransUnion state: all the lookup guard reads, never the whole car (#555's projections can't drop it).
# tu_values_attempt is the last answer, keyed by the inputs it was for; tu_values_trade/retail/... stay the last good
# valuation (an answer without a price never wipes them, CORE-17).
_TU_STATE = {"_id": 0, "id": 1, "tu_values_attempt": 1, "tu_values_failure": 1, "tu_values_claim": 1}
# The fields a finished lookup changes: a claim is taken only while they are as last read (_tu_answer_or_claim).
_TU_OUTCOME = ("tu_values_attempt.at", "tu_values_failure.at")
# What a lookup from a submission reads: access, and the inputs (the two extractors above, mileage and year) (#555).
_TU_FIELDS = {"_id": 0, **dict.fromkeys((
    "id", "dealership_id", "dealer_id", "vin", "license_disk_info", "license_number", "license_plate", "registration",
    "license_disk_data", "mileage", "year_of_production", "year", "year_registered", "mm_code"), 1)}


def _submission_inputs(sub: dict) -> tuple[str, str, int, int]:
    """A car's lookup inputs: VIN, plate, mileage and year of manufacture."""
    vin = _extract_vin_from_submission(sub) or ""
    reg = _extract_reg_number_from_submission(sub) or ""
    try:
        mileage = int(sub.get("mileage") or 0)
    except (TypeError, ValueError):
        mileage = 0
    try:
        manufacture_year = int(sub.get("year_of_production") or sub.get("year") or sub.get("year_registered") or 0)
    except (TypeError, ValueError):
        manufacture_year = 0
    return vin, reg, mileage, manufacture_year


def _tu_key(vin: str, reg: str, mileage: int, manufacture_year: int, condition: str, payload: TUValuesRequest) -> str:
    """The inputs of a lookup: a car's stored answer is reused only for the same ones (#553)."""
    return "|".join(map(str, (vin, reg, mileage, manufacture_year, condition, payload.guide_year, payload.guide_month)))


def _get_path(doc: dict, path: str) -> Any:
    for part in path.split("."):
        doc = doc.get(part) if isinstance(doc, dict) else None
    return doc


_mm_hint = tu_valuation.mm_code_of


def _vehicle_code(vv: dict) -> Optional[str]:
    """The M&M code TransUnion valued, or None when it found no car (MSG039). Empty sentinels (None, "", [], 0, "0")
    are no code: `str([])` was once stored as "[]"."""
    raw = vv.get("VehicleCode")
    if raw in (None, "", 0, "0") or (isinstance(raw, (list, tuple, dict)) and not raw):
        return None
    return str(raw).strip() or None


def _vin_missed(answer: dict) -> bool:
    """TransUnion confirmed it found no car (MSG039, from either reply shape: _read_answer) and gave no price. Only
    this sends a lookup on to the car's M&M code (#1120): a reply missing its code, or an empty one, never does."""
    return (str(answer.get("result_code") or "").upper() == "MSG039"
            and answer.get("trade") is None and answer.get("retail") is None)


def _not_its_car(answer: dict, code: Optional[str]) -> bool:
    """A VIN's answer that isn't for the car picked (`code`): TransUnion found no car (#1120), or it named another code
    and so gave another variant's figures (#1591: a 190 kW diesel valued as the 250 kW petrol). Then the car's own code is
    asked. A priced reply that names no code can't be compared, so it keeps what the VIN gave."""
    found = tu_valuation.mm_code_of(answer.get("mm_code"))
    return bool(code) and (_vin_missed(answer) or (found is not None and found != code))


def _misfits(answer: dict, hint: Optional[str]) -> bool:
    """An earlier answer that doesn't stand for a car with this M&M code (#1120), so it is asked again, not reused: an
    answer by a code fits only a car with exactly that code (not another, and not none: the code was removed), and a
    VIN that found no car, or another variant, fits a car with a code only once asked by it (_not_its_car). A price by a
    code that TransUnion's own returned code doesn't confirm fits no car (such a price is never stored: _for_its_code;
    this guards older rows)."""
    used = answer.get("mm_used")
    if not used:
        return _not_its_car(answer, hint)
    priced = any(answer.get(k) is not None for k in ("trade", "retail", "list_price"))
    return used != hint or (priced and not tu_valuation.answers_its_code(answer))


def _for_its_code(got: dict, code: str, ref: Optional[str]) -> tuple[dict, bool]:
    """(the reply to keep, whether TransUnion confirmed the code) for a reply asked by `code`. TransUnion values the
    vehicle it resolves, so the reply counts only when its own returned code, normalised, is the code asked. Another
    code, or none, is another car's figures or unverifiable: its prices and code are dropped, so nothing is shown,
    stored or accepted as this car's value, and the answer is kept as "no price" so it isn't paid for again (#1120)."""
    if tu_valuation.answers_its_code({**got, "mm_used": code}):
        return got, True
    if got["mm_code"] or any(got[k] is not None for k in ("trade", "retail", "list_price")):
        log_supplier_failure("tu_values_other_code", 0, ref)  # bounded: no figures, no codes
    return {**got, "trade": None, "retail": None, "estimated": False, "list_price": None, "mm_code": None}, False


async def _named(mm_code: Optional[str], year: Optional[int]) -> dict:
    """The catalogue's make, model, derivative and year for a code TransUnion returned; None for what it doesn't hold.
    One M&M code is listed for several model years (#654: a 2019 Polo was named 2018 from the first row): the row for the
    car's own year names it, year included; without one, the code's names only, no year. The catalogue keeps some codes
    without their leading zeros. Naming is a help: a failed read never breaks a lookup."""
    names = dict.fromkeys(("make", "model", "derivative", "year"))
    if not mm_code:
        return names
    match = {"mm_code": {"$in": sorted({mm_code, mm_code.lstrip("0")})}}
    fields = {"_id": 0, "make": 1, "model": 1, "derivative": 1}
    try:
        spec = await db.vehicle_specs.find_one({**match, "year_of_production": year}, fields) if year else None
        if spec:
            names["year"] = year
        else:
            spec = await db.vehicle_specs.find_one(match, fields)
        names.update({k: (spec or {}).get(k) or None for k in ("make", "model", "derivative")})
    except Exception:
        logger.exception("vehicle_specs enrichment failed mm=%s", mm_code)
    return names


async def _vin_vehicle(answer: dict, code: str, year: Optional[int]) -> Optional[dict]:
    """The other variant TransUnion matched the VIN to, as {mm_code, name}, for telling the dealer (#1591); None when it
    found no car or this one. `answer`: the VIN's own, or an earlier one by a code, which carries what the VIN had said."""
    found = (answer.get("vin_vehicle") or {}).get("mm_code") if answer.get("mm_used") else answer.get("mm_code")
    found = tu_valuation.mm_code_of(found)
    if not found or found == code:
        return None
    names = await _named(found, year)
    return {"mm_code": found, "name": names["derivative"] or names["model"]}


def _read_answer(data: dict, vv: dict) -> dict:
    """One TransUnion reply's figures. MSG039 ("no vehicle code linked to the input provided") comes in two shapes:
    at `VehicleValueInfo.VehicleValue.ResultCode`, or, when the catalogue layer refuses the VIN and plate (an older BMW
    E60, WBACV62080LN45065), with `VehicleValueInfo` an empty list and the code at
    `VehicleCodeAndDescptionInfo.VehicleCodeAndDescription.ResultCode`. Both are read, so the audit log, the
    `result_code` field and the fallback by code (_vin_missed) see the same answer."""
    def text(src: dict, k: str) -> Optional[str]:
        v = src.get(k)
        return v.strip() if isinstance(v, str) and v.strip() else None

    trade, retail, estimated = _tu_prices(vv)
    vcd = (data.get("VehicleCodeAndDescptionInfo") or {}).get("VehicleCodeAndDescription") or {}
    # New-vehicle list price: a reference when TransUnion knows the car but hasn't published trade or retail yet.
    # Kredo keys it `NewListPrice`; `ListPrice` is a legacy key kept as a fallback. "0" / "" / None are no price.
    list_price = _parse_tu_price(vv.get("NewListPrice"))
    if list_price is None:
        list_price = _parse_tu_price(vv.get("ListPrice"))
    return {"trade": trade, "retail": retail, "estimated": estimated, "list_price": list_price,
            "mm_code": _vehicle_code(vv),
            "result_code": text(vv, "ResultCode") or text(vcd, "ResultCode"),
            "result_description": text(vv, "ResultCodeDescription") or text(vcd, "ResultCodeDescription")}


def _stored_tu_answer(state: dict, key: str, auto: bool, failed_meanwhile: bool,
                      hint: Optional[str] = None) -> Optional[dict]:
    """The stored answer to reuse instead of a paid lookup, or None to look up. Raises TU_DOWN for a failure that
    must not be retried yet. Only an answer for the same inputs (VIN, plate, mileage, year, condition) is reused, and
    not one that doesn't stand for the car's M&M code (_misfits)."""
    attempt = state.get("tu_values_attempt") or {}
    # TransUnion already answered these inputs (a price, or none such as "not in the catalogue"): opening the car never
    # asks again; a Refresh asks again only after TU_REUSE_S.
    if (attempt.get("at") and attempt.get("key") == key and not _misfits(attempt, hint)
            and (auto or _age_s(attempt["at"]) < TU_REUSE_S)):
        return _stored_tu_reply(attempt)
    if failed_meanwhile:  # the lookup this request waited for failed: not paid for twice
        raise HTTPException(502, TU_DOWN)
    failure = state.get("tu_values_failure") or {}
    if auto and failure.get("key") == key:
        # After a failure, opening the car asks again only after a wait that grows with each failure in a row; past
        # the last step only a Refresh does.
        n = int(failure.get("count") or 1)
        if n > len(MV_RETRY_AFTER_S) or _age_s(failure.get("at")) < MV_RETRY_AFTER_S[n - 1]:
            raise HTTPException(502, TU_DOWN)
    return None


async def _tu_answer_or_claim(sub_id: str, key: str, auto: bool, token: str,
                              hint: Optional[str] = None) -> tuple[Optional[dict], dict]:
    """(a stored answer, None) or (None, the state claimed under) once this request holds the car's lookup claim.
    The claim is an update with a condition, as in routes/cartrust.py: no live claim, and the outcome fields still as
    just read. A lookup that finished between the read and the claim changed them, so this request reads again and
    reuses that answer instead of paying again. Of two opens at once one pays and the other waits for its answer."""
    first_failure = ...  # the failure on record when this request arrived
    for attempt in range(TU_CLAIM_S):
        state = await db.submissions.find_one({"id": sub_id}, _TU_STATE) or {}
        failure_at = _get_path(state, "tu_values_failure.at")
        if first_failure is ...:
            first_failure = failure_at
        stored = _stored_tu_answer(state, key, auto, failure_at != first_failure, hint)
        if stored:
            return stored, state
        stale = (datetime.now(timezone.utc) - timedelta(seconds=TU_CLAIM_S)).isoformat()
        holder = _get_path(state, "tu_values_claim.by")
        claimed = _get_path(state, "tu_values_claim.at")
        if isinstance(holder, str) and isinstance(claimed, str) and claimed >= stale:
            # A live claim cannot match the conditional write. Wait for the local owner, falling
            # back to a bounded poll for another server, then always re-read and recheck access.
            finished = _lookup_finished.get(holder)
            if finished is None:
                await asyncio.sleep(1)
            else:
                try:
                    await asyncio.wait_for(finished.wait(), timeout=1)
                except asyncio.TimeoutError:
                    continue
            continue
        claim = await db.submissions.update_one(
            {"id": sub_id, **{f: _get_path(state, f) for f in _TU_OUTCOME},  # None matches a missing field too
             "$or": [{"tu_values_claim": {"$exists": False}}, {"tu_values_claim.at": {"$lt": stale}}]},
            {"$set": {"tu_values_claim": {"by": token, "at": now_utc()}}})
        if claim.matched_count:
            return None, state
        # One immediate re-read after losing the race joins the winner or finds its committed answer.
        if attempt:
            await asyncio.sleep(1)
    raise HTTPException(503, "TransUnion values are still being looked up. Try again in a moment.")


async def _tu_failed(sub_id: Optional[str], state: dict, key: str, token: Optional[str],
                     mm_used: Optional[str] = None) -> HTTPException:
    """Record a failed lookup on the car (for the back-off above), only while this request still holds the claim, and
    let the claim go; return the plain error to raise. `mm_used`: the M&M code the failed call asked by, None for the
    VIN (the admin's lookup history, #1182)."""
    if sub_id:
        prev = state.get("tu_values_failure") or {}
        count = int(prev.get("count") or 0) + 1 if prev.get("key") == key else 1
        await db.submissions.update_one(
            {"id": sub_id, "tu_values_claim.by": token},
            {"$set": {"tu_values_failure": {"at": now_utc(), "key": key, "count": count, "mm_used": mm_used}},
             "$unset": {"tu_values_claim": ""}})
    return HTTPException(status_code=502, detail=TU_DOWN)


def _attempt_fields(key: str, at: str, got: dict, mm_used: Optional[str], vin_vehicle: Optional[dict] = None) -> dict:
    """A car's fields for one TransUnion answer exactly as it came, keyed by its inputs: reused rather than paid for
    again (#553), and never mixed with an earlier answer's prices. `mm_used`: asked by the car's M&M code (#1120);
    `vin_vehicle`: the other variant the VIN had been matched to (#1591)."""
    return {
        "tu_values_result_code": got["result_code"],
        "tu_values_result_description": got["result_description"],
        "tu_values_last_attempt_at": at,
        "tu_values_attempt": {"key": key, "at": at, "mm_used": mm_used, **{k: got[k] for k in (
            "trade", "retail", "list_price", "mm_code", "result_code", "estimated", "result_description")},
            **({"vin_vehicle": vin_vehicle} if vin_vehicle else {})},
    }


async def _lost_the_car(sub_id: str, car_code) -> HTTPException:
    """Why a lookup may not go on to its second paid call: the car's M&M code changed (409), or another request took
    over its claim (503). Nothing more is paid either way."""
    edited = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "mm_code": 1}) or {}
    if edited.get("mm_code") != car_code:
        return HTTPException(409, "This car's details changed just now. Try again.")
    return HTTPException(503, "TransUnion values are still being looked up. Try again in a moment.")


async def _fetch_tu_values(payload: TUValuesRequest, current: dict, claim_token: Optional[str] = None,
                           reload_actor: Optional[Callable[[], Awaitable[dict]]] = None):
    """Fetch TransUnion trade + retail values via Kredo's TU Values
    passthrough. Preferred form:
        { "submission_id": "<uuid>" }
    which resolves VIN / reg / mileage / manufacture_year from the
    submission doc. The alternative direct form is also accepted:
        { "vin": "...", "reg": "...", "mileage": 123, "manufacture_year": 2023 }
    Both forms cache the result on the submission (if submission_id was
    supplied) under `tu_values_trade`, `tu_values_retail`,
    `tu_values_raw`, `tu_values_fetched_at`, overwriting on each
    successful call. Error path (timeouts, 4xx/5xx from Kredo, non-zero
    `code` in envelope) -> HTTP 502 with a plain message; only bounded metadata is logged.
    """
    sub = None
    if payload.submission_id:
        sub = await db.submissions.find_one({"id": payload.submission_id}, _TU_FIELDS)
        if not sub:
            raise HTTPException(404, "Valuation not found")
        if not await owns(current, sub):
            raise HTTPException(403, "Not authorized")

    hint = _mm_hint(sub.get("mm_code") if sub is not None else payload.mm_code)
    if sub is not None:
        vin, reg, mileage, manufacture_year = _submission_inputs(sub)
    else:
        vin = typed_vin(payload.vin)  # never upper-cased before the check below (#456)
        reg = (payload.reg or "").strip().upper()
        mileage = int(payload.mileage or 0)
        manufacture_year = int(payload.manufacture_year or 0)
        # The app asks for the year (#1499). One sent without it, by an older version, is looked up only when the VIN
        # can mean one year: a digit in the 7th place says nothing about the year of a car built outside North America.
        manufacture_year = manufacture_year or vin_match.sure_year(vin) or 0

    if vin_unknown(vin):
        raise HTTPException(400, "TransUnion needs the VIN: scan the licence disc or type it in.")
    vin = typed_vin(vin)
    if not VIN_RE.match(vin):  # a malformed VIN is never sent for a paid lookup (#456)
        raise HTTPException(400, VIN_RULE)
    if not reg:
        raise HTTPException(400, "TransUnion needs the registration number: scan the licence disc or type it in.")

    condition = (payload.condition or "G").strip().upper() or "G"
    if condition not in ("G", "F", "P"):
        condition = "G"

    if sub is None:
        # A pre-submit lookup (#331): the same car asked again by the same person and dealership, within the quote's
        # life, gets the lookup already paid for; and each person has an hourly cap on fresh (paid) lookups.
        canonical = {"user_id": current.get("id"), "dealership_id": current.get("dealership_id"), "vin": vin,
                     "plate": reg, "mileage": mileage, "manufacture_year": manufacture_year, "condition": condition,
                     "guide_year": payload.guide_year, "guide_month": payload.guide_month}
        # Inside the lookup lock (fetch_tu_values), so of two requests for the same VIN, whatever code each names, the
        # second sees the first's answers here: the newest that fits its code is reused; one showing the VIN finds no
        # car sends it straight to the code (#1120).
        quotes = await tu_valuation.recent_quotes(canonical)
        reused = next((q for q in quotes if not _misfits(q, hint)), None)
        if reused:
            return {**{k: reused.get(k) for k in ("trade", "retail", "list_price", "mm_code", "result_code",
                                                   "result_description", "make", "model", "derivative", "year")},
                    **({"mm_used": reused["mm_used"]} if "mm_used" in reused else {}),  # unknown when not recorded
                    "vin_vehicle": reused.get("vin_vehicle"),
                    "raw": None, "source": "kredo-tu-values", "fetched_at": reused.get("fetched_at"),
                    "quote_id": reused["id"], "dealership_id": reused.get("dealership_id"), "reused": True}
        earlier = next((q for q in quotes if q.get("mm_used") or _not_its_car(q, hint)), None)
    key = _tu_key(vin, reg, mileage, manufacture_year, condition, payload)
    state: dict = {}
    car_code = None  # the car's M&M code as stored when its lookup was claimed: the answer is saved only while unchanged
    if sub is not None:
        stored, state = await _tu_answer_or_claim(payload.submission_id, key, payload.auto, claim_token, hint)
        earlier = state.get("tu_values_attempt") if _get_path(state, "tu_values_attempt.key") == key else None
        # The user and the car as they are now (a wait for another lookup can outlast a change of either): a stored
        # answer is handed out, and a new one paid for, only while the car is still this user's to look up and still
        # has the inputs it is keyed by; otherwise nothing is returned or sent (a claim is let go by the caller).
        actor = await reload_actor() if reload_actor else current
        now = await db.submissions.find_one({"id": payload.submission_id}, _TU_FIELDS)
        if not now or not await owns(actor, now):
            raise HTTPException(403, "Not authorized")
        v2, r2, m2, y2 = _submission_inputs(now)
        # The M&M code too: the key leaves it out, and an answer for code A must not be handed out, or paid for, for a
        # car edited to code B while this request waited (#1120).
        if _tu_key(typed_vin(v2), r2, m2, y2, condition, payload) != key or _mm_hint(now.get("mm_code")) != hint:
            raise HTTPException(409, "This car's details changed just now. Try again.")
        car_code = now.get("mm_code")
        if stored:
            return stored
    if not manufacture_year:  # never a paid lookup with a year that was guessed, or with none
        raise HTTPException(400, "TransUnion needs the car's year of production. Enter it, then look the car up again.")
    kredo = get_kredo_client()

    async def ask(mm: Optional[str]) -> tuple[dict, dict]:
        """One paid lookup: (the answer's data, its VehicleValue). `mm`: ask by this M&M code."""
        await tu_valuation.charge_lookup(current.get("id"))  # every fresh (paid) lookup, the detail refresh too
        try:
            envelope = await kredo.tu_values(vin_number=vin, reg_number=reg, mileage=mileage,
                                             manufacture_year=manufacture_year, condition=condition,
                                             guide_year=payload.guide_year, guide_month=payload.guide_month,
                                             mm_code=mm)
        # Dealers call this: the reply never carries the supplier's text; the log keeps only bounded metadata (#511).
        except KredoAPIError as e:
            log_supplier_failure("tu_values", e.upstream_status, payload.submission_id)
            raise await _tu_failed(payload.submission_id, state, key, claim_token, mm) from None
        except Exception:
            log_supplier_failure("tu_values_unexpected", 0, payload.submission_id)
            raise await _tu_failed(payload.submission_id, state, key, claim_token, mm) from None
        upstream_code = envelope.get("code")
        if upstream_code not in (0, "0"):
            log_supplier_failure("tu_values_refused", upstream_code, payload.submission_id)
            raise await _tu_failed(payload.submission_id, state, key, claim_token, mm)
        data = envelope.get("data") or {}
        return data, ((data.get("VehicleValueInfo") or {}).get("VehicleValue")) or {}

    async def log_quote(answer: dict, used: Optional[str], vin_vehicle: Optional[dict] = None) -> tuple[str, dict]:
        """Record one paid answer of a direct-form lookup in the quote log; its id and the names it was logged with.
        `used`: the M&M code it was asked by (the quote then values that code only, #1120), None for the VIN's own
        answer. `vin_vehicle`: the other variant the VIN had been matched to (#1591)."""
        names = await _named(answer["mm_code"], manufacture_year)
        try:
            dealer_info = (current.get("dealer_info") or {})
            user_name = (
                current.get("name")
                or (
                    f"{dealer_info.get('first_name','').strip()} "
                    f"{dealer_info.get('last_name','').strip()}"
                ).strip()
                or current.get("email")
                or None
            )
            row = {
                "id": str(uuid.uuid4()),
                "user_id": current.get("id"),
                "user_email": current.get("email"),
                "user_name": user_name,
                "dealership_id": current.get("dealership_id"),
                "vin": vin,
                "plate": reg,
                # The lookup's canonical inputs: a submission's quote must match them (services/tu_valuation.py, #331).
                "mileage": mileage,
                "manufacture_year": manufacture_year,
                "condition": condition,
                "guide_year": payload.guide_year,
                "guide_month": payload.guide_month,
                "fetched_at": now_utc(),
                "timestamp": datetime.now(timezone.utc),
                **{k: answer[k] for k in ("result_code", "result_description", "mm_code", "trade", "retail",
                                          "list_price", "estimated")},
                **names,
                "mm_used": used,
                **({"vin_vehicle": vin_vehicle} if vin_vehicle else {}),
                "source": "tu-values-guide",
            }
            await db.tu_lookup_log.insert_one(row)
            return row["id"], names
        except Exception as e:
            # No recorded quote, no value shown: the dealer would accept a value the submission can't carry (#331).
            logger.error("tu_lookup_log write failed (%s): the lookup is refused rather than shown", type(e).__name__)
            raise HTTPException(503, "Couldn't record the TransUnion lookup just now. Try again in a moment.") from None

    # By the VIN first: TransUnion's own match, which nobody's pick has influenced. It is asked once more by the car's M&M
    # code only when the VIN found no car (#1120) or another variant (#1591: _not_its_car): sent with the VIN, the code
    # overrides the VIN's match (tested 15 Dec 2026), so it is never sent when the VIN gives the car picked. A VIN already
    # answered for these inputs goes straight to the code: one call, not two. Only a confirmed MSG039 with no price counts
    # as "no car" (_vin_missed): a priced reply without its code, or an empty reply, keeps what the VIN gave.
    mm_used = hint if hint and earlier and (earlier.get("mm_used") or _not_its_car(earlier, hint)) else None
    vin_vehicle = await _vin_vehicle(earlier, hint, manufacture_year) if mm_used else None
    data, vv = await ask(mm_used)
    got = _read_answer(data, vv)
    if hint and not mm_used and _not_its_car(got, hint):
        vin_vehicle = await _vin_vehicle(got, hint, manufacture_year)
        # The VIN's own answer is kept before the code is paid for, so a failed or abandoned second call never makes a
        # retry pay for the VIN again: the retry goes straight to the code.
        if sub is None:
            await log_quote(got, None)  # also what a request without a code (manual entry) reuses
        else:
            # The same write confirms this request still holds the car's claim and the car still has the code it is
            # about to pay for (the VIN call took time): otherwise nothing more is paid.
            # Another variant's figures are never kept on this car, not even until the second answer.
            kept = {**got, "trade": None, "retail": None, "estimated": False, "list_price": None}
            held = await db.submissions.update_one(
                {"id": payload.submission_id, "tu_values_claim.by": claim_token, "mm_code": car_code},
                {"$set": _attempt_fields(key, now_utc(), kept, None)})
            if not held.matched_count:
                raise await _lost_the_car(payload.submission_id, car_code)
        mm_used = hint
        data, vv = await ask(hint)
        got = _read_answer(data, vv)
    if mm_used:
        got, confirmed = _for_its_code(got, mm_used, payload.submission_id)
        if not confirmed:
            data = None  # another car's figures: not handed to the screen either
    trade, retail, estimated, list_price = got["trade"], got["retail"], got["estimated"], got["list_price"]
    mm_code, result_code, result_description = got["mm_code"], got["result_code"], got["result_description"]

    # One timestamp format everywhere (ISO with +00:00), so stored dates compare correctly as text (CORE-20).
    fetched_at = now_utc()

    if sub is not None and payload.submission_id:
        attempt = _attempt_fields(key, fetched_at, got, mm_used, vin_vehicle)
        if any(v is not None for v in (trade, retail, list_price)):
            # Only a lookup that returned values replaces the stored ones; an empty or failed refresh no
            # longer wipes a good valuation (CORE-17). Every change is on the audit trail.
            attempt.update({
                "tu_values_trade": trade,
                "tu_values_retail": retail,
                "tu_values_estimated": estimated,  # with the figures it describes: an answer without a price keeps both
                "tu_values_list_price": list_price,
                "tu_values_mm_code": mm_code,
                "tu_values_found_by": tu_valuation.found_by(mm_used),  # the admin card's "Found by" (#1120)
                "tu_values_raw": data,
                "tu_values_fetched_at": fetched_at,
                "tu_values_valued_key": key,  # the inputs the last good valuation was for (#571: "Previous details")
            })
        # Written only while this request still holds the car's claim (a claim left 90 s is taken over), and the claim
        # let go in the same write, so a late lookup never overwrites a newer one; and only while the car still has the
        # M&M code it was asked for (an edit during the supplier call, #1120: None matches a code that is still unset).
        saved = await db.submissions.update_one(
            {"id": payload.submission_id, "tu_values_claim.by": claim_token, "mm_code": car_code},
            {"$set": attempt, "$unset": {"tu_values_failure": "", "tu_values_claim": ""}})
        if not saved.matched_count:
            edited = await db.submissions.find_one({"id": payload.submission_id}, {"_id": 0, "mm_code": 1}) or {}
            if edited.get("mm_code") != car_code:  # this answer is for the car's old code: not handed out as its value
                raise HTTPException(409, "This car's details changed just now. Try again.")

    # The direct form (the home screen's lookup, and the loading screen before a car is submitted) is logged as a quote,
    # and submitting with it values the car at this trade value (#331). A car's own lookup is kept on the car instead.
    # Either way the reply names the vehicle TransUnion valued, from the catalogue ("This VIN resolves to: ...").
    if sub is None:
        quote_id, names = await log_quote(got, mm_used, vin_vehicle)
    else:
        quote_id, names = None, await _named(mm_code, manufacture_year)

    return {
        "trade": trade,
        "retail": retail,
        "list_price": list_price,
        "mm_code": mm_code,
        "mm_used": mm_used,  # the M&M code this answer was asked by, or None: by the VIN (#1120)
        "result_code": result_code,
        "result_description": result_description,
        "vin_vehicle": vin_vehicle,  # the other variant TransUnion matched the VIN to, or None (#1591)
        **names,
        "raw": data,
        "source": "kredo-tu-values",
        "fetched_at": fetched_at,
        "last_attempt_at": fetched_at,
        "key": key if sub is not None else None,  # the inputs it was for (the car page compares them, #571)
        "quote_id": quote_id,
        "dealership_id": current.get("dealership_id") if quote_id else None,  # the quote's dealership (#331)
    }
