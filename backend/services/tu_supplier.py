"""Where a TransUnion value comes from: the only module of the lookup that knows who is asked and how they answer.

Today Kredo passes the request on to TransUnion. TradeAPP moves to TransUnion directly in 2027 (owner, 28 December 2026):
that replaces the inside of `ask` (and `_read`, if the reply differs) and nothing else. Every rule stays where it is and
never sees the supplier: which variant is valued (routes/market_values.py, #1120, #1591), which month's guide
(services/tu_guide.py, #1593), what is reused, accepted and capped (services/tu_valuation.py), and one payer per car.

What those rules rely on, so a new supplier's `ask` must keep it:
- asked with `mm_code`, the figures are for that code; `mm_code` in the answer is always the code TransUnion itself
  says it valued, never an echo of the request (another variant's price is recognised by it);
- a VIN TransUnion has no car for answers `result_code` "MSG039" with no figures;
- a guide that isn't out yet answers with no figures (None), never an error and never another month's;
- a price that isn't there is None, never 0;
- `trade` and `retail` are the guide's own; `adjusted` is the same pair adjusted for the car's mileage and condition
  (or None). Only admins ever see the second (#1595);
- anything else that goes wrong raises SupplierFailed, already logged without the supplier's own words (#511).
"""
from __future__ import annotations

import math
from typing import Any, Optional

from services.kredo_client import KredoAPIError, get_kredo_client
from services.kredo_support import log_supplier_failure


class SupplierFailed(Exception):
    """No answer. Carries nothing from the supplier: dealers call this."""


async def ask(*, vin: str, reg: str, mileage: int, year: int, condition: str, guide: str, mm_code: Optional[str],
              ref: Optional[str] = None) -> tuple[dict, dict]:
    """One paid lookup: (the reply's data as it came, kept on the car for the admin; its figures). `guide`: the month,
    "2027-01". `mm_code`: value this M&M code, not the VIN's own match. `ref`: our car id, for the log."""
    guide_year, guide_month = guide.split("-")
    try:
        envelope = await get_kredo_client().tu_values(
            vin_number=vin, reg_number=reg, mileage=mileage, manufacture_year=year, condition=condition,
            guide_year=int(guide_year), guide_month=int(guide_month), mm_code=mm_code)
    except KredoAPIError as e:
        log_supplier_failure("tu_values", e.upstream_status, ref)
        raise SupplierFailed from None
    except Exception:
        log_supplier_failure("tu_values_unexpected", 0, ref)
        raise SupplierFailed from None
    if envelope.get("code") not in (0, "0"):
        log_supplier_failure("tu_values_refused", envelope.get("code"), ref)
        raise SupplierFailed
    data = envelope.get("data") or {}
    return data, _read(data)


def _price(raw: Any) -> Optional[float]:
    """Prices come as strings. A finite positive number is a price; '0' / '0.0' / '' / negative / infinite /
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


def _prices(vv: dict) -> tuple[Optional[float], Optional[float], bool]:
    """TransUnion's trade and retail, and whether they are its own estimated figures. For some cars the normal prices
    come back "0" and the figures are in the Estimated fields of the same reply (#1013). Always one pair: a normal
    price is never shown beside an estimated one."""
    trade, retail = _price(vv.get("TradePrice")), _price(vv.get("RetailPrice"))
    if trade is not None or retail is not None:
        return trade, retail, False
    trade, retail = _price(vv.get("EstimatedTradePrice")), _price(vv.get("EstimatedRetailPrice"))
    return trade, retail, trade is not None or retail is not None


def _adjusted(vv: dict, estimated: bool) -> Optional[dict]:
    """The same pair as TransUnion adjusts it for the car's mileage and condition, or None."""
    kind = "AdjustedEstimated" if estimated else "Adjusted"
    trade, retail = _price(vv.get(f"{kind}TradePrice")), _price(vv.get(f"{kind}RetailPrice"))
    return {"trade": trade, "retail": retail} if trade is not None or retail is not None else None


def kept_adjusted(car: dict) -> Optional[dict]:
    """The adjusted prices of a car looked up before they were kept on their own, read from the whole answer kept on it,
    and only when that is the answer its trade and retail are from."""
    raw = car.get("tu_values_raw")
    got = _read(raw) if isinstance(raw, dict) else None
    same = got and (got["trade"], got["retail"]) == (car.get("tu_values_trade"), car.get("tu_values_retail"))
    return got["adjusted"] if same else None


def _vehicle_code(vv: dict) -> Optional[str]:
    """The M&M code TransUnion valued, or None when it found no car (MSG039). Empty sentinels (None, "", [], 0, "0")
    are no code: `str([])` was once stored as "[]"."""
    raw = vv.get("VehicleCode")
    if raw in (None, "", 0, "0") or (isinstance(raw, (list, tuple, dict)) and not raw):
        return None
    return str(raw).strip() or None


def _read(data: dict) -> dict:
    """One reply's figures. MSG039 ("no vehicle code linked to the input provided") comes in two shapes:
    at `VehicleValueInfo.VehicleValue.ResultCode`, or, when the catalogue layer refuses the VIN and plate (an older BMW
    E60, WBACV62080LN45065), with `VehicleValueInfo` an empty list and the code at
    `VehicleCodeAndDescptionInfo.VehicleCodeAndDescription.ResultCode`. Both are read, so the audit log, the
    `result_code` field and the fallback by code (market_values._vin_missed) see the same answer."""
    def text(src: dict, k: str) -> Optional[str]:
        v = src.get(k)
        return v.strip() if isinstance(v, str) and v.strip() else None

    vv = ((data.get("VehicleValueInfo") or {}).get("VehicleValue")) or {}
    vcd = (data.get("VehicleCodeAndDescptionInfo") or {}).get("VehicleCodeAndDescription") or {}
    trade, retail, estimated = _prices(vv)
    # New-vehicle list price: a reference when TransUnion knows the car but hasn't published trade or retail yet.
    # It is keyed `NewListPrice`; `ListPrice` is a legacy key kept as a fallback. "0" / "" / None are no price.
    list_price = _price(vv.get("NewListPrice"))
    if list_price is None:
        list_price = _price(vv.get("ListPrice"))
    return {"trade": trade, "retail": retail, "estimated": estimated, "list_price": list_price,
            "adjusted": _adjusted(vv, estimated),
            "mm_code": _vehicle_code(vv),
            "result_code": text(vv, "ResultCode") or text(vcd, "ResultCode"),
            "result_description": text(vv, "ResultCodeDescription") or text(vcd, "ResultCodeDescription")}
