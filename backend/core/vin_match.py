"""Does the car the dealer picked match its VIN (#1044)? Make, model year and model, each only where the VIN or the
TransUnion lookup already made for it can tell. No answer is no warning: this never guesses, and never blocks a car.

* make: the maker code (core/vin.WMI_MAKES), but not for the codes that more than one badge shares.
* year: the year letter, for the makers known to write one. Most put it 10th, Ford's plants 11th. BMW, Mercedes-Benz,
  Toyota, Suzuki and Renault put something else there, so they get no verdict. A difference of one year is normal (built
  in one year, sold as the next year's model): the warning starts at YEAR_GAP (owner's decision, 14 December 2026).
* model: the vehicle code TransUnion answered with when asked by the VIN alone, in this person's fresh lookup for the
  dealership the car is for (the accepted quote itself, when there is one). A lookup asked by a vehicle code (#1120) only
  answers that code, so it counts only for what it records the VIN had been matched to (`vin_vehicle`, #1591); one of
  unknown origin gives no verdict. The lookup is never told which model was
  picked, so its answer is independent. Only lookups already paid for are read; this makes no supplier call. A failed or
  slow read gives no verdict and never stops a car.

Measured on the development server's 20 cars (14 December 2026): 13 gave a year, 11 of them the picked one and 2 one
year off; 15 gave a vehicle code, none of them another model.
"""
from __future__ import annotations

import asyncio
import re
from datetime import datetime, timezone
from typing import Optional

from core import business_events
from core.config import logger
from core.db import db
from core.util import now_utc
from core.vin import VIN_RE, WMI_MAKES, typed_vin, wmi_matches_make

YEAR_GAP = 2
BOUND_S = 3.0  # the model check's time limit: past it there is no model verdict, and the car goes on
_LETTERS = "ABCDEFGHJKLMNPRSTVWXY123456789"  # 1980 is A, 2001 is 1, 2010 is A again: 30 years round
# Where the year letter sits (its index), by maker code. Only makers whose VINs are known to carry one.
_YEAR_AT = {
    9: ("WVW", "WVG", "WV1", "WV2", "AAV", "WAU", "WA1", "WUA", "TRU",  # Volkswagen and Audi
        "KMH", "MAL", "TMA", "KNA", "KND", "KNE", "U5Y",                # Hyundai and Kia
        "JM1", "JM3", "JM6", "1C4", "1J4", "1J8",                        # Mazda, Jeep
        "LGW", "LVV", "LGX", "LC0",                                      # Chinese makers: their standard requires it
        "WP0", "WP1", "SAL", "SAJ", "YV1", "YV4"),                       # Porsche, Land Rover, Jaguar, Volvo
    10: ("AFA", "6FP", "WF0"),                                           # Ford: Silverton, Australia/Asia, Europe
}
_YEAR_INDEX = {code: at for at, codes in _YEAR_AT.items() for code in codes}
# Built for, or sold under, more than one badge: the maker code says nothing about the make (a Toyota built by Suzuki, a
# Mazda or Volkswagen bakkie built by Ford or Isuzu, GWM's and Chery's sister brands).
_SHARED = {"MA3", "TSM", "AFA", "MPA", "LGW", "LVV", "WDF"}


def vin_year(vin: str, near: int) -> Optional[int]:
    """The model year a VIN names, or None when it can't tell. Each letter stands for two years 30 apart: the one
    nearer to `near` (the year picked) is meant, so the choice never causes a warning by itself."""
    at = _YEAR_INDEX.get(vin[:3])
    i = _LETTERS.find(vin[at]) if at is not None else -1
    if i < 0:
        return None
    latest = datetime.now(timezone.utc).year + 1
    return min((y for y in (1980 + i, 2010 + i) if y <= latest), key=lambda y: abs(y - near))


def sure_year(vin: str) -> Optional[int]:
    """The year a VIN names when it can only mean one (#1499): a maker known to write it, and the letter's other year,
    30 away, either still to come or more than 35 years ago. None otherwise: the year is asked for, never guessed."""
    if not VIN_RE.match(vin or ""):
        return None
    now = datetime.now(timezone.utc).year
    late, early = vin_year(vin, now), vin_year(vin, 0)
    return late if late and (late == early or early < now - 35) else None


def _code(value) -> str:
    """A vehicle code without its leading zeros (the catalogue drops them, TransUnion keeps them); "" for none."""
    s = str(value or "").strip()
    return s.lstrip("0") if s.isdigit() else ""


def _squash(*parts) -> str:
    return re.sub(r"[^a-z0-9]", "", " ".join(str(p or "") for p in parts).lower())


def _typed_matches(model: str, spec: dict) -> bool:
    """A model typed in by hand against a catalogue car: one shared word is enough ("Golf 7" is "GOLF VII 1.4 TSI"),
    so a different way of writing the same model is never called a different car."""
    names = _squash(spec.get("model"), spec.get("derivative"))
    words = [_squash(model), *(_squash(w) for w in re.split(r"[\s/]+", model))]
    return any(len(w) >= 2 and not w.isdigit() and w in names for w in words)


def _brand(name: str) -> str:
    return name if len(name) <= 3 else name.title()


async def _vin_answer(vin: str, user_id: str, dealership_id, quote_id) -> Optional[str]:
    """The vehicle code TransUnion itself matched to this VIN, or None. Only a lookup that is this person's, for this
    dealership, still fresh (the quote's life) and asked by the VIN alone counts. One asked by a vehicle code (#1120) only
    answers that code, so it would make the model agree with itself; a row that doesn't say how it was asked (made before
    that was recorded) is of unknown origin and counts for nothing. With a quote accepted for the car, that quote is the
    one answer; otherwise the newest VIN-origin lookup decides, and a newer one that found no car is not skipped."""
    from services.tu_valuation import _fresh
    now = datetime.now(timezone.utc)
    fields = {"_id": 0, "id": 1, "mm_code": 1, "mm_used": 1, "vin_vehicle": 1, "timestamp": 1, "user_id": 1, "dealership_id": 1, "vin": 1}
    if quote_id:
        rows = [await db.tu_lookup_log.find_one({"id": str(quote_id)[:64]}, fields)]
    else:
        rows = await db.tu_lookup_log.find({"vin": vin, "user_id": user_id, "dealership_id": dealership_id}, fields).sort("timestamp", -1).to_list(10)
    for r in rows:
        if not r or r.get("user_id") != user_id or r.get("dealership_id") != dealership_id or r.get("vin") != vin or not _fresh(r, now):
            continue
        if r.get("mm_used"):  # asked by a code: the answer to that code, not the VIN's
            if quote_id:
                return (r.get("vin_vehicle") or {}).get("mm_code")  # what the VIN had been matched to, when another car (#1591)
            continue
        return r.get("mm_code") if "mm_used" in r and _code(r.get("mm_code")) else None
    return None


async def _looked_up(vin: str, user_id: str, dealership_id, year: int, quote_id=None) -> Optional[dict]:
    """The catalogue car TransUnion named for this VIN (`_vin_answer`), or None."""
    code = await _vin_answer(vin, user_id, dealership_id, quote_id)
    if not code:
        return None
    fields = {"_id": 0, "make": 1, "model": 1, "derivative": 1, "mm_code": 1}
    match = {"mm_code": {"$in": sorted({str(code).strip(), _code(code)})}}
    return await db.vehicle_specs.find_one({**match, "year_of_production": year}, fields) or await db.vehicle_specs.find_one(match, fields)


async def _model_car(vin: str, user_id: str, dealership_id, year: int, quote_id) -> Optional[dict]:
    """`_looked_up`, kept from ever stopping a car: this is a diagnostic. A failed or slow read (the lookup log, the
    catalogue) gives no model verdict and is logged without the VIN; the make and year findings stand."""
    try:
        return await asyncio.wait_for(_looked_up(vin, user_id, dealership_id, year, quote_id), BOUND_S)
    except Exception as e:  # silent-ok: logged, and the warning is optional by design
        logger.warning("vin_match: model check skipped (%s)", type(e).__name__)
        return None


async def problems(*, vin, make: str, model: str, year: int, user_id: str, dealership_id=None, quote_id=None,
                   manual: bool = False) -> list[dict]:
    """What the VIN says differently from what was picked: [{"field", "vin_says", "picked", "text"}], empty when all is
    well or nothing can be told. `text` is one plain sentence for the dealer. `dealership_id`: the dealership the car is
    for; `quote_id`: the TransUnion quote the dealer accepted for it, when there is one."""
    v = typed_vin(vin)
    if not VIN_RE.match(v):
        return []
    out = []

    def add(field: str, says, picked, text: str) -> None:
        out.append({"field": field, "vin_says": str(says), "picked": str(picked), "text": text})

    if v[:3] not in _SHARED and wmi_matches_make(v, make) is False:
        says = _brand((WMI_MAKES.get(v[:3]) or WMI_MAKES[v[:2]])[0])
        add("make", says, make, f"The VIN says {says}. You picked {make}.")
    says = vin_year(v, year)
    if says is not None and abs(says - year) >= YEAR_GAP:
        add("year", says, year, f"The VIN says {says}. You picked {year}.")
    spec = None if any(p["field"] == "make" for p in out) else await _model_car(v, user_id, dealership_id, year, quote_id)
    if spec:
        same = _typed_matches(model, spec) if manual else _squash(model) == _squash(spec.get("model"))
        if not same:
            says = " ".join(str(spec.get(k) or "").strip() for k in ("make", "derivative")).strip()
            add("model", says, model, f"TransUnion says this is a {says}. You picked {model}.")
    return out


async def note(doc: dict, skipped: bool, user_id: str, unchecked: bool = False) -> Optional[dict]:
    """For a car about to be saved: what its VIN says differently, kept on its record as `vin_mismatch` for staff, or
    None. `skipped`: the dealer saw the warning and carried on; False for an app too old to show it. `unchecked`: the
    app's last check couldn't answer, so it isn't known whether a warning would have shown (with `skipped`, the dealer
    had already carried on past one for the same car)."""
    found = await problems(vin=doc.get("vin"), make=doc.get("make_name") or "", model=doc.get("model_name") or "",
                           year=int(doc.get("year_of_production") or 0), user_id=user_id, dealership_id=doc.get("dealership_id"),
                           quote_id=doc.get("tu_quote_id"), manual=bool(doc.get("manual_entry")))
    if not found:
        return None
    doc["vin_mismatch"] = {"problems": [{k: p[k] for k in ("field", "vin_says", "picked")} for p in found],
                           "warning_skipped": bool(skipped), **({"check_unavailable": True} if unchecked else {}),
                           "by": user_id, "at": now_utc()}
    return doc["vin_mismatch"]


async def log(doc: dict) -> None:
    """The audit entry for `note`, in the transaction that saves the car."""
    seen = doc.get("vin_mismatch")
    if not seen:
        return
    what = "; ".join(f"{p['field']}: the VIN says {p['vin_says']}, picked {p['picked']}" for p in seen["problems"])
    if seen.get("check_unavailable"):
        how = ("The VIN doesn't match; the app's last check didn't answer, after the dealer had skipped a warning for "
               "this car" if seen["warning_skipped"] else
               "The VIN doesn't match (the app's last check didn't answer, so a warning may not have been shown)")
    else:
        how = "The dealer skipped the VIN warning" if seen["warning_skipped"] else "The VIN doesn't match (no warning was shown)"
    await business_events.emit("submission.vin_mismatch", f"{how} on {doc.get('reference') or doc['id']}: {what}", "submissions", doc["id"],
                               dealership_id=doc.get("dealership_id"), problems=seen["problems"],
                               warning_skipped=seen["warning_skipped"], check_unavailable=bool(seen.get("check_unavailable")))
