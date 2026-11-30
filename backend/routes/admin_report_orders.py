"""Admin view of every vehicle report order, with filters and totals."""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel

from server import db, require_admin  # late import: loaded after server is defined

router = APIRouter()


class AdminReportOrderRow(BaseModel):
    id: str
    ordered_at: Optional[str] = None
    completed_at: Optional[str] = None
    dealership_id: Optional[str] = None
    dealership_name: Optional[str] = None
    dealer_user_id: Optional[str] = None
    dealer_name: Optional[str] = None
    vin: Optional[str] = None
    vendor: Optional[str] = None
    report_name: Optional[str] = None
    status: Optional[str] = None
    cost_zar: float = 0
    billed: bool = False
    submission_id: Optional[str] = None


class AdminReportOrdersResponse(BaseModel):
    orders: list[AdminReportOrderRow]
    total: int
    limit: int
    offset: int


def _iso(value: Any) -> Optional[str]:
    """Normalise mixed `ordered_at` values (datetime vs string) to ISO."""
    if value is None:
        return None
    if hasattr(value, "isoformat"):
        try:
            return value.isoformat()
        except Exception:
            return str(value)
    return str(value)


def _dealer_display_name(user: Optional[dict]) -> Optional[str]:
    if not user:
        return None
    info = user.get("dealer_info") or {}
    first = (info.get("first_name") or "").strip()
    last = (info.get("last_name") or "").strip()
    name = (first + " " + last).strip()
    if name:
        return name
    email = user.get("email") or ""
    return email.split("@", 1)[0] or None


# `report_orders.type` values that are NOT billable VIN reports and
# should be excluded. `cover_offer` (R10 cover ledger entries) is the
# only non-report type observed on the collection as of 2026-10-20 — if
# the backend adds more non-report ledger types later, extend this set.
_REPORT_ORDERS_EXCLUDE_TYPES = {"cover_offer"}


@router.get("/admin/report-orders", response_model=AdminReportOrdersResponse)
async def admin_list_report_orders(
    current: dict = Depends(require_admin),
    from_: Optional[str] = Query(default=None, alias="from"),
    to: Optional[str] = Query(default=None),
    dealership_id: Optional[str] = Query(default=None),
    vendor: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    """Platform-wide VIN-report orders ledger.

    Pulls two source collections and flattens them into one row per
    chargeable report:
      * `vin_report_orders` — standalone (dealer-side VIN scan) orders.
        Fields: user_id, dealership_id, vin, report_type, report_label,
        status, cost_zar, billed, ordered_at, completed_at.
      * `report_orders` — per-submission reports (filtered to those
        with a `submission_id` so we don't double-count the standalone
        ones that may also leak into this ledger). `type == 'cover_offer'`
        rows are excluded; those are R10 cover-billing entries, not
        VIN reports.

    Enriches both sources with dealership name + dealer display name
    via batch lookups.
    """

    # --- vin_report_orders filter ----------------------------------
    vq: dict[str, Any] = {}
    if from_ or to:
        rng: dict[str, Any] = {}
        if from_:
            rng["$gte"] = from_
        if to:
            # A bare date means "up to and including that day": stored times like 2026-11-30T08:00 sort after
            # "2026-11-30", so `$lte` dropped the whole last day (RTE-19..28).
            if len(to) == 10:
                from datetime import date as _date, timedelta as _td
                rng["$lt"] = (_date.fromisoformat(to) + _td(days=1)).isoformat()
            else:
                rng["$lte"] = to
        vq["ordered_at"] = rng
    if dealership_id:
        vq["dealership_id"] = dealership_id
    if vendor:
        vq["report_type"] = vendor
    if status:
        vq["status"] = status

    vin_rows = await db.vin_report_orders.find(vq, {"_id": 0}).to_list(length=None)

    # --- report_orders filter (per-submission reports only) --------
    rq: dict[str, Any] = {
        "submission_id": {"$ne": None, "$exists": True},
        "type": {"$nin": list(_REPORT_ORDERS_EXCLUDE_TYPES)},
    }
    if from_ or to:
        rng = {}
        if from_:
            rng["$gte"] = from_
        if to:
            # A bare date means "up to and including that day": stored times like 2026-11-30T08:00 sort after
            # "2026-11-30", so `$lte` dropped the whole last day (RTE-19..28).
            if len(to) == 10:
                from datetime import date as _date, timedelta as _td
                rng["$lt"] = (_date.fromisoformat(to) + _td(days=1)).isoformat()
            else:
                rng["$lte"] = to
        rq["ordered_at"] = rng
    if vendor:
        # report_orders.type uses vendor-slug prefixes (`outvin_spec`,
        # `landrover_osh`, `kredo_vin_history`, `vin_reports.outvin`...).
        # Match either the exact value or the `vin_reports.{vendor}`
        # form the standalone ledger inserts.
        rq["type"] = {"$in": [vendor, f"vin_reports.{vendor}"]}
    if status:
        rq["status"] = status

    report_rows = await db.report_orders.find(rq, {"_id": 0}).to_list(length=None)

    # --- enrichment: batch-fetch users + dealerships ---------------
    user_ids = {r.get("user_id") for r in vin_rows if r.get("user_id")} | {
        r.get("dealer_id") for r in report_rows if r.get("dealer_id")
    }
    dship_ids = {r.get("dealership_id") for r in vin_rows if r.get("dealership_id")}

    user_map: dict[str, dict] = {}
    if user_ids:
        async for u in db.users.find(
            {"id": {"$in": list(user_ids)}},
            {"_id": 0, "id": 1, "email": 1, "dealer_info": 1, "dealership_id": 1},
        ):
            user_map[u["id"]] = u

    # report_orders rows have no dealership_id — infer via dealer_id → user.dealership_id
    for r in report_rows:
        did = (user_map.get(r.get("dealer_id") or "") or {}).get("dealership_id")
        if did:
            dship_ids.add(did)

    # dealership_id query-param filter is applied here for report_orders
    # (which only inherit the id via user lookup).
    dship_map: dict[str, dict] = {}
    if dship_ids:
        async for d in db.dealerships.find(
            {"id": {"$in": list(dship_ids)}}, {"_id": 0, "id": 1, "name": 1}
        ):
            dship_map[d["id"]] = d

    # --- flatten both sources into the unified row shape -----------
    out: list[dict] = []
    for r in vin_rows:
        out.append(
            {
                "id": r.get("id"),
                "ordered_at": _iso(r.get("ordered_at")),
                "completed_at": _iso(r.get("completed_at")),
                "dealership_id": r.get("dealership_id"),
                "dealership_name": (
                    dship_map.get(r.get("dealership_id") or "") or {}
                ).get("name"),
                "dealer_user_id": r.get("user_id"),
                "dealer_name": r.get("ordered_by_name")
                or _dealer_display_name(user_map.get(r.get("user_id") or "")),
                "vin": r.get("vin"),
                "vendor": r.get("report_type"),
                "report_name": r.get("report_label"),
                "status": r.get("status"),
                "cost_zar": float(r.get("cost_zar") or 0),
                "billed": bool(r.get("billed")),
                "submission_id": None,
            }
        )
    for r in report_rows:
        dealer = user_map.get(r.get("dealer_id") or "")
        did = (dealer or {}).get("dealership_id")
        if dealership_id and did != dealership_id:
            continue  # filter deferred to post-enrichment for report_orders
        out.append(
            {
                "id": r.get("id"),
                "ordered_at": _iso(r.get("ordered_at")),
                "completed_at": _iso(r.get("delivered_at")),
                "dealership_id": did,
                "dealership_name": (dship_map.get(did or "") or {}).get("name"),
                "dealer_user_id": r.get("dealer_id"),
                "dealer_name": _dealer_display_name(dealer),
                "vin": r.get("vin"),
                "vendor": r.get("type"),
                "report_name": r.get("name"),
                "status": r.get("status"),
                "cost_zar": float(r.get("cost_zar") or 0),
                # `report_orders` rows are stamped as billed once the
                # monthly scheduler folds them into an invoice. Mirror
                # the billing route's convention: delivered == billed
                # on the invoice run.
                "billed": r.get("status") == "delivered",
                "submission_id": r.get("submission_id"),
            }
        )

    # Sort combined set by ordered_at desc (newest first). Rows with
    # no ordered_at sink to the bottom.
    out.sort(key=lambda r: r.get("ordered_at") or "", reverse=True)
    total = len(out)
    paged = out[offset : offset + limit]

    return {
        "orders": paged,
        "total": total,
        "limit": limit,
        "offset": offset,
    }
