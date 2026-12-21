"""Downloadable PDFs for a submission: the valuation and the reconditioning sheet.

Each route's checks and reads are one function of (submission id, user) returning (audience, fingerprint, builder,
submission): run for the request, and again by core/stored_documents, with the user read afresh, before any stored
or new copy is served (#383)."""
from __future__ import annotations

import hashlib
import re
from functools import partial
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from billing import capture as billing_capture
from core.media_execution import checks as check_pool
from core.media_execution import reports as report_pool
from core.pdf_seal import SealError
from pdf_valuation import _build_valuation_pdf

from core import business_events, photo_store
from core.auth import get_current_user, get_user_flexible
from core.config import logger
from core.read_pair import read_pair
from core.db import db
from core.cover_certificates import certificate_for
from core.deals import compute_bucket
from core.pdf_support import _compute_valuation_pdf_etag
from core.stored_documents import fingerprint, stored_pdf
from core.tenancy import owns
from services.cartrust_ownership import HISTORY_IN_PROGRESS, submission_report_arriving
from pdf_documents.reconditioning import _build_reconditioning_pdf

router = APIRouter()
# Bump when what a builder renders changes other than through its code (core.stored_documents.BUILDER_CODE covers
# code changes), so stored copies are rebuilt (#383). The valuation PDF's is core.pdf_support.VALUATION_PDF_VERSION.
RECONDITIONING_PDF_VERSION = "2026-12-14-media-v1"
# A change to the projection (including image sanitisation) must also retire earlier covering copies.
COVER_VIEW_CODE = hashlib.sha256(
    (Path(__file__).resolve().parents[1] / "core" / "cover_view.py").read_bytes()
).hexdigest()
# Stored PDFs (core/stored_documents) are private to the caller: never kept by a browser or proxy cache.
PDF_HEADERS = {"Cache-Control": "private, no-store, max-age=0"}


async def _readable(sub_id: str, user: dict, allowed=owns) -> dict:
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if not await allowed(user, sub):
        raise HTTPException(403, "Not authorized")
    return sub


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

    async def orders():
        return await db.report_orders.find(
            {"submission_id": sub_id}, {"_id": 0}
        ).sort("ordered_at", 1).to_list(50)

    async def offers():
        if edition == "dealer-file":
            return await _dealer_file_covers(sub_id)
        # The historic report's version follows changes in the cover book, even though it prints no covers.
        return await db.cover_offers.find(
            {"submission_id": sub_id, "declined": {"$ne": True}, "status": {"$ne": "declined"}},
            {"_id": 0},
        ).sort("created_at", -1).to_list(50)

    if edition in (None, "dealer-file"):
        reports, cover_offers = await read_pair(db, orders, offers)
    else:
        reports, cover_offers = await orders(), []

    from routes.submission_ai import current_ai_results
    sub = await current_ai_results(sub)  # never print an AI result whose inputs changed since it was made
    # The submitter's and dealership's details the PDF prints (pdf_valuation/vehicle.py), read once: the fingerprint
    # and the builder get the same records, so a stored copy always matches its fingerprint.
    submitter_id = sub.get("submitted_by_user_id") or sub.get("dealer_id")
    # One fresh snapshot per prepare, including the final recheck. Never carry
    # descriptors or a submitter across requests or reuse the first snapshot.
    rows = await photo_store.media_snapshot(
        sub_id, submitter_id, car_fields=(*photo_store.FIELDS, photo_store.RECON),
        user_fields=("email", "dealer_info", "profile_pic", "role"), picture_fields=("profile_pic",),
        dealership_id=sub.get("dealership_id"),
        dealership_fields=("name", "address", "vat_no", "company_reg_no", "phone", "email"))
    dealership = rows.get("dealership", {})
    inputs, person, originals = await photo_store.pdf_inputs(
        sub, submitter_id, rows.get("submitter"), manifests=(rows.get("car", {}), rows.get("pictures", {})))
    fp = await check_pool.run(_compute_valuation_pdf_etag, inputs, reports, cover_offers,
                                 expired=expired, submitter=person, dealership=dealership)
    if edition:
        fp = fingerprint(edition, valuation=fp, **extras)

    async def build():
        car, requester = await originals()
        return await _build_valuation_pdf(car, reports, expired=expired, cover_offers=cover_offers,
                                          submitter=requester, dealership=dealership, **extras)

    return "owner", fp, build, sub


async def _cover_valuation(sub_id: str, user: dict) -> tuple:
    from core import cover_view
    from routes.cover import _DETAIL_FIELDS, _plate_for_cover, coverable_car, require_pricing_agent
    from routes.submission_ai import current_ai_results

    await require_pricing_agent(user)
    raw = await coverable_car(user, sub_id, projection={**_DETAIL_FIELDS, "unseen": 1})
    if raw is None:
        raise HTTPException(404, "This vehicle isn't available in Give cover.")
    certificate = await certificate_for(user, raw)
    expired = False  # certificate_for refuses archived/concluded cars; no expired snapshot edition.
    raw = await current_ai_results(raw)
    media, load = await photo_store.cover_pdf_inputs(raw)
    orders = await db.report_orders.find({"submission_id": sub_id}, cover_view.COVER_ORDER_FIELDS) \
        .sort("ordered_at", 1).to_list(50)
    reports = cover_view.report_orders(orders, user["id"])

    def project(car):
        sub = {**cover_view.for_cover_agent(car, user["id"]), **_plate_for_cover(car)}
        if car.get("unseen") is True:
            sub["unseen"] = True
        # Only the report's own cleaner sees ownership details (#1124).
        kct = (car.get("reports") or {}).get("kredo_cartrust")
        if isinstance(kct, dict):
            sub["reports"] = {**(sub.get("reports") or {}), "kredo_cartrust": kct}
        return sub

    # No display reads or pixel conversions before the cache lookup, even for legacy inline photos.
    # Hash their exact positions too. A projection can omit an entire recon row with no other fields.
    base = dict(raw)
    inline = {k: base.pop(k) for k in ("photos", "submitter_profile_pic", "submitter_cover_photo") if k in base}
    if isinstance(base.get("reconditioning_items"), list):
        inline["reconditioning_items"] = base.pop("reconditioning_items")
    sub = project(base)

    def identity():
        valuation = _compute_valuation_pdf_etag(sub, reports, [], expired=expired)
        return fingerprint("cover-certificate-v1", projection=COVER_VIEW_CODE, valuation=valuation,
                           media=media, inline=inline, certificate=certificate)

    fp = await check_pool.run(identity)

    async def build():
        pdf_sub = await report_pool.run(project, await load())
        return await _build_valuation_pdf(pdf_sub, reports, expired=expired, cover_agent=True, certificate=certificate)

    return f"cover:{certificate['dealership_id']}:{user['id']}", fp, build, {"reference": sub.get("reference"), "certificate": certificate}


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
    # Only a first delivery during processing hours can block the report.
    held = await db.submissions.find_one({"id": sub_id}, {"_id": 0, **{f"reports.kredo_cartrust.{k}": 1 for k in (
        "status", "ordered_at", "ownership_status", "hold.open", "hold.phase", "hold.resumes_at",
        "hold.due_at", "hold.deadline_at")}})
    report = ((held or {}).get("reports") or {}).get("kredo_cartrust") or {}
    if submission_report_arriving(report.get("status"), report.get("ordered_at"), report.get("ownership_status"),
                        hold=report.get("hold")):
        raise HTTPException(409, HISTORY_IN_PROGRESS)
    try:
        kind = f"valuation:{edition}" if edition else "valuation"
        pdf_bytes = await stored_pdf(sub_id, kind, aud, fp, build, requested_by=current,
                                     recheck=lambda u: prepare(sub_id, u), check_when_disabled=True,
                                     persist=edition != "cover-certificate")
    except HTTPException:
        raise
    except photo_store.Incomplete:
        # Use the authorised record's internal key, never the request URL or a photo grant.
        record = sub_id if re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", sub_id) else "unknown"
        logger.exception("Trust Report media incomplete for submission %s", record)
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeAPP.") from None
    except Exception:
        logger.exception("PDF generation failed")
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeAPP.") from None
    if bill:  # the car's own dealership, the first time any dealer version is built: once per car (billing, #863)
        await billing_capture.trust_report({"id": sub_id, "dealership_id": sub.get("dealership_id")}, current)

    suffix = {"customer-offer": "_Customer_Offer", "dealer-file": "_Dealer_File"}.get(edition, "")
    reference = re.sub(r"[^A-Za-z0-9._-]+", "_", str(sub.get("reference") or sub_id))
    certificate = sub.get("certificate")
    if certificate:
        # Authorise a release against the live cover and write the sensitive download
        # audit durably. Never reuse an earlier signed download link or cached grant.
        from core.auth import reload_user
        from routes.cover import _DETAIL_FIELDS, coverable_car, require_pricing_agent
        fresh_user = await reload_user(current)
        await require_pricing_agent(fresh_user)
        fresh_car = await coverable_car(fresh_user, sub_id, projection={**_DETAIL_FIELDS, "unseen": 1})
        if fresh_car is None:
            raise HTTPException(404, "This vehicle isn't available in Give cover.")
        if await certificate_for(fresh_user, fresh_car) != certificate:
            raise HTTPException(409, "Your cover changed. Download the updated certificate.")
        async with business_events.change():
            await business_events.emit("document.cover_certificate_downloaded", "Cover certificate download authorised",
                                       "cover_offers", certificate["id"],
                                       dealership_id=certificate["dealership_id"], submission_id=sub_id,
                                       price_zar=certificate["price_zar"], cover_at=certificate["at"], fingerprint=fp)
    filename = (f"TradeAPP_Cover_Certificate_{reference}.pdf" if certificate
                else f"TradeAPP_Trust_Report_{reference}{suffix}.pdf")
    # Owner PDFs keep the inline response. Private certificates are attachments only.
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'{"attachment" if certificate else "inline"}; filename="{filename}"', **PDF_HEADERS},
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
@router.get("/cover/submissions/{sub_id}/cover-certificate.pdf")
async def download_cover_trust_report(sub_id: str, current: dict = Depends(get_current_user)):
    """Private certificate; the legacy URL is equally gated and never returns an original report."""
    return await _valuation_response(sub_id, current, _cover_valuation, edition="cover-certificate")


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
