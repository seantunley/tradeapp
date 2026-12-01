"""Downloadable PDFs for a submission: the valuation, the reconditioning sheet and the profit analysis."""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import RedirectResponse, Response
from pdf_valuation import _build_valuation_pdf

from core.auth import get_user_flexible
from core.config import logger
from core.db import db
from core.dealerships import _get_user_dealership_id
from core.deals import _compute_deal_profit, compute_bucket
from core.pdf_support import _compute_valuation_pdf_etag, _fmt_zar, _pdf_http, _prefetch_pdf_images
from core.storage import upload_pdf_bytes_to_cloudinary
from core.tenancy import owns
from pdf_documents.reconditioning import _build_reconditioning_pdf
from pdf_documents.profit import _build_profit_pdf

router = APIRouter()


@router.get("/submissions/{sub_id}/profit-analysis.pdf")
async def download_profit_analysis_pdf(
    sub_id: str,
    current: dict = Depends(get_user_flexible),
):
    """Downloadable profit-analysis PDF. Restricted to the owning
    dealership (dealer or their teammates) and admin. Pricing agents are
    blocked even if they have a query token that grants cover access."""
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if current.get("role") != "admin":
        my_dship = await _get_user_dealership_id(current)
        same_dship = sub.get("dealership_id") and sub.get("dealership_id") == my_dship
        legacy_owner = sub.get("dealer_id") == current.get("id")
        if not (same_dship or legacy_owner):
            raise HTTPException(403, "Not authorized")
    deal = sub.get("deal") or {}
    profit = _compute_deal_profit(deal)
    if profit.get("profit_zar") is None:
        raise HTTPException(400, "Enter the purchase, recon and sale figures first.")
    try:
        pdf_bytes = await _build_profit_pdf(sub, deal)
    except Exception as e:
        logger.exception("Profit PDF generation failed")
        raise HTTPException(500, f"Failed to generate PDF: {e}")
    filename = f"profit_analysis_{sub.get('reference') or sub_id}.pdf".replace(" ", "_")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@router.get("/submissions/{sub_id}/valuation.pdf")
async def download_valuation_pdf(sub_id: str, current: dict = Depends(get_user_flexible)):
    # Note: keep the `photos` field — the new PDF renderer embeds all 5 main
    # photos in the document, matching the on-screen valuation.
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if not await owns(current, sub):
        raise HTTPException(403, "Not authorized")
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
        {"submission_id": sub_id, "declined": {"$ne": True}},
        {"_id": 0},
    ).sort("created_at", -1).to_list(50)

    # ----- Smart cache (Feb 2026) ---------------------------------
    # Fingerprint the PDF-visible state. On a cache hit we 302 to the
    # Cloudinary URL where the previous bytes live. On a miss we build
    # fresh, upload (best-effort), and store the pointer back on the
    # submission doc. Any upload failure is logged but does NOT block
    # the download — stale cache is self-healing on next retry.
    from routes.submission_ai import current_ai_results
    sub = await current_ai_results(sub)  # never print an AI result whose inputs changed since it was made
    submitter_id = sub.get("submitted_by_user_id") or sub.get("dealer_id")
    submitter = await db.users.find_one(
        {"id": submitter_id}, {"_id": 0, "email": 1, "dealer_info": 1, "profile_pic": 1, "role": 1}
    ) if submitter_id else None
    dealership = await db.dealerships.find_one(
        {"id": sub["dealership_id"]}, {"_id": 0, "name": 1, "address": 1, "vat_no": 1, "company_reg_no": 1, "phone": 1, "email": 1}
    ) if sub.get("dealership_id") else None
    current_etag = _compute_valuation_pdf_etag(
        sub, reports, cover_offers, expired=expired, submitter=submitter, dealership=dealership,
    )
    cached_etag = sub.get("pdf_cache_etag")
    cached_url = sub.get("pdf_cache_url")
    if cached_etag == current_etag and cached_url:
        return RedirectResponse(url=cached_url, status_code=302)

    try:
        pdf_bytes = await _build_valuation_pdf(
            sub, reports, expired=expired, cover_offers=cover_offers,
        )
    except Exception as e:
        logger.exception("PDF generation failed")
        raise HTTPException(500, f"Failed to generate PDF: {e}")

    # Fire-and-forget cache write — never block the dealer's download.
    try:
        secure_url = await asyncio.to_thread(upload_pdf_bytes_to_cloudinary, 
            pdf_bytes,
            folder="fourbuy/pdf-cache/valuations",
            public_id=f"valuation_{sub['id']}",
        )
        if secure_url:
            await db.submissions.update_one(
                {"id": sub["id"]},
                {"$set": {
                    "pdf_cache_etag": current_etag,
                    "pdf_cache_url": secure_url,
                }},
            )
    except Exception:
        logger.exception("PDF cache write failed — serving fresh bytes anyway")

    filename = f"valuation_{sub.get('reference') or sub_id}.pdf".replace(" ", "_")
    # `inline` so mobile in-app browsers preview the PDF instead of prompting to
    # download. On the web/desktop flow the frontend fetches as a blob and
    # triggers a download link itself, so `inline` is fine for both cases.
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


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
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if not await owns(current, sub):
        raise HTTPException(403, "Not authorized")

    deal = sub.get("deal") or {}
    if deal.get("done") is not True:
        raise HTTPException(
            400,
            "Reconditioning sheet is available only after the deal has been marked as done.",
        )

    try:
        pdf_bytes = await _build_reconditioning_pdf(sub)
    except Exception as e:
        logger.exception("Reconditioning PDF generation failed")
        raise HTTPException(500, f"Failed to generate PDF: {e}")

    filename = f"reconditioning_{sub.get('reference') or sub_id}.pdf".replace(" ", "_")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )
