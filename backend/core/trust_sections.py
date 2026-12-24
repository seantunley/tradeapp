"""Which report sections a car's TradeAPP Trust Report holds, and what each is charged (owner, 23 Dec 2026, #1479).

The dealer ticks the reports to include when ordering the Trust Report on their own car. The PDF prints only the
report sections the car has bought; car details, photos, condition, panels, service and reconditioning and the
TransUnion values are always printed. The covering dealers' copy prints the same sections.

What counts as bought (`bought`), a union that only grows:
- the sections stored on the car (FIELD), added by the Trust Report's pick list;
- every accident, spec or service report delivered on the car, however it was ordered (each was charged at delivery);
- the ownership report's own `sections` (ownership, finance or both, as ordered). An ownership order from before #1479
  carries none and counts for both;
- a car with nothing stored (from before #1479) also keeps its factory options copy and its tyres and recall analysis.

Finance history is the ownership data's title holders (the bank or finance house holding the title, #1087): no
supplier of its own. Tyres and recall analysis is made on demand (routes/report_ai), once per car."""
from __future__ import annotations

from typing import Any, Optional

SECTIONS = ("accident", "tyres", "ownership", "spec", "finance", "service")
LABELS = {"accident": "Accident", "tyres": "Tyres and recall analysis", "ownership": "Ownership",
          "spec": "Spec data", "finance": "Finance history", "service": "Service history"}
DETAILS = {"accident": "Accident and claim records for this VIN",
           "tyres": "Tyre replacement estimate, recalls and known issues",
           "ownership": "Registered ownership history",
           "spec": "Factory options and specification for this VIN",
           "finance": "Banks or finance houses holding the title",
           "service": "Service records for this VIN"}
FIELD = "trust_report_sections"
OWNERSHIP = ("ownership", "finance")  # one supplier call delivers both
# The report orders (report_orders.type) that deliver a section. Any other type (a retired report) is always printed.
SECTION_OF = {"kredo_vin_history": "accident", "landrover_osh": "service",
              **dict.fromkeys(("bmw_options", "mb_options", "outvin_spec", "porsche_vin", "ferrari_vin"), "spec")}
SPEC_ORDER = ("porsche_vin", "ferrari_vin", "outvin_spec", "bmw_options", "mb_options")  # the first the make supports
_SPEC_COPIES = ("bimmer_spec", "mb_spec", "outvin_spec", "porsche_vin_decode", "ferrari_vin_decode")
_LIVE = ("ordering", "pending", "completed")
# What the pick list reads of the car: no photos, payloads or results, only their presence.
PROJECTION = {"_id": 0, **dict.fromkeys((
    "id", "dealership_id", "dealer_id", "vin", "make_name", "make", FIELD, "report_car_id",
    # What the analysis was made for, and what it is checked against (submission_ai._PROMPT_INPUTS; a test compares).
    "model_name", "derivative_name", "year_of_production", "year", "tyre_condition", "mileage",
    *(f"{r}.{k}" for r in ("tyre_estimate", "vehicle_insights") for k in ("generated_at", "input_fp", "prompt_version")),
    *(f"{k}.status" for k in _SPEC_COPIES),
    *(f"reports.kredo_cartrust.{k}" for k in ("status", "sections", "ownership_status", "ack.client_guid",
                                              "ordered_by_id", "ordered_by_role", "ordered_at", "hold.open",
                                              "hold.deadline_at", "hold.resumes_at",
                                              "reconcile.at", "dispatched_at"))), 1)}  # is the order confirmed?
TYRES_JOB = "{}:picked"  # routes/report_ai: the car's one on-demand tyres and recall job


def _kct(sub: dict) -> dict:
    return ((sub.get("reports") or {}).get("kredo_cartrust") or {}) if isinstance(sub, dict) else {}


def _delivered(orders: Any) -> set:
    return {SECTION_OF[o["type"]] for o in orders or [] if isinstance(o, dict) and o.get("type") in SECTION_OF
            and (o.get("status") or "").lower() == "delivered"}


def _tyres(sub: dict) -> bool:
    return bool(sub.get("tyre_estimate") or sub.get("vehicle_insights"))


def _spec_copy(sub: dict) -> bool:
    return any(isinstance(sub.get(k), dict) and sub[k].get("status") == "ok" for k in _SPEC_COPIES)


def ownership_sections(kct: dict) -> set:
    """The sections an ownership order was placed for; one from before #1479 (none recorded) counts for both."""
    if kct.get("status") not in _LIVE:
        return set()
    return set(kct["sections"]) if isinstance(kct.get("sections"), list) else set(OWNERSHIP)


def ownership_withheld(kct: Any) -> bool:
    """The ownership data was bought for finance history alone: a dealer sees its title holders, not the owners."""
    return isinstance(kct, dict) and isinstance(kct.get("sections"), list) and "ownership" not in kct["sections"]


def finance_withheld(kct: Any) -> bool:
    """The ownership data was bought without finance history: a dealer sees the owners, not the title holders. An
    order from before #1479, and one from the VIN reports page, carries no `sections` and is shown whole."""
    return isinstance(kct, dict) and isinstance(kct.get("sections"), list) and "finance" not in kct["sections"]


def legacy(sub: dict) -> set:
    """What a car with no stored sections keeps beyond its orders: its factory options copy, its tyres and recalls.
    Stored with the first pick, so they stay."""
    if sub.get(FIELD) is not None:
        return set()
    return {s for s, has in (("spec", _spec_copy(sub)), ("tyres", _tyres(sub))) if has}


def bought(sub: dict, orders: Any) -> frozenset:
    """The report sections this car's Trust Report prints (see the module docstring)."""
    stored = sub.get(FIELD)
    out = set(stored) if isinstance(stored, list) else set()
    return frozenset((out | _delivered(orders) | ownership_sections(_kct(sub)) | legacy(sub)) & set(SECTIONS))


def has(code: str, sub: dict, orders: Any) -> bool:
    """The car holds this section's data. The tyres and recall analysis counts only while it is for the car as it is
    now (`tyres_current`, set by the reader: submission_ai.analysis_current), as the PDF prints it."""
    if code in OWNERSHIP:
        return _kct(sub).get("status") == "completed"
    if code == "tyres":
        return _tyres(sub) and bool(sub.get("tyres_current"))
    return code in _delivered(orders) or (code == "spec" and _spec_copy(sub))


def charges_ownership(kct: dict) -> bool:
    """A delivered order is charged as the ownership report: it was ordered for it, or the pick list added it while it
    was on its way. An order from before #1479 always was."""
    return not ownership_withheld(kct)


def _make(sub: dict) -> str:
    return (sub.get("make_name") or sub.get("make") or "").strip().upper()  # as routes/vehicle_reports compares


def spec_type(sub: dict) -> Optional[str]:
    """The spec report this car's make has, or None."""
    from core.report_catalog import REPORT_CATALOG
    from services.outvin_client import configured
    make = _make(sub)
    for t in SPEC_ORDER:
        if make in {m.upper() for m in REPORT_CATALOG[t]["supported_makes"]} and (t != "outvin_spec" or configured()):
            return t
    return None


def service_type(sub: dict) -> Optional[str]:
    from core.report_catalog import REPORT_CATALOG
    return "landrover_osh" if _make(sub) in REPORT_CATALOG["landrover_osh"]["supported_makes"] else None


def unavailable(code: str, sub: dict) -> Optional[str]:
    """Why this car can't have the report, in the dealer's words; None when it can."""
    from core.vin import VIN_RE, typed_vin, vin_unknown
    if code != "tyres" and (vin_unknown(sub.get("vin")) or not VIN_RE.match(typed_vin(sub.get("vin")))):
        return "This car has no valid 17-character VIN, so this report can't be added."
    if code == "spec" and not spec_type(sub):
        return "Spec data isn't available for this make."
    if code == "service" and not service_type(sub):
        return "Service history isn't available for this make."
    return None


NOT_CONFIRMED = "Ordered, but not confirmed yet. We are checking it."


def view(sub: dict, orders: Any, tyres_job: Optional[str]) -> dict:
    """The pick list: each report, included (bought and on the car), arriving, available or unavailable (with why).
    No prices (no fees outside billing). `arriving`: the PDF waits, by the PDF route's own rule, so an ownership order
    that is never answered stops holding it when its wait ends."""
    from services.cartrust_ownership import can_reorder, ownership_progress, submission_report_arriving
    have = bought(sub, orders)
    kct = _kct(sub)
    waiting = kct.get("status") in ("ordering", "pending") and not can_reorder(kct)  # never answered: offered again
    processing = {SECTION_OF[o["type"]] for o in orders or [] if isinstance(o, dict) and o.get("type") in SECTION_OF
                  and o.get("status") == "processing"}
    rows = []
    for code in SECTIONS:
        reason = None
        if code in have and has(code, sub, orders):
            state = "included"
        elif (code in OWNERSHIP and code in have and waiting) \
                or (code == "tyres" and tyres_job == "pending") or code in processing:
            state = "arriving"
            if code in OWNERSHIP and ownership_progress(kct).get("ownership_unconfirmed"):
                reason = NOT_CONFIRMED  # never "on its way" for an order the supplier hasn't answered (#1499)
        elif reason := unavailable(code, sub):
            state = "unavailable"
        else:
            state = "available"
        rows.append({"code": code, "label": LABELS[code], "detail": DETAILS[code], "state": state,
                     **({"reason": reason} if reason else {})})
    return {"sections": rows, "arriving": tyres_job == "pending" or submission_report_arriving(
        kct.get("status"), kct.get("ordered_at"), kct.get("ownership_status"), hold=kct.get("hold"))}


async def charge_finance(sub_id: str, actor: Optional[dict] = None) -> bool:
    """Charge the car's finance history if it was bought and a bank or finance house is on record. Nothing found is
    not charged, as for a clean accident report (owner, 23 Dec 2026). Called in the write of every ownership delivery
    and derivation, since a title holder may arrive in a later one; the charge's key keeps it to once per car.
    `actor`: who picked it; without one, who ordered the report."""
    from billing import config
    from core.db import db
    from services.cartrust_store import open_summary
    if not config.enabled():
        return False
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1, "dealership_id": 1, "report_car_id": 1, **{
        f"reports.kredo_cartrust.{k}": 1 for k in ("status", "sections", "ownership_summary", "ordered_by_id",
                                                   "ordered_by_role")}})
    kct = _kct(sub or {})
    if kct.get("status") != "completed" or "finance" not in (kct.get("sections") or ()):
        return False
    timeline = (open_summary(kct.get("ownership_summary")) or {}).get("timeline")
    if not any(isinstance(e, dict) and e.get("role") == "title_holder" for e in timeline or []):
        return False
    return await charge("finance", sub, actor or {"id": kct.get("ordered_by_id"), "role": kct.get("ordered_by_role")})


async def charge(code: str, sub: dict, actor: Optional[dict]) -> bool:
    """Finance history or the tyres and recall analysis, delivered to the car's own dealership: once per car (every
    version that carries its reports, #1499), never an admin's, nothing while billing is off (as
    billing.capture.report guards)."""
    from billing import capture, config
    from core.report_carry import charge_id
    if not config.enabled() or (actor or {}).get("role") == "admin":
        return False
    item = {"finance": "finance_history", "tyres": "tyres_recall"}[code]
    return await capture.record(f"{code}:{charge_id(sub)}", item, sub.get("dealership_id"), actor)
