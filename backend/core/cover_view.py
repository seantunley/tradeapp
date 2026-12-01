"""What a cover agent from another dealership may see of a submission (tenancy, PR #79 review).

An explicit allowlist, field by field and inside nested data: a field added to submissions later stays private until
someone adds it here on purpose. Client decisions (1 December 2026): cover agents see who submitted the car (name,
dealership, photo) and the paid vehicle data (reports, TransUnion values, AI analysis, reconditioning lines). They
never see TradeAPP's price, the owner's own offer, deal, billing or stock data, contact details, staff or user ids,
who ordered or paid for a report, or other agents' covers.

Free-form vendor and AI payloads (report results, analysis text) have no fixed schema, so they pass through `_scrub`,
which drops any key that names personal or commercial data at any depth, and every string anywhere in the view passes
through `_text`, which hides e-mail addresses, phone numbers, ID numbers and long account-style digit runs whatever
key they sit under. Photo slots are the six known ones and must hold an image address. Raw upstream error text is
never passed on."""
from __future__ import annotations

import re
from typing import Any, Callable, Optional

_SCALAR = (str, int, float, bool, type(None))
# Keys that never leave the owning dealership, wherever they appear inside a vendor or AI payload.
_PRIVATE_KEY = re.compile(r"e-?mail|phone|cell|mobile|id_?number|identity|owner|address|account|bank|dealer|"
                          r"user_?id|ordered_by|invoice|billing|charge|cost|paid|wallet|price_?history|offer", re.I)


# Contact details and identifiers inside free text, whatever key they sit under (PR #79 re-review).
_EMAIL = re.compile(r"[\w.+-]+@[\w-]+(\.[\w-]+)+")
_DIGITS = re.compile(r"\+?\d[\d\s().-]{7,}\d")  # phone numbers, ID numbers, bank and VAT numbers: 9+ digits
PHOTO_SLOTS = ("front_quarter", "front", "driver_side", "passenger_side", "rear", "interior")


def _text(v: str) -> str:
    def digits(m: re.Match) -> str:
        return "[hidden]" if sum(c.isdigit() for c in m.group(0)) >= 9 else m.group(0)
    return _DIGITS.sub(digits, _EMAIL.sub("[hidden]", v[:5000]))


def _scalar(v: Any) -> Any:
    if isinstance(v, str):
        return _text(v)
    return v if isinstance(v, _SCALAR) else None


def _scrub(v: Any, depth: int = 0) -> Any:
    if depth > 6:
        return None
    if isinstance(v, dict):
        return {k: _scrub(x, depth + 1) for k, x in v.items() if isinstance(k, str) and not _PRIVATE_KEY.search(k)}
    if isinstance(v, list):
        return [_scrub(x, depth + 1) for x in v[:200]]
    return _scalar(v)


def _fields(*names: str, nested: Optional[dict] = None) -> Callable[[Any], Any]:
    """A dict with only these keys (scalars), plus nested keys with their own filters."""
    nested = nested or {}

    def pick(v: Any) -> Any:
        if not isinstance(v, dict):
            return None
        out = {k: _scalar(v[k]) for k in names if k in v}
        out.update({k: f(v[k]) for k, f in nested.items() if k in v})
        return out
    return pick


def _each(f: Callable[[Any], Any]) -> Callable[[Any], Any]:
    return lambda v: [x for x in (f(i) for i in v[:200]) if x is not None] if isinstance(v, list) else None


def _image(x: Any) -> bool:
    return isinstance(x, str) and (x.startswith("https://") or x.startswith("data:image/"))


def _photos(v: Any) -> Any:  # the six known slots, each an image address
    if not isinstance(v, dict):
        return None
    return {k: v[k] for k in PHOTO_SLOTS if _image(v.get(k))}


def _images(v: Any) -> Any:  # a list of image addresses (or a dict of them)
    if isinstance(v, dict):
        v = list(v.values())
    return [x for x in v if _image(x)][:50] if isinstance(v, list) else None


_REPORT = _fields("status", "vin", "ordered_at", "completed_at")           # who ordered it and what it cost: never
_NESTED = {
    "photos": _photos,
    "paint_evidence": _images,
    "accident_damage_types": lambda v: [x for x in v if isinstance(x, str)] if isinstance(v, list) else None,
    "variant_manufacture_range": _fields("min", "max"),
    "reconditioning_items": _each(_fields("label", "category", "amount_zar", nested={"photo": lambda x: x if _image(x) else None,
                                                                                    "photos": _images})),
    "market_values": _fields("status", "source", "fetched_at", "mm_code", "resolved_make", "resolved_model",
                             "resolved_derivative", "resolved_year", "new_list_price_zar", "retail_price_zar",
                             "trade_price_zar", "market_price_zar", "adjusted_retail_zar", "input_mileage",
                             "input_condition", "unresolvable"),  # no raw upstream error text
    "reports": lambda v: {k: _REPORT(r) for k, r in v.items() if isinstance(k, str)} if isinstance(v, dict) else None,
    "market_analysis": _scrub, "vehicle_insights": _scrub, "tyre_estimate": _scrub,
    "landrover_osh": _scrub, "outvin_spec": _scrub,
}
_SCALARS = {
    # the vehicle
    "id", "reference", "status", "bucket", "created_at", "submitted_at", "seeking_cover", "year", "year_of_production",
    "year_registered", "make", "make_name", "model", "model_name", "derivative", "derivative_name", "mm_code", "vin",
    "engine_number", "colour", "mileage", "fuel_type", "transmission", "rim_size", "condition", "cosmetic_condition",
    "exterior_condition", "interior_condition", "mechanical_condition", "history_condition", "tyre_condition",
    "windscreen_condition", "paint_quality", "accident_damage", "factory_warranty", "factory_warranty_status",
    "maintenance_plan_status", "service_plan_status", "service_history", "last_service_date", "last_service_mileage",
    # (free text such as service_history passes through _text like every other string)
    "registered_after_discontinued", "manual_entry",
    # who submitted it (client decision)
    "company_name", "dealer_first_name", "dealer_name", "submitted_by_name", "submitted_by_job_title",
    "submitter_profile_pic", "submitter_cover_photo",
    # paid vehicle data (client decision)
    "market_analysis_at", "vehicle_insights_at", "tyre_estimate_at", "tu_values_fetched_at", "tu_values_list_price",
    "tu_values_mm_code", "tu_values_retail", "tu_values_trade", "tu_values_result_code", "tu_values_result_description",
    "reconditioning_total_zar",
}
_REPORT_ORDER = _fields("id", "type", "name", "make", "vin", "status", "ordered_at", "delivered_at", "mocked",
                        nested={"result_data": _scrub})


def report_orders(orders: Any, agent_id: Optional[str]) -> list:
    """The owner's vehicle reports, without who ordered or paid for them; other agents' covers removed."""
    keep = [o for o in orders if isinstance(o, dict) and (o.get("type") != "cover_offer"
                                                          or (agent_id and o.get("ordered_by") == agent_id))] \
        if isinstance(orders, list) else []
    return [_REPORT_ORDER(o) for o in keep]


def for_cover_agent(sub: dict, agent_id: Optional[str] = None) -> dict:
    """The submission as a cover agent from another dealership may see it."""
    out = {k: _scalar(sub[k]) for k in _SCALARS if k in sub}
    out.update({k: f(sub[k]) for k, f in _NESTED.items() if k in sub})
    if "report_orders" in sub:
        out["report_orders"] = report_orders(sub["report_orders"], agent_id)
    return out
