"""Downloadable PDFs for a submission: the valuation, the reconditioning sheet and the profit analysis.

Each route's checks and reads are one function of (submission id, user) returning (audience, fingerprint, builder,
submission): run for the request, and again by core/stored_documents, with the user read afresh, before any stored
or new copy is served (#383)."""
from __future__ import annotations

import re
from functools import partial

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from billing import capture as billing_capture
from core.pdf_seal import SealError
from pdf_valuation import _build_valuation_pdf

from core import photo_store
from core.auth import get_user_flexible
from core.config import logger
from core.db import db
from core.dealerships import _get_user_dealership_id
from core.deals import _compute_deal_profit, compute_bucket
from core.pdf_support import _compute_valuation_pdf_etag, _fmt_zar, _pdf_http, _prefetch_pdf_images
from core.stored_documents import audience, fingerprint, stored_pdf
from core.tenancy import owns
from services.cartrust_ownership import HISTORY_IN_PROGRESS, history_arriving
from pdf_documents.reconditioning import _build_reconditioning_pdf
from pdf_documents.profit import _build_profit_pdf

router = APIRouter()
# Bump when what a builder renders changes other than through its code (core.stored_documents.BUILDER_CODE covers
# code changes), so stored copies are rebuilt (#383). The valuation PDF's is core.pdf_support.VALUATION_PDF_VERSION.
PROFIT_PDF_VERSION = "2026-12-14-media-v1"
RECONDITIONING_PDF_VERSION = "2026-12-14-media-v1"
# Stored PDFs (core/stored_documents) are private to the caller: never kept by a browser or proxy cache.
PDF_HEADERS = {"Cache-Control": "private, no-store, max-age=0"}


async def _readable(sub_id: str, user: dict, allowed=owns) -> dict:
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if not await allowed(user, sub):
        raise HTTPException(403, "Not authorized")
    return sub


async def _admin_or_owner(user: dict, sub: dict) -> bool:
    return user.get("role") == "admin" or await owns(user, sub)


async def _profit(sub_id: str, user: dict) -> tuple:
    """Restricted to the owning dealership (dealer or their teammates) and admin. Pricing agents are blocked even if
    they have a query token that grants cover access."""
    sub = await _readable(sub_id, user, _admin_or_owner)
    deal = sub.get("deal") or {}
    if _compute_deal_profit(deal).get("profit_zar") is None:
        raise HTTPException(400, "Enter the purchase, recon and sale figures first.")
    inputs, _, originals = await photo_store.pdf_inputs(sub)

    async def build():
        car, _ = await originals()
        return await _build_profit_pdf(car, deal)

    return "owner", fingerprint(PROFIT_PDF_VERSION, sub=inputs, deal=deal), build, sub


@router.get("/submissions/{sub_id}/profit-analysis.pdf")
async def download_profit_analysis_pdf(
    sub_id: str,
    current: dict = Depends(get_user_flexible),
):
    """Downloadable profit-analysis PDF (see _profit for who may have it)."""
    aud, fp, build, sub = await _profit(sub_id, current)
    try:  # stored and reused like the valuation (#383)
        pdf_bytes = await stored_pdf(sub_id, "profit", aud, fp, build, requested_by=current,
                                     recheck=lambda u: _profit(sub_id, u), check_when_disabled=True)
    except HTTPException:
        raise
    except Exception:
        logger.exception("Profit PDF generation failed")
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeAPP.") from None
    filename = f"profit_analysis_{sub.get('reference') or sub_id}.pdf".replace(" ", "_")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"', **PDF_HEADERS},
    )


def _saved_offer(sub: dict) -> tuple[int | None, str | None]:
    deal = sub.get("deal") or {}
    amount = deal.get("dealer_offer_zar")
    if amount is None:
        amount = sub.get("dealer_offer_zar")
    if type(amount) is not int or amount <= 0:
        return None, None
    return amount, deal.get("dealer_offer_at", sub.get("dealer_offer_at"))


async def _dealer_file_covers(sub_id: str) -> list[dict]:
    from routes.cover import _agent_display_name

    rows = await db.cover_offers.find({"submission_id": sub_id}, {
        "_id": 0, "id": 1, "agent_user_id": 1, "agent_dealership_id": 1, "agent_name": 1, "agent_dealership_name": 1,
        "price_zar": 1, "amount_zar": 1, "created_at": 1, "status": 1, "declined": 1,
    }).sort([("created_at", -1), ("id", 1)]).to_list(None)
    agent_ids = list({r["agent_user_id"] for r in rows if r.get("agent_user_id")})
    agents = {u["id"]: u async for u in db.users.find({"id": {"$in": agent_ids}}, {
        "_id": 0, "id": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1, "email": 1, "dealership_id": 1,
    })} if agent_ids else {}
    dealership_ids = [r.get("agent_dealership_id") or agents.get(r.get("agent_user_id"), {}).get("dealership_id") for r in rows]
    ids = list(set(filter(None, dealership_ids)))
    names = {d["id"]: d.get("name") async for d in db.dealerships.find({"id": {"$in": ids}}, {
        "_id": 0, "id": 1, "name": 1,
    })} if ids else {}
    return [{
        "dealership": names.get(dealership_id) or row.get("agent_dealership_name") or "Not recorded",
        "person": _agent_display_name(agents.get(row.get("agent_user_id"))) or row.get("agent_name") or "Not recorded",
        "price_zar": row.get("price_zar", row.get("amount_zar")),
        "placed_at": row.get("created_at"),
        "status": "Declined" if row.get("declined") else {"active": "Open"}.get(row.get("status"), (row.get("status") or "Recorded").capitalize()),
    } for row, dealership_id in zip(rows, dealership_ids)]


async def _valuation(sub_id: str, user: dict, *, edition: str | None = None, include_offer: bool = True) -> tuple:
    # Note: keep the `photos` field — the new PDF renderer embeds all 5 main
    # photos in the document, matching the on-screen valuation.
    sub = await _readable(sub_id, user)
    extras = {"customer_copy": edition != "dealer-file"}
    if edition:
        amount, recorded_at = _saved_offer(sub) if include_offer else (None, None)
        if edition == "customer-offer" and amount is None:
            raise HTTPException(409, "Record My Offer or continue with the standard Trust Report.")
        extras.update(offer_zar=amount, offer_at=recorded_at, dealer_file=edition == "dealer-file")
    # Aug 2026 business rule: the owning dealer can download a
    # snapshot PDF at any time, regardless of whether TradeAPP has
    # priced the vehicle yet. Non-priced submissions render with a
    # "PRICE PENDING" watermark inside the PDF (see
    # `_build_valuation_pdf`).

    # If the submission has moved to the "archived" bucket, we STILL let
    # the owner download a snapshot PDF (they can't access the live
    # detail screen anymore, but the PDF is a permanent historical
    # record). The renderer stamps a red "VALUATION EXPIRED" banner
    # on page 1 so the dealer knows they're looking at a snapshot.
    expired = compute_bucket(sub) == "archived"

    reports = await db.report_orders.find(
        {"submission_id": sub_id}, {"_id": 0}
    ).sort("ordered_at", 1).to_list(50)

    if edition == "dealer-file":
        cover_offers = await _dealer_file_covers(sub_id)
    elif edition is None:
        # The historic report's version follows changes in the cover book, even though it prints no covers.
        cover_offers = await db.cover_offers.find(
            {"submission_id": sub_id, "declined": {"$ne": True}, "status": {"$ne": "declined"}},
            {"_id": 0},
        ).sort("created_at", -1).to_list(50)
    else:
        cover_offers = []

    from routes.submission_ai import current_ai_results
    sub = await current_ai_results(sub)  # never print an AI result whose inputs changed since it was made
    # The submitter's and dealership's details the PDF prints (pdf_valuation/vehicle.py), read once: the fingerprint
    # and the builder get the same records, so a stored copy always matches its fingerprint.
    submitter_id = sub.get("submitted_by_user_id") or sub.get("dealer_id")
    submitter = submitter_id and await db.users.find_one(
        {"id": submitter_id}, {"_id": 0, "email": 1, "dealer_info": 1, "profile_pic": 1, "role": 1})
    dealership = sub.get("dealership_id") and await db.dealerships.find_one(
        {"id": sub["dealership_id"]}, {"_id": 0, "name": 1, "address": 1, "vat_no": 1, "company_reg_no": 1, "phone": 1, "email": 1})
    submitter, dealership = submitter or {}, dealership or {}
    inputs, person, originals = await photo_store.pdf_inputs(sub, submitter_id, submitter)
    fp = _compute_valuation_pdf_etag(inputs, reports, cover_offers, expired=expired, submitter=person, dealership=dealership)
    if edition:
        fp = fingerprint(edition, valuation=fp, **extras)

    async def build():
        car, requester = await originals()
        return await _build_valuation_pdf(car, reports, expired=expired, cover_offers=cover_offers,
                                          submitter=requester, dealership=dealership, **extras)

    return "owner", fp, build, sub


async def _cover_valuation(sub_id: str, user: dict) -> tuple:
    from core import cover_view
    from routes.cover import _plate_for_cover, coverable_car, require_pricing_agent
    from routes.submission_ai import current_ai_results

    await require_pricing_agent(user)
    raw = await coverable_car(user, sub_id, projection={"_id": 0})
    if raw is None:
        raise HTTPException(404, "This vehicle isn't available in Give cover.")
    expired = compute_bucket(raw) == "archived"
    raw = await photo_store.with_cover_report_photos(await current_ai_results(raw))
    sub = {**cover_view.for_cover_agent(raw, user["id"]), **_plate_for_cover(raw)}
    # The renderer needs to know whether an inspection took place, independently of any scores on the record.
    if raw.get("unseen") is True:
        sub["unseen"] = True
    orders = await db.report_orders.find({"submission_id": sub_id}, {"_id": 0}).sort("ordered_at", 1).to_list(50)
    reports = cover_view.report_orders(orders, user["id"])
    # The ownership report, as the loading dealer's copy prints it: names, dates and status through the report's own
    # cleaner, identifiers and contact details hidden (owner, 15 Dec 2026, #1124). The cover view keeps only its status.
    kct = (raw.get("reports") or {}).get("kredo_cartrust")
    pdf_sub = {**sub, "reports": {**(sub.get("reports") or {}), "kredo_cartrust": kct}} if isinstance(kct, dict) else sub
    fp = _compute_valuation_pdf_etag(pdf_sub, reports, [], expired=expired)
    return audience(False, user), fp, lambda: _build_valuation_pdf(pdf_sub, reports, expired=expired, cover_agent=True), sub


async def _valuation_response(sub_id: str, current: dict, prepare, *, edition: str | None = None,
                              bill: bool = False) -> Response:
    # With STORED_DOCUMENTS_ENABLED, stored on the car's record, versioned (#383): the latest copy is served while
    # nothing it was built from has changed, otherwise a new version is built and kept beside it. A legacy `pdf_cache_url` (an externally hosted
    # copy from before) is never followed.
    try:
        aud, fp, build, sub = await prepare(sub_id, current)
    except SealError:
        # The sealing certificate is configured and cannot be used (review of #492): nothing is served, and no stored
        # copy is looked up, because the fingerprint that would find it includes the certificate.
        logger.exception("the Trust Report cannot be sealed")
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeAPP.") from None
    # Not built while the vehicle history is still arriving (#838): a small read of the ownership report's state.
    held = await db.submissions.find_one({"id": sub_id}, {"_id": 0, **{f"reports.kredo_cartrust.{k}": 1 for k in (
        "status", "ordered_at", "ownership_status", "hold.open")}})
    report = ((held or {}).get("reports") or {}).get("kredo_cartrust") or {}
    if history_arriving(report.get("status"), report.get("ordered_at"), report.get("ownership_status"),
                        hold=report.get("hold")):
        raise HTTPException(409, HISTORY_IN_PROGRESS)
    try:
        kind = f"valuation:{edition}" if edition else "valuation"
        pdf_bytes = await stored_pdf(sub_id, kind, aud, fp, build, requested_by=current,
                                     recheck=lambda u: prepare(sub_id, u), check_when_disabled=aud == "owner")
    except HTTPException:
        raise
    except Exception:
        logger.exception("PDF generation failed")
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeAPP.") from None
    if bill:  # the car's own dealership, the first time any dealer version is built: once per car (billing, #863)
        await billing_capture.trust_report({"id": sub_id, "dealership_id": sub.get("dealership_id")}, current)

    suffix = {"customer-offer": "_Customer_Offer", "dealer-file": "_Dealer_File"}.get(edition, "")
    reference = re.sub(r"[^A-Za-z0-9._-]+", "_", str(sub.get("reference") or sub_id))
    filename = f"TradeAPP_Trust_Report_{reference}{suffix}.pdf"
    # `inline` so mobile in-app browsers preview the PDF instead of prompting to
    # download. On the web/desktop flow the frontend fetches as a blob and
    # triggers a download link itself, so `inline` is fine for both cases.
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"', **PDF_HEADERS},
    )


@router.get("/submissions/{sub_id}/valuation.pdf")
async def download_valuation_pdf(sub_id: str, current: dict = Depends(get_user_flexible)):
    """The owning dealership's Trust Report, including archived snapshots."""
    return await _valuation_response(sub_id, current, _valuation, bill=True)


@router.get("/submissions/{sub_id}/valuation-with-offer.pdf")
async def download_valuation_with_offer(sub_id: str, current: dict = Depends(get_user_flexible)):
    """The owning dealership's customer copy with its saved purchase offer."""
    return await _valuation_response(sub_id, current, partial(_valuation, edition="customer-offer"), edition="customer-offer",
                                     bill=True)


@router.get("/submissions/{sub_id}/valuation-dealer-file.pdf")
async def download_valuation_dealer_file(sub_id: str, include_offer: bool = True, current: dict = Depends(get_user_flexible)):
    """The owning dealership's internal copy with all covers. Use include_offer=false to omit the purchase offer."""
    prepare = partial(_valuation, edition="dealer-file", include_offer=include_offer)
    return await _valuation_response(sub_id, current, prepare, edition="dealer-file", bill=True)


@router.get("/cover/submissions/{sub_id}/trust-report.pdf")
async def download_cover_trust_report(sub_id: str, current: dict = Depends(get_user_flexible)):
    """The full Trust Report rendered from the Give Cover view for an eligible covering dealer."""
    return await _valuation_response(sub_id, current, _cover_valuation)


async def _reconditioning(sub_id: str, user: dict) -> tuple:
    sub = await _readable(sub_id, user)
    deal = sub.get("deal") or {}
    if deal.get("done") is not True:
        raise HTTPException(
            400,
            "Reconditioning sheet is available only after the deal has been marked as done.",
        )
    inputs, _, originals = await photo_store.pdf_inputs(sub)

    async def build():
        car, _ = await originals()
        return await _build_reconditioning_pdf(car)

    return "owner", fingerprint(RECONDITIONING_PDF_VERSION, sub=inputs), build, sub


@router.get("/submissions/{sub_id}/reconditioning.pdf")
async def download_reconditioning_pdf(sub_id: str, current: dict = Depends(get_user_flexible)):
    """Dealer-facing "Reconditioning Requirement Sheet" PDF.

    Available once the dealer has confirmed the deal is done — pulls
    the recon line items + estimated pricing + photos captured during
    the valuation and returns a hand-to-workshop A4 sheet.

    Guards:
      • Caller must have read access to the submission (owning
        dealership member or admin).
      • `deal.done` must be true — the sheet only makes sense after
        the dealer has committed to purchasing the vehicle.
    """
    aud, fp, build, sub = await _reconditioning(sub_id, current)
    try:  # stored and reused like the valuation (#383)
        pdf_bytes = await stored_pdf(sub_id, "reconditioning", aud, fp, build, requested_by=current,
                                     recheck=lambda u: _reconditioning(sub_id, u), check_when_disabled=True)
    except HTTPException:
        raise
    except Exception:
        logger.exception("Reconditioning PDF generation failed")
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeAPP.") from None

    filename = f"reconditioning_{sub.get('reference') or sub_id}.pdf".replace(" ", "_")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"', **PDF_HEADERS},
    )
