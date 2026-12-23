"""Paid vehicle reports on a submission: the catalogue, ordering, listing and their PDFs."""
from __future__ import annotations

import asyncio
import uuid
from typing import Literal, Optional

import trash
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel
from pymongo.errors import DuplicateKeyError

from billing import capture as billing_capture
from core import business_events
from core.auth import get_current_user, get_user_flexible
from core.car_fields import car_fields
from core.config import logger
from core.db import db
# Viewing reports follows the cover-read rule (owner, admin, or a cover agent pricing the car); ordering is
# owner-only (core.tenancy.owns).
from core.dealerships import _can_access_submission, _get_user_dealership_id
from core.report_carry import refuse_replaced
from core.report_catalog import NOT_SAVED, REPORT_CATALOG, call_cutoff, shown_orders, vendor_result_has_data
from core.util import now_utc
from core.stored_documents import audience, fingerprint, stored_pdf
from core.tenancy import owns, write_guard
from pdf_documents.report import _build_report_pdf

router = APIRouter()
REPORT_PDF_VERSION = "2026-12-16"  # bump when _build_report_pdf changes what it renders: stored copies are rebuilt (#383)


# Types /submissions/{id}/reports can actually deliver (live vendor or rule-based decoder), and where the car keeps a copy
# for its page and the valuation PDF.
_LIVE_SUBMISSION_REPORTS = {"bmw_options": "bimmer_spec", "mb_options": "mb_spec", "outvin_spec": "outvin_spec",
                            "landrover_osh": "landrover_osh", "porsche_vin": "porsche_vin_decode",
                            "ferrari_vin": "ferrari_vin_decode"}


class ReportOrderCreate(BaseModel):
    # Aug 2026: Lightstone Verification/Repair and CarVertical removed
    # from the accepted set — they were never wired to a real API.
    # Historical orders keep rendering; new POSTs with those types
    # are rejected at the Pydantic layer with a 422.
    type: Literal["bmw_options", "mb_options", "outvin_spec", "landrover_osh", "porsche_vin", "ferrari_vin", "kredo_vin_history"]


# ============ Vehicle report orders (VIN-linked) ============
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
        raise HTTPException(404, "Valuation not found")
    if not await _can_access_submission(sub, current):
        raise HTTPException(403, "Not authorized")
    reports = await db.report_orders.find(
        shown_orders(sub_id), {"_id": 0}
    ).sort("ordered_at", -1).to_list(50)
    # Which paid reports the answer carries, by type and order (a report ordered again is another view, #372 review).
    delivered = sorted({f"{r.get('type')}:{r.get('id') or ''}" for r in reports
                        if (r.get("status") or "") == "delivered" and r.get("type")})
    if not await owns(current, sub):  # a cover agent pricing the car: the allowlisted view (core/cover_view)
        from core import cover_view
        reports = cover_view.report_orders(reports, current["id"])
        delivered = [d for d in delivered if d.split(":", 1)[0] in {r.get("type") for r in reports}]
    if delivered:  # the list carries the delivered reports' contents: opening it is opening them (#283)
        types = sorted({d.split(":", 1)[0] for d in delivered})
        await business_events.viewed("viewed.paid_report", f"Opened the paid reports on a submission: {', '.join(types)}",
                                     "submissions", sub_id, view={"as": "list"}, reports=delivered,
                                     dealership_id=sub.get("dealership_id"))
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
      - Same report type cannot be ordered twice for the same submission.
    """
    if current.get("role") == "admin":
        raise HTTPException(
            403,
            "Admins cannot order reports on behalf of a dealer. The dealer must place the order themselves.",
        )
    sub = await db.submissions.find_one({"id": sub_id}, car_fields("vin", "make_name", "make", "reference"))  # #555
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if not await owns(current, sub):
        raise HTTPException(403, "Not authorized")
    # NOTE: previously this endpoint required status == "priced" so a
    # dealer could only buy a VIN report AFTER TradeAPP had made an
    # offer. Business ask (2026-08-10): the submitting dealer must be
    # able to order a VIN-linked report the moment their car is in
    # the system — TradeAPP's pricing turnaround shouldn't block dealer
    # workflow. Access remains gated to the owning dealership + a
    # valid VIN. Admins are still blocked
    # from ordering on behalf of a dealer.

    from core.vin import VIN_RE, typed_vin, vin_unknown
    if vin_unknown(sub.get("vin")):
        raise HTTPException(400, "VIN is required to order a report")
    # One canonical VIN, checked as stored (never upper-cased first) and the same one kept and sent (#456).
    vin = typed_vin(sub.get("vin"))
    if not VIN_RE.match(vin):  # a malformed VIN is never sent to a paid supplier (#456)
        raise HTTPException(400, "This car's VIN isn't a valid 17-character VIN, so this report can't be ordered.")

    catalog = REPORT_CATALOG.get(payload.type)
    if not catalog:
        raise HTTPException(400, "Unknown report type")

    # Make-restricted reports (currently bmw_options) refuse to run against
    # wrong-brand submissions. Front-end already filters these out, but the
    # backend gates defensively too.
    supported_makes = catalog.get("supported_makes")
    if supported_makes:
        shown = (sub.get("make_name") or sub.get("make") or "").strip()
        if shown.upper() not in [s.upper() for s in supported_makes]:
            raise HTTPException(400, f"{catalog.get('name') or 'This report'} isn't available for "
                                     f"{shown or 'this'} vehicles. Nothing was ordered or charged.")

    if payload.type not in _LIVE_SUBMISSION_REPORTS:
        # The remaining catalogue types only had a mock generator behind them: never sell mock data.
        raise HTTPException(400, "This report can't be ordered here. Use Reports for accident and claim history.")
    existing = await db.report_orders.find_one(
        {"submission_id": sub_id, "type": payload.type}
    )
    # An order that was cut off (the server stopped mid-call) or whose answer couldn't be saved is finished by this one
    # (#1499); any other stands.
    if existing and not (existing.get("status") == "interrupted"
                         or (existing.get("status") == "processing" and (existing.get("ordered_at") or "") < call_cutoff())):
        raise HTTPException(409, "This report has already been ordered for this valuation")
    if payload.type == "outvin_spec":
        from services.outvin_client import NOT_SET_UP, configured
        if not configured():  # before the claim: no order, trash or audit row for a report that can't run (#368)
            raise HTTPException(503, NOT_SET_UP)
    dealership_id = sub.get("dealership_id") or await _get_user_dealership_id(current)

    now_ts = now_utc()
    # Every table the stored answer, its charge and its event touch, opened before the claim is written and the supplier
    # paid (#326 review 3, #1499).
    await business_events.prepare("report_orders", *billing_capture.tables())
    # Claim the order before calling the vendor: the unique (submission_id, type) index rejects a second
    # tap, so a report is never fetched twice. The claim is removed if the lookup fails. An interrupted order is taken
    # over as it was read, so only one request does, and it keeps its id, which its charge is keyed by.
    order_id = existing["id"] if existing else str(uuid.uuid4())
    claim = {"id": order_id, "submission_id": sub_id, "dealer_id": sub["dealer_id"], "dealership_id": dealership_id,
             "vin": vin, "type": payload.type, "status": "processing", "ordered_at": now_ts, "ordered_by": current["id"]}
    mine = {"id": order_id, "status": "processing", "ordered_at": now_ts}  # this claim, not one that took it over
    try:
        async with write_guard(dealership_id, current):  # the right to act for the dealership, checked again
            if existing:
                taken = await db.report_orders.update_one(
                    {k: existing.get(k) for k in ("id", "submission_id", "status", "ordered_at")}, {"$set": claim})
                if not taken.matched_count:
                    raise HTTPException(409, "This report has already been ordered for this valuation")
            else:
                await db.report_orders.insert_one(claim)
            await refuse_replaced(sub_id)  # in the claim's transaction: an edited car keeps no claim (#1499)
    except DuplicateKeyError:
        raise HTTPException(409, "This report has already been ordered for this valuation")

    answer = existing.get("answer") if existing else None  # paid for already: only its delivery failed
    try:
        # bmw_options is a LIVE Bimmervin lookup, not mock data. On failure we
        # do NOT bill the dealer or create the order — we return a 502 so the
        # dealer can retry when appropriate.
        if answer:
            result_data, note = answer["result_data"], answer["note"]
        elif payload.type == "bmw_options":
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

            result_data = spec
            note = "BMW factory order data, decoded from the VIN."  # never the data source (owner, 5 December 2026)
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
                    or "No Mercedes factory data is available for this VIN yet.",
                )
            if spec.get("status") != "ok":
                raise HTTPException(
                    502,
                    spec.get("error") or "Could not fetch Mercedes factory options — please try again.",
                )

            result_data = spec
            note = "Mercedes-Benz factory build data, decoded from the VIN."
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
            if spec.get("not_set_up"):
                raise HTTPException(503, spec["error"])
            if spec.get("status") == "not_found":
                raise HTTPException(
                    404,
                    spec.get("error")
                    or "No factory options are on file for this VIN yet. Nothing was charged.",
                )
            if spec.get("status") != "ok":
                raise HTTPException(
                    502,
                    spec.get("error") or "The factory options report couldn't be fetched. Please try again.",
                )

            result_data = spec
            mkname = (spec.get("make") or sub.get("make_name") or "Vehicle").strip()
            note = f"{mkname} factory options, decoded from the VIN."
        elif payload.type == "landrover_osh":
            # Live JLR Online Service History scrape. Same failure contract
            # as bmw_options — errors bubble up as 502 and nothing is kept.
            from services.landrover_osh import fetch_landrover_osh

            spec = await fetch_landrover_osh(vin)
            if spec.get("status") != "ok":
                raise HTTPException(
                    502,
                    spec.get("error") or "Could not fetch the service history — please try again.",
                )
            result_data = spec
            note = "Online service history for this VIN."
        elif payload.type == "porsche_vin":
            # Porsche VIN Decode — pure rule-based, zero external calls.
            # Same failure contract as the other OEM reports: a malformed
            # VIN or non-Porsche WMI returns a 400 and nothing is kept.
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
            result_data = spec
            note = "Decoded from the Porsche VIN structure — no external vendor call."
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
            result_data = spec
            note = "Decoded from the Ferrari VIN structure — no external vendor call."
        if not vendor_result_has_data(result_data):
            raise HTTPException(404, "Nothing was found for this VIN.")
    except BaseException as exc:
        reason = getattr(exc, "detail", None) or type(exc).__name__
        await trash.move_to_trash(db, "report_orders", mine,
                                  label=f"Failed {payload.type} order on {sub.get('reference') or sub_id}",
                                  reason=f"Report lookup failed: {reason}"[:300],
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
        "cost_zar": catalog["cost_zar"],  # what the vendor lookup costs TradeAPP (dealers aren't charged)
        "status": "delivered",
        "ordered_at": now_ts,
        "ordered_by": current["id"],
        "delivered_at": delivered_at,
        "result_data": result_data,
        "note": note,
        "mocked": False,
    }
    # The delivery, the car's copy, its charge (billing, #863) and its named event (#326) commit together.
    try:
        async with business_events.change("report_orders", *billing_capture.tables()), billing_capture.atomic():
            done = await db.report_orders.update_one(mine, {"$set": order, "$unset": {"answer": ""}})
            if not done.matched_count:
                # Cancelled while the vendor was answering: a stale completion is dropped.
                raise HTTPException(409, "This report took too long and was cancelled. Please order it again.")
            await db.submissions.update_one({"id": sub_id}, {"$set": {_LIVE_SUBMISSION_REPORTS[payload.type]: result_data}})
            await billing_capture.report(payload.type, order_id, dealership_id, current)
            await business_events.emit_paid("report.ordered", f"Vehicle report ordered on submission {sub_id}", "report_orders", order_id,
                                            dealership_id=order.get("dealership_id"), kind=order.get("type") or "vehicle_report",
                                            submission_id=sub_id, status=order.get("status"))
    except HTTPException:
        raise
    except Exception:
        logger.exception("the %s report for %s was answered but could not be delivered; its answer is kept", payload.type, sub_id)
        await keep_answer(db.report_orders, mine, {"result_data": result_data, "note": note})
        raise HTTPException(503, NOT_SAVED) from None
    return {"order": order}


async def keep_answer(orders, mine: dict, answer: dict) -> None:
    """A paid answer whose delivery failed stays on its order (#1499): not shown and not charged, and used by the next
    order instead of a second call. `orders` is the order's table (a car's own, or the VIN Reports page's). Tried three
    times, as the database may be away for a moment; if even this fails, the order is taken for cut off after CALL_OVER."""
    for attempt in range(3):
        try:
            await orders.update_one(mine, {"$set": {"status": "interrupted", "answer": answer}})
            return
        except Exception:  # noqa: BLE001  silent-ok: logged; the order can be placed again once its call is over
            logger.exception("report order %s: its answer could not be kept (attempt %d)", mine["id"], attempt + 1)
            await asyncio.sleep(0.2 * (attempt + 1))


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
    seen: dict = {}  # the car's dealership and the order, as read before any agent's view hides them (for the view)

    async def prepare(user: dict) -> tuple:
        """The checks and reads for `user`: run for this request, and again (the user read afresh) before any stored
        or new copy is served (core/stored_documents)."""
        sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "photos": 0})
        if not sub:
            raise HTTPException(404, "Valuation not found")
        if not await _can_access_submission(sub, user):
            raise HTTPException(403, "Not authorized")
        order = await db.report_orders.find_one(
            {"submission_id": sub_id, "type": report_type}, {"_id": 0}
        )
        if not order:
            raise HTTPException(404, "Report has not been ordered for this valuation")
        if (order.get("status") or "") != "delivered":
            raise HTTPException(400, "Report has not been delivered yet")
        seen.update(dealership_id=sub.get("dealership_id"), order_id=order.get("id") or "")
        owner = await owns(user, sub)
        if not owner:  # a cover agent's PDF is built from the allowlisted view (core/cover_view)
            from core import cover_view
            sub = cover_view.for_cover_agent(sub, user["id"])
            order = cover_view.report_orders([order], user["id"])[0]
        return (audience(owner, user), fingerprint(REPORT_PDF_VERSION, sub=sub, order=order),
                lambda: _build_report_pdf(sub, order), sub)

    aud, fp, build, sub = await prepare(current)
    try:
        # With STORED_DOCUMENTS_ENABLED, stored on the car's record, versioned, per audience (#383): an agent's copy
        # is built from, and kept apart as, their own allowlisted view, so the owner's copy is never served to them.
        pdf_bytes = await stored_pdf(sub_id, f"report:{report_type}", aud, fp, build, requested_by=current,
                                     recheck=prepare)
    except HTTPException:
        raise
    except Exception:
        logger.exception("Report PDF generation failed")
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeAPP.") from None
    # Recorded once the PDF is built and the caller checked again: a failed build is not a view (#372 review).
    await business_events.viewed("viewed.paid_report", f"Opened a paid report as a PDF: {report_type}", "submissions",
                                 sub_id, view={"as": "pdf"}, reports=[f"{report_type}:{seen.get('order_id', '')}"],
                                 dealership_id=seen.get("dealership_id"))

    filename = f"{report_type}_{sub.get('reference') or sub_id}.pdf".replace(" ", "_")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"',
                 "Cache-Control": "private, no-store, max-age=0"},
    )
