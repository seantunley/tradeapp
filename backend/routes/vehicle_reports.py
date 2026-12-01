"""Paid vehicle reports on a submission: the catalogue, ordering, listing and their PDFs."""
from __future__ import annotations

import uuid
from typing import Literal, Optional

import trash
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel
from pymongo.errors import DuplicateKeyError

from core.auth import get_current_user, get_user_flexible
from core.config import logger
from core.db import db
# Viewing reports follows the cover-read rule (owner, admin, or a cover agent pricing the car); ordering is
# owner-only (core.tenancy.owns).
from core.dealerships import _can_access_submission, _get_user_dealership_id
from core.report_catalog import REPORT_CATALOG, vendor_result_has_data
from core.util import now_utc
from core.tenancy import owns
from pdf_documents.report import _build_report_pdf

router = APIRouter()


# Types /submissions/{id}/reports can actually deliver (live vendor or rule-based decoder).
_LIVE_SUBMISSION_REPORTS = {"bmw_options", "mb_options", "outvin_spec", "landrover_osh", "porsche_vin", "ferrari_vin"}


class ReportOrderCreate(BaseModel):
    # Aug 2026: Lightstone Verification/Repair and CarVertical removed
    # from the accepted set — they were never wired to a real API.
    # Historical orders keep rendering; new POSTs with those types
    # are rejected at the Pydantic layer with a 422.
    type: Literal["bmw_options", "mb_options", "outvin_spec", "landrover_osh", "porsche_vin", "ferrari_vin", "kredo_vin_history"]
    accepted_charge: bool = False


# ============ Vehicle report orders (VIN-linked, chargeable) ============
@router.get("/reports/catalog")
async def report_catalog(
    submission_id: Optional[str] = None,
    _: dict = Depends(get_current_user),
):
    """Return the list of available VIN reports and their costs.

    When a ``submission_id`` is supplied we filter the catalog against
    ``supported_makes`` so that make-specific reports (currently BMW-only
    ``bmw_options``) never surface on submissions they can't service.
    """
    make: Optional[str] = None
    if submission_id:
        sub = await db.submissions.find_one({"id": submission_id}, {"_id": 0, "make_name": 1, "make": 1})
        if sub:
            make = (sub.get("make_name") or sub.get("make") or "").upper().strip()

    def _allowed(entry: dict) -> bool:
        supported = entry.get("supported_makes")
        if not supported:
            return True
        if not make:
            # Without submission context we can't filter — hide make-restricted
            # reports so callers don't accidentally offer them everywhere.
            return False
        return make in [s.upper() for s in supported]

    return {
        "reports": [
            {
                "type": k,
                "name": v["name"],
                "cost_zar": v["cost_zar"],
                "supported_makes": v.get("supported_makes"),
            }
            for k, v in REPORT_CATALOG.items()
            if _allowed(v)
        ]
    }


@router.get("/submissions/{sub_id}/reports")
async def list_submission_reports(sub_id: str, current: dict = Depends(get_current_user)):
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "dealer_id": 1, "dealership_id": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if not await _can_access_submission(sub, current):
        raise HTTPException(403, "Not authorized")
    reports = await db.report_orders.find(
        {"submission_id": sub_id}, {"_id": 0}
    ).sort("ordered_at", -1).to_list(50)
    if not await owns(current, sub):  # a cover agent pricing the car: the allowlisted view (core/cover_view)
        from core import cover_view
        reports = cover_view.report_orders(reports, current["id"])
    return {"reports": reports}


@router.post("/submissions/{sub_id}/reports")
async def order_submission_report(
    sub_id: str,
    payload: ReportOrderCreate,
    current: dict = Depends(get_current_user),
):
    """Dealer orders a chargeable VIN report against a priced submission.

    Guards:
      - ONLY the owning dealer may place the order. Admins can view but cannot
        purchase reports on behalf of a dealer.
      - Submission must have status 'priced' (offer received) so an offer exists.
      - VIN must be present (empty or 'TBC' is rejected).
      - Explicit charge acceptance (accepted_charge=True) is mandatory.
      - Same report type cannot be ordered twice for the same submission.
    """
    if current.get("role") == "admin":
        raise HTTPException(
            403,
            "Admins cannot order reports on behalf of a dealer. The dealer must place the order themselves.",
        )
    if not payload.accepted_charge:
        raise HTTPException(400, "Charge must be accepted before ordering the report")

    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if not await owns(current, sub):
        raise HTTPException(403, "Not authorized")
    # NOTE: previously this endpoint required status == "priced" so a
    # dealer could only buy a VIN report AFTER TradeAPP had made an
    # offer. Business ask (2026-08-10): the submitting dealer must be
    # able to spend on a VIN-linked report the moment their car is in
    # the system — TradeAPP's pricing turnaround shouldn't block dealer
    # workflow. Access remains gated to the owning dealership + a
    # valid VIN + explicit charge acceptance. Admins are still blocked
    # from ordering on behalf of a dealer.

    vin = (sub.get("vin") or "").strip()
    if not vin or vin.upper() == "TBC":
        raise HTTPException(400, "VIN is required to order a report")

    catalog = REPORT_CATALOG.get(payload.type)
    if not catalog:
        raise HTTPException(400, "Unknown report type")

    # Make-restricted reports (currently bmw_options) refuse to run against
    # wrong-brand submissions. Front-end already filters these out, but the
    # backend gates defensively too.
    supported_makes = catalog.get("supported_makes")
    if supported_makes:
        make = (sub.get("make_name") or sub.get("make") or "").upper().strip()
        if make not in [s.upper() for s in supported_makes]:
            raise HTTPException(400, f"This report is only available for {', '.join(supported_makes)} vehicles.")

    if payload.type not in _LIVE_SUBMISSION_REPORTS:
        # The remaining catalogue types only had a mock generator behind them: never sell mock data.
        raise HTTPException(400, "This report can't be ordered here. Use VIN Reports for accident and claim history.")
    existing = await db.report_orders.find_one(
        {"submission_id": sub_id, "type": payload.type}
    )
    if existing:
        raise HTTPException(409, "This report has already been ordered for this submission")
    dealership_id = sub.get("dealership_id") or await _get_user_dealership_id(current)
    if dealership_id:
        from routes.billing import assert_dealership_active as _assert_active_billing
        await _assert_active_billing(dealership_id, feature="reports")

    now_ts = now_utc()
    # Claim the order before calling the vendor: the unique (submission_id, type) index rejects a second
    # tap, so a report is never fetched or charged twice. The claim is removed if the lookup fails.
    order_id = str(uuid.uuid4())
    from routes.billing import spend_guard
    try:
        # The claim counts against the wallet while the lookup runs (#37 RR-4), checked and written as one step.
        async with spend_guard(dealership_id, "reports", current):
            await db.report_orders.insert_one({
                "id": order_id, "submission_id": sub_id, "dealer_id": sub["dealer_id"], "dealership_id": dealership_id,
                "vin": vin, "type": payload.type, "status": "processing", "ordered_at": now_ts, "ordered_by": current["id"],
                "expected_cost_cents": int(round(float(catalog["cost_zar"]) * 100)),
            })
    except DuplicateKeyError:
        raise HTTPException(409, "This report has already been ordered for this submission")

    try:
        # bmw_options is a LIVE Bimmervin lookup, not mock data. On failure we
        # do NOT bill the dealer or create the order — we return a 502 so the
        # dealer can retry when appropriate.
        if payload.type == "bmw_options":
            from services.bimmervin_client import fetch_bimmer_spec, describe_option_code

            spec = await fetch_bimmer_spec(vin)
            if spec.get("status") != "ok":
                raise HTTPException(
                    502,
                    spec.get("error") or "Could not fetch BMW factory options — please try again.",
                )

            # Re-apply descriptions defensively (already done inside the client,
            # but re-running keeps this endpoint safe if the client changes).
            for o in spec.get("options") or []:
                if o.get("code"):
                    o["description"] = describe_option_code(o["code"])

            # Also mirror the spec onto the submission for the mobile "Factory
            # Fitted Vehicle Options" card and the valuation PDF.
            await db.submissions.update_one(
                {"id": sub_id},
                {"$set": {"bimmer_spec": spec}},
            )
            result_data = spec
            note = "Sourced live from Bimmervin (BMW factory order data)."
            mocked = False
        elif payload.type == "mb_options":
            # Mercedes-family VIN-linked report — LIVE mbtools.com lookup.
            # Same "on-failure don't bill" contract as bmw_options / landrover_osh:
            # errors bubble up and no order row is inserted.
            #   - not_found → 404 with a friendly "no data available" message
            #     so the mobile app renders a soft toast, not a red error.
            #   - error     → 502 for auth / network / vendor failures.
            from services.mbtools_client import fetch_mb_datacard

            spec = await fetch_mb_datacard(vin)
            if spec.get("status") == "not_found":
                raise HTTPException(
                    404,
                    spec.get("error")
                    or "No Mercedes factory data available for this VIN on mbtools yet.",
                )
            if spec.get("status") != "ok":
                raise HTTPException(
                    502,
                    spec.get("error") or "Could not fetch Mercedes factory options — please try again.",
                )

            # Mirror onto the submission so the mobile "Factory Fitted Vehicle
            # Options" card, the valuation PDF, and the admin view can all
            # find the payload without needing the report_orders row.
            await db.submissions.update_one(
                {"id": sub_id},
                {"$set": {"mb_spec": spec}},
            )
            result_data = spec
            note = "Sourced live from mbtools.com (Mercedes-Benz factory build data)."
            mocked = False
        elif payload.type == "outvin_spec":
            # Multi-make Outvin datacard (30+ manufacturers). Same
            # on-failure-don't-bill contract as bmw_options / mb_options —
            # errors bubble up and no order row is inserted.
            #
            # Two distinct failure modes matter here:
            #   1. "not_found" — Outvin has no data on file for this VIN
            #      (very common for grey imports, brand-new models, or VINs
            #      Outvin's dataset hasn't picked up yet). We surface this
            #      as a 404 with a friendly "no data available for this
            #      model" message so the mobile app can render a soft toast
            #      instead of a red error banner. NO CHARGE incurred.
            #   2. "error" — auth / network / rate-limit / vendor 5xx.
            #      Surface as 502 so the mobile app knows to prompt "try
            #      again later". NO CHARGE incurred.
            from services.outvin_client import fetch_outvin_spec

            spec = await fetch_outvin_spec(vin)
            if spec.get("status") == "not_found":
                raise HTTPException(
                    404,
                    spec.get("error")
                    or "No factory data available for this VIN on Outvin. "
                    "Not all models are in their dataset yet — please try again in a few weeks.",
                )
            if spec.get("status") != "ok":
                raise HTTPException(
                    502,
                    spec.get("error") or "Could not fetch Outvin vehicle specification — please try again.",
                )

            # Mirror onto the submission so the valuation PDF and the mobile
            # "Factory Fitted Options" card can find the payload without
            # needing to walk the report_orders collection.
            await db.submissions.update_one(
                {"id": sub_id},
                {"$set": {"outvin_spec": spec}},
            )
            result_data = spec
            mkname = (spec.get("make") or sub.get("make_name") or "Vehicle").strip()
            note = f"Sourced live from Outvin ({mkname} OEM VIN datacard)."
            mocked = False
        elif payload.type == "landrover_osh":
            # Live JLR Online Service History scrape. Same "on-failure don't
            # bill" contract as bmw_options — errors bubble up as 502 and
            # nothing is inserted / charged.
            from services.landrover_osh import fetch_landrover_osh

            spec = await fetch_landrover_osh(vin)
            if spec.get("status") != "ok":
                raise HTTPException(
                    502,
                    spec.get("error") or "Could not fetch JLR service history — please try again.",
                )
            # Mirror onto the submission so PDF / other future consumers can
            # find the payload without going through the report_orders row.
            await db.submissions.update_one(
                {"id": sub_id},
                {"$set": {"landrover_osh": spec}},
            )
            result_data = spec
            note = "Sourced live from osh.landrover.com (JLR Online Service History)."
            mocked = False
        elif payload.type == "porsche_vin":
            # Porsche VIN Decode — pure rule-based, zero external calls.
            # Same "on-failure don't bill" contract as the other OEM
            # reports: a malformed VIN or non-Porsche WMI returns a 400
            # and no charge is incurred. Successful decodes are mirrored
            # onto the submission so the valuation PDF and the mobile
            # Porsche card render without needing to walk the report_orders
            # collection.
            from services.porsche_vin import decode_porsche_vin, is_porsche_supported_make

            # Additional make guard — even though the catalog gates this to
            # Porsche, admins ordering on behalf of a mis-tagged submission
            # would otherwise burn a decode on non-Porsche data.
            make_now = (sub.get("make_name") or sub.get("make") or "").strip()
            if not is_porsche_supported_make(make_now):
                raise HTTPException(
                    400,
                    "Porsche VIN Decode is only available on Porsche-make submissions.",
                )
            spec = decode_porsche_vin(vin)
            if spec.get("status") != "ok":
                raise HTTPException(
                    400,
                    spec.get("error") or "Could not decode this Porsche VIN.",
                )
            await db.submissions.update_one(
                {"id": sub_id},
                {"$set": {"porsche_vin_decode": spec}},
            )
            result_data = spec
            note = "Decoded from the Porsche VIN structure — no external vendor call."
            mocked = False
        elif payload.type == "ferrari_vin":
            # Ferrari VIN Decode — rule-based mirror of the Porsche flow.
            # Same "on-failure don't bill" contract; the decoder handles
            # both the "AA00" (older) and "00AA" (modern) VDS layouts and
            # emits warnings for unknown model codes without failing.
            from services.ferrari_vin import decode_ferrari_vin, is_ferrari_supported_make

            make_now = (sub.get("make_name") or sub.get("make") or "").strip()
            if not is_ferrari_supported_make(make_now):
                raise HTTPException(
                    400,
                    "Ferrari VIN Decode is only available on Ferrari-make submissions.",
                )
            spec = decode_ferrari_vin(vin)
            if spec.get("status") != "ok":
                raise HTTPException(
                    400,
                    spec.get("error") or "Could not decode this Ferrari VIN.",
                )
            await db.submissions.update_one(
                {"id": sub_id},
                {"$set": {"ferrari_vin_decode": spec}},
            )
            result_data = spec
            note = "Decoded from the Ferrari VIN structure — no external vendor call."
            mocked = False
        if not vendor_result_has_data(result_data):
            raise HTTPException(404, "Nothing was found for this VIN. You have not been charged.")
    except BaseException as exc:
        reason = getattr(exc, "detail", None) or type(exc).__name__
        await trash.move_to_trash(db, "report_orders", {"id": order_id, "status": "processing"},
                                  label=f"Failed {payload.type} order on {sub.get('reference') or sub_id}",
                                  reason=f"Report lookup failed, not charged: {reason}"[:300],
                                  dealership_id=dealership_id)
        raise

    delivered_at = now_utc()
    order = {
        "id": order_id,
        "submission_id": sub_id,
        "dealer_id": sub["dealer_id"],
        "dealership_id": dealership_id,
        "vin": vin,
        "type": payload.type,
        "name": catalog["name"],
        "cost_zar": catalog["cost_zar"],
        # Debited from the wallet and invoiced (VAT-exclusive, like the other VIN-linked reports).
        "billing_charge_cents": int(round(float(catalog["cost_zar"]) * 100)),
        "status": "delivered",
        "ordered_at": now_ts,
        "ordered_by": current["id"],
        "delivered_at": delivered_at,
        "result_data": result_data,
        "note": note,
        "mocked": False,
    }
    done = await db.report_orders.update_one({"id": order_id, "status": "processing"}, {"$set": order})
    if not done.matched_count:
        # Released uncharged while the vendor was answering (#37 RR-23): a stale completion never charges.
        raise HTTPException(409, "This report took too long and was cancelled. You have not been charged; please order it again.")
    if dealership_id:
        try:
            from routes.billing import _recompute_wallet as _bill_recompute
            await _bill_recompute(dealership_id)
        except Exception:
            logger.exception("Wallet recompute after report order failed")
    return {"order": order}


@router.get("/submissions/{sub_id}/reports/{report_type}.pdf")
async def download_report_pdf(
    sub_id: str,
    report_type: str,
    current: dict = Depends(get_user_flexible),
):
    """Render a single VIN report as its own PDF (Lightstone / CarVertical
    styled). Useful when the dealer wants to keep a copy of the individual
    report — especially the Car Vertical dossier which mimics the sample
    provider PDF layout.
    """
    if report_type not in REPORT_CATALOG:
        raise HTTPException(400, "Unknown report type")

    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "photos": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if not await _can_access_submission(sub, current):
        raise HTTPException(403, "Not authorized")

    order = await db.report_orders.find_one(
        {"submission_id": sub_id, "type": report_type}, {"_id": 0}
    )
    if not order:
        raise HTTPException(404, "Report has not been ordered for this submission")
    if (order.get("status") or "") != "delivered":
        raise HTTPException(400, "Report has not been delivered yet")
    if not await owns(current, sub):  # a cover agent's PDF is built from the allowlisted view (core/cover_view)
        from core import cover_view
        sub = cover_view.for_cover_agent(sub, current["id"])
        order = cover_view.report_orders([order], current["id"])[0]

    try:
        pdf_bytes = await _build_report_pdf(sub, order)
    except Exception as e:
        logger.exception("Report PDF generation failed")
        raise HTTPException(500, f"Failed to generate report PDF: {e}")

    filename = f"{report_type}_{sub.get('reference') or sub_id}.pdf".replace(" ", "_")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )
