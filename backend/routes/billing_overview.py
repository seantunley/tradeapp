"""Billing summaries: a dealership's own wallet and charges, and the admin overview across dealerships."""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException

from core.auth import get_current_user, require_admin
from core.config import BILLING_FEE_ZAR
from core.db import db
from core.dealerships import _get_user_dealership_id
from core.report_catalog import REPORT_CATALOG

router = APIRouter()


def _billing_month(month: Optional[str]) -> tuple[int, int]:
    """`YYYY-MM`, or the current month in South African time."""
    if month:
        try:
            year, mo = (int(x) for x in month.split("-", 1))
            if 1 <= mo <= 12:
                return year, mo
        except ValueError:
            pass
        raise HTTPException(400, "month must be YYYY-MM")
    from routes.billing import SAST
    now = datetime.now(SAST)
    return now.year, now.month


@router.get("/billing/my")
async def my_billing(
    month: Optional[str] = None,
    current: dict = Depends(get_current_user),
):
    """Dealer-facing summary of one month's charges: exactly what that month's invoice will carry.
    Every submission is charged R50 incl. VAT when it is created; reports when they are delivered."""
    if current.get("role") == "admin":
        raise HTTPException(400, "Admins should query /api/admin/billing")
    year, mo = _billing_month(month)
    dealership_id = await _get_user_dealership_id(current)
    if not dealership_id:
        raise HTTPException(403, "Not linked to a dealership.")
    from routes.billing import month_summary
    summary = await month_summary(dealership_id, year, mo)
    return {
        "month": f"{year:04d}-{mo:02d}",
        "fee_zar": BILLING_FEE_ZAR,
        # Field names kept for the app; every submission is charged, so both counts are the same.
        "priced_count": summary["submission_count"],
        "billable_count": summary["submission_count"],
        **summary,
    }


@router.get("/admin/billing")
async def admin_billing(
    month: Optional[str] = None,   # YYYY-MM, defaults to current month
    current: dict = Depends(require_admin),
):
    """Per-dealership summary of one month's charges, built from the same lines as the invoices."""
    year, mo = _billing_month(month)
    from routes.billing import month_summary
    users = await db.users.find(
        {"role": "dealer"},
        {"_id": 0, "id": 1, "email": 1, "dealer_info": 1, "active": 1, "archived_at": 1, "dealership_id": 1},
    ).to_list(None)
    rows = []
    # ponytail: three queries per dealership; fine for tens of dealerships, aggregate in SQL at hundreds.
    async for ds in db.dealerships.find({}, {"_id": 0}):
        summary = await month_summary(ds["id"], year, mo)
        if not summary["items"] and not summary["report_items"]:
            continue
        members = [{
            "id": m["id"], "email": m.get("email"),
            "name": ((m.get("dealer_info") or {}).get("first_name", "") + " "
                     + (m.get("dealer_info") or {}).get("last_name", "")).strip() or None,
            "job_title": (m.get("dealer_info") or {}).get("job_title"),
            "active": m.get("active", True),
            "archived": bool(m.get("archived_at")),
        } for m in users if m.get("dealership_id") == ds["id"]]
        name = ds.get("name") or "(unnamed dealership)"
        rows.append({
            "dealership_id": ds["id"], "dealership_name": name, "company_name": name,
            "user_count": len(members), "users": members,
            "priced_count": summary["submission_count"], "billable_count": summary["submission_count"],
            "active": ds.get("active", True), "archived": False, "legacy": False,
            **summary,
        })
    rows.sort(key=lambda r: r["amount_zar"], reverse=True)
    totals = {k: sum(r[k] for r in rows) for k in ("priced_count", "billable_count", "report_count")}
    for k in ("submission_amount_zar", "report_amount_zar", "vat_zar", "amount_zar"):
        totals[k] = round(sum(r[k] for r in rows), 2)
    return {
        "month": f"{year:04d}-{mo:02d}",
        "fee_zar": BILLING_FEE_ZAR,
        "report_catalog": [{"type": k, "name": v["name"], "cost_zar": v["cost_zar"]} for k, v in REPORT_CATALOG.items()],
        "rows": rows,
        "totals": totals,
    }
