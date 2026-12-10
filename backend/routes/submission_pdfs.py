"""Downloadable PDFs for a submission: the valuation, the reconditioning sheet and the profit analysis.

Each route's checks and reads are one function of (submission id, user) returning (audience, fingerprint, builder,
submission): run for the request, and again by core/stored_documents, with the user read afresh, before any stored
or new copy is served (#383)."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from core.pdf_seal import SealError
from pdf_valuation import _build_valuation_pdf

from core.auth import get_user_flexible
from core.config import logger
from core.db import db
from core.dealerships import _get_user_dealership_id
from core.deals import _compute_deal_profit, compute_bucket
from core.pdf_support import _compute_valuation_pdf_etag, _fmt_zar, _pdf_http, _prefetch_pdf_images
from core.stored_documents import audience, fingerprint, stored_pdf
from core.tenancy import owns
from pdf_documents.reconditioning import _build_reconditioning_pdf
from pdf_documents.profit import _build_profit_pdf

router = APIRouter()
# Bump when what a builder renders changes other than through its code (core.stored_documents.BUILDER_CODE covers
# code changes), so stored copies are rebuilt (#383). The valuation PDF's is core.pdf_support.VALUATION_PDF_VERSION.
PROFIT_PDF_VERSION = "2026-12-07"
RECONDITIONING_PDF_VERSION = "2026-12-07"
# Stored PDFs (core/stored_documents) are private to the caller: never kept by a browser or proxy cache.
PDF_HEADERS = {"Cache-Control": "private, no-store, max-age=0"}


async def _readable(sub_id: str, user: dict, allowed=owns) -> dict:
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if not await allowed(user, sub):
        raise HTTPException(403, "Not authorized")
    # The PDFs print the photos as uploaded (core/photo_store), under the record's old field names, so a stored copy's
    # fingerprint is the same as before they moved.
    from core import photo_store
    return await photo_store.with_originals(sub)


async def _admin_or_owner(user: dict, sub: dict) -> bool:
    return user.get("role") == "admin" or await owns(user, sub)


async def _profit(sub_id: str, user: dict) -> tuple:
    """Restricted to the owning dealership (dealer or their teammates) and admin. Pricing agents are blocked even if
    they have a query token that grants cover access."""
    sub = await _readable(sub_id, user, _admin_or_owner)
    deal = sub.get("deal") or {}
    if _compute_deal_profit(deal).get("profit_zar") is None:
        raise HTTPException(400, "Enter the purchase, recon and sale figures first.")
    return "owner", fingerprint(PROFIT_PDF_VERSION, sub=sub, deal=deal), lambda: _build_profit_pdf(sub, deal), sub


@router.get("/submissions/{sub_id}/profit-analysis.pdf")
async def download_profit_analysis_pdf(
    sub_id: str,
    current: dict = Depends(get_user_flexible),
):
    """Downloadable profit-analysis PDF (see _profit for who may have it)."""
    aud, fp, build, sub = await _profit(sub_id, current)
    try:  # stored and reused like the valuation (#383)
        pdf_bytes = await stored_pdf(sub_id, "profit", aud, fp, build, requested_by=current,
                                     recheck=lambda u: _profit(sub_id, u))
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


async def _valuation(sub_id: str, user: dict) -> tuple:
    # Note: keep the `photos` field — the new PDF renderer embeds all 5 main
    # photos in the document, matching the on-screen valuation.
    sub = await _readable(sub_id, user)
    # Aug 2026 business rule: the owning dealer can download a
    # snapshot PDF at any time, regardless of whether TradeAPP has
    # priced the vehicle yet. Non-priced submissions render with a
    # "PRICE PENDING" watermark inside the PDF (see
    # `_build_valuation_pdf`).

    # If the submission has moved to the "archived" bucket, we STILL let
    # the owner download a snapshot PDF (they can't access the live
    # detail screen anymore, but the PDF is a permanent historical
    # record). The renderer stamps a red "SUBMISSION EXPIRED" banner
    # on page 1 so the dealer knows they're looking at a snapshot.
    expired = compute_bucket(sub) == "archived"

    reports = await db.report_orders.find(
        {"submission_id": sub_id}, {"_id": 0}
    ).sort("ordered_at", 1).to_list(50)

    # Feb 2026 — Covers Received section. Live counter-offers from
    # other dealers (declined offers are filtered out so the PDF only
    # surfaces offers the owner could still act on).
    cover_offers = await db.cover_offers.find(
        {"submission_id": sub_id, "declined": {"$ne": True}, "status": {"$ne": "declined"}},  # the owner's decline (#442)
        {"_id": 0},
    ).sort("created_at", -1).to_list(50)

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
    if submitter:  # the profile picture as uploaded, from the photo store (#585): the same record as before it moved
        from core import user_photos
        submitter = {**await user_photos.originals(submitter_id, ("profile_pic",)), **submitter}
    fp = _compute_valuation_pdf_etag(sub, reports, cover_offers, expired=expired, submitter=submitter, dealership=dealership)
    return "owner", fp, lambda: _build_valuation_pdf(sub, reports, expired=expired, cover_offers=cover_offers,
                                                     submitter=submitter, dealership=dealership), sub


async def _cover_valuation(sub_id: str, user: dict) -> tuple:
    from core import cover_view, photo_store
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
    fp = _compute_valuation_pdf_etag(sub, reports, [], expired=expired)
    return audience(False, user), fp, lambda: _build_valuation_pdf(sub, reports, expired=expired, cover_agent=True), sub


async def _valuation_response(sub_id: str, current: dict, prepare) -> Response:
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
    try:
        pdf_bytes = await stored_pdf(sub_id, "valuation", aud, fp, build, requested_by=current,
                                     recheck=lambda u: prepare(sub_id, u))
    except HTTPException:
        raise
    except Exception:
        logger.exception("PDF generation failed")
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeAPP.") from None

    filename = f"TradeAPP_Trust_Report_{sub.get('reference') or sub_id}.pdf".replace(" ", "_")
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
    return await _valuation_response(sub_id, current, _valuation)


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
    return "owner", fingerprint(RECONDITIONING_PDF_VERSION, sub=sub), lambda: _build_reconditioning_pdf(sub), sub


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
                                     recheck=lambda u: _reconditioning(sub_id, u))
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
