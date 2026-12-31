"""Downloadable PDFs for a submission: the valuation and the reconditioning sheet.

Each route's checks and reads are one function of (submission id, user) returning (audience, fingerprint, builder,
submission): run for the request, and again by core/stored_documents, with the user read afresh, before any stored
or new copy is served (#383)."""
from __future__ import annotations

import asyncio
import hashlib
import re
from functools import partial
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel
from billing import capture as billing_capture
from core.media_execution import checks as check_pool
from core.media_execution import reports as report_pool
from core.pdf_seal import SealError
from pdf_valuation import _build_valuation_pdf

import docstore
from core import business_events, photo_store, report_carry, trust_sections
from core.auth import get_current_user, get_user_flexible, is_manager
from core.config import logger
from core.read_pair import read_pair
from core.db import db
from core.cover_certificates import certificate_for
from core.deals import compute_bucket
from core.pdf_support import _compute_valuation_pdf_etag
from core.report_catalog import NOT_SAVED, SHOWN_FIELDS, shown_orders
from core.stored_documents import fingerprint, stored_pdf
from core.tenancy import owns
from services.cartrust_ownership import HISTORY_IN_PROGRESS, can_reorder, submission_report_arriving
from pdf_documents.reconditioning import _build_reconditioning_pdf
from routes import report_ai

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
TYRES_IN_PROGRESS = ("This report is in progress: the tyres and recall analysis is still being made. It is usually "
                     "ready within a few minutes.")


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


async def _valuation(sub_id: str, user: dict, *, edition: str | None = None, include_offer: bool = True,
                     include_covers: bool = True, include_external: bool = False, leave_out: tuple = ()) -> tuple:
    # Note: keep the `photos` field — the new PDF renderer embeds all 5 main
    # photos in the document, matching the on-screen valuation.
    sub = await _readable(sub_id, user)
    extras = {"customer_copy": edition != "dealer-file"}
    if edition:
        amount, recorded_at = _saved_offer(sub) if include_offer else (None, None)
        if edition == "customer-offer" and amount is None:
            raise HTTPException(409, "Record My Offer or continue with the standard Trust Report.")
        extras.update(offer_zar=amount, offer_at=recorded_at, dealer_file=edition == "dealer-file")
    if edition == "dealer-file" and not (include_covers or include_external):
        raise HTTPException(400, "Choose which covers the Dealer File shows.")
    if include_external:
        # External covers are for the managers of the car's own dealership (#1478); _readable has checked the dealership.
        if user.get("role") != "dealer" or not is_manager(user):
            raise HTTPException(403, "Only dealership managers can include external covers.")
        from routes.external_covers import report_covers
        extras["external_covers"] = await report_covers(sub)
        if not extras["external_covers"]:
            raise HTTPException(409, "This vehicle has no external covers now. Refresh the vehicle and try again.")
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
            shown_orders(sub_id), SHOWN_FIELDS
        ).sort("ordered_at", 1).to_list(50)

    async def offers():
        if edition == "dealer-file":
            return await _dealer_file_covers(sub_id) if include_covers else None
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
        fp = fingerprint(edition, valuation=fp, covers_listed=cover_offers is not None, **extras)
    sections = trust_sections.bought(sub, reports)  # from the car and its orders, both in the fingerprint (#1479)
    # Switched off for this PDF only, and named in it (#1649). Only what the full copy would print: a report the car
    # doesn't have, or a tyres analysis that went out of date (current_ai_results dropped it), wasn't the dealer's doing.
    omitted = [c for c in trust_sections.SECTIONS if c in leave_out and c in sections
               and trust_sections.has(c, {**sub, "tyres_current": True}, reports)]
    left_out = [trust_sections.LABELS[c] for c in omitted]
    if omitted:
        sections -= set(omitted)
        fp = fingerprint("left-out", valuation=fp, left_out=left_out)

    async def build():
        car, requester = await originals()
        return await _build_valuation_pdf(car, reports, expired=expired, cover_offers=cover_offers,
                                          submitter=requester, dealership=dealership, sections=sections,
                                          left_out=left_out, **extras)

    return "owner", fp, build, sub


async def _cover_valuation(sub_id: str, user: dict) -> tuple:
    from core import cover_view
    from routes.cover import _DETAIL_FIELDS, _plate_for_cover, coverable_car, require_pricing_agent
    from routes.submission_ai import current_ai_results

    await require_pricing_agent(user)
    raw = await coverable_car(user, sub_id, projection={**_DETAIL_FIELDS, "unseen": 1, trust_sections.FIELD: 1})
    if raw is None:
        raise HTTPException(404, "This vehicle isn't available in Give cover.")
    certificate = await certificate_for(user, raw)
    expired = False  # certificate_for refuses archived/concluded cars; no expired snapshot edition.
    raw = await current_ai_results(raw)
    media, load = await photo_store.cover_pdf_inputs(raw)
    orders = await db.report_orders.find(shown_orders(sub_id), cover_view.COVER_ORDER_FIELDS) \
        .sort("ordered_at", 1).to_list(50)
    reports = cover_view.report_orders(orders, user["id"])
    # The report sections the owner bought: the covering dealers' copy prints the same ones, still free (#1479).
    sections = trust_sections.bought(raw, orders)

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
                           media=media, inline=inline, certificate=certificate, sections=sorted(sections))

    fp = await check_pool.run(identity)

    async def build():
        pdf_sub = await report_pool.run(project, await load())
        return await _build_valuation_pdf(pdf_sub, reports, expired=expired, cover_agent=True, certificate=certificate,
                                          sections=sections)

    return f"cover:{certificate['dealership_id']}:{user['id']}", fp, build, {"reference": sub.get("reference"), "certificate": certificate}


async def _valuation_response(sub_id: str, current: dict, prepare, *, edition: str | None = None,
                              bill: bool = False) -> Response:
    # With STORED_DOCUMENTS_ENABLED, stored on the car's record, versioned (#383): a kept copy is served while
    # nothing it was built from has changed, otherwise a new version is built and kept beside it. A legacy `pdf_cache_url` (an externally hosted
    # copy from before) is never followed.
    try:
        aud, fp, build, sub = await prepare(sub_id, current)
    except SealError:
        # The sealing certificate is configured and cannot be used (review of #492): nothing is served, and no stored
        # copy is looked up, because the fingerprint that would find it includes the certificate.
        logger.exception("the Trust Report cannot be sealed")
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeApp.") from None
    # Only a first delivery during processing hours can block the report.
    held = await db.submissions.find_one({"id": sub_id}, {"_id": 0, **{f"reports.kredo_cartrust.{k}": 1 for k in (
        "status", "ordered_at", "ownership_status", "hold.open", "hold.phase", "hold.resumes_at",
        "hold.due_at", "hold.deadline_at")}})
    report = ((held or {}).get("reports") or {}).get("kredo_cartrust") or {}
    if submission_report_arriving(report.get("status"), report.get("ordered_at"), report.get("ownership_status"),
                        hold=report.get("hold")):
        raise HTTPException(409, HISTORY_IN_PROGRESS)
    # A picked tyres and recall analysis still being made (#1479): the report waits for it, as for the history.
    if await db.report_ai_jobs.find_one({"id": trust_sections.TYRES_JOB.format(sub_id), "status": "pending"},
                                        {"_id": 0, "id": 1}):
        raise HTTPException(409, TYRES_IN_PROGRESS)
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
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeApp.") from None
    except Exception:
        logger.exception("PDF generation failed")
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeApp.") from None
    if bill:  # the car's own dealership, the first time any dealer version is built: once per car (billing, #863)
        car = {"id": sub_id, "report_car_id": sub.get("report_car_id")}  # an edited car is the same car (#1499)
        await billing_capture.trust_report({"id": report_carry.charge_id(car), "dealership_id": sub.get("dealership_id")},
                                           current)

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
    filename = (f"TradeApp_Cover_Certificate_{reference}.pdf" if certificate
                else f"TradeApp_Trust_Report_{reference}{suffix}.pdf")
    # Owner PDFs keep the inline response. Private certificates are attachments only.
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'{"attachment" if certificate else "inline"}; filename="{filename}"', **PDF_HEADERS},
    )


ReportSection = Literal[trust_sections.SECTIONS]
# Reports the dealer switched off for this PDF (#1649), as ?leave_out=accident&leave_out=tyres.
LEAVE_OUT = Query(default=[], max_length=len(trust_sections.SECTIONS))


@router.get("/submissions/{sub_id}/valuation.pdf")
async def download_valuation_pdf(sub_id: str, leave_out: list[ReportSection] = LEAVE_OUT,
                                 current: dict = Depends(get_user_flexible)):
    """The owning dealership's Trust Report, including archived snapshots. Use leave_out to omit a report the car has:
    the PDF names it as left out."""
    return await _valuation_response(sub_id, current, partial(_valuation, leave_out=tuple(leave_out)), bill=True)


@router.get("/submissions/{sub_id}/valuation-with-offer.pdf")
async def download_valuation_with_offer(sub_id: str, leave_out: list[ReportSection] = LEAVE_OUT,
                                        current: dict = Depends(get_user_flexible)):
    """The owning dealership's customer copy with its saved purchase offer. leave_out: as valuation.pdf."""
    prepare = partial(_valuation, edition="customer-offer", leave_out=tuple(leave_out))
    return await _valuation_response(sub_id, current, prepare, edition="customer-offer", bill=True)


@router.get("/submissions/{sub_id}/valuation-dealer-file.pdf")
async def download_valuation_dealer_file(sub_id: str, include_offer: bool = True, include_covers: bool = True,
                                         include_external: bool = False, leave_out: list[ReportSection] = LEAVE_OUT,
                                         current: dict = Depends(get_user_flexible)):
    """The owning dealership's internal copy with all covers. Use include_offer=false to omit the purchase offer,
    include_covers=false to omit the TradeApp covers and include_external=true to add the external covers (managers).
    leave_out: as valuation.pdf."""
    prepare = partial(_valuation, edition="dealer-file", include_offer=include_offer, include_covers=include_covers,
                      include_external=include_external, leave_out=tuple(leave_out))
    return await _valuation_response(sub_id, current, prepare, edition="dealer-file", bill=True)


@router.get("/cover/submissions/{sub_id}/trust-report.pdf")
@router.get("/cover/submissions/{sub_id}/cover-certificate.pdf")
async def download_cover_trust_report(sub_id: str, current: dict = Depends(get_current_user)):
    """Private certificate; the legacy URL is equally gated and never returns an original report."""
    return await _valuation_response(sub_id, current, _cover_valuation, edition="cover-certificate")


# ---- The Trust Report's reports: the dealer's pick list (owner, 23 Dec 2026, #1479) ----

class TrustReportPicks(BaseModel):
    sections: list[ReportSection] = []


# A failed order, in the dealer's words: never the supplier's text (CLAUDE.md, "No data-source names").
_PICK_FAILED = {404: "No records were found for this car. Nothing was charged.",
                409: "This report is already being ordered for this car.",
                503: "This report isn't available right now. Nothing was charged."}
_PICK_FAILED_OTHER = "This report couldn't be ordered just now. Nothing was charged. Please try again later."


async def _pick_state(sub_id: str, user: dict) -> tuple:
    """The car (only what the pick list reads), its orders' types and states, and its picked analysis job's state."""
    found, orders, jobs = await docstore.read_together(db, [
        ("submissions", {"id": sub_id}), ("report_orders", shown_orders(sub_id)),
        ("report_ai_jobs", {"id": trust_sections.TYRES_JOB.format(sub_id)}),
    ], projections=[trust_sections.PROJECTION, {"_id": 0, "type": 1, "status": 1}, {"_id": 0, "status": 1}])
    if not found:
        raise HTTPException(404, "Valuation not found")
    sub, orders = found[0], orders[:50]
    if not await owns(user, sub):
        raise HTTPException(403, "Not authorized")
    status = jobs[0].get("status") if jobs else None
    if status != "pending":  # being made: arriving, whatever is stored
        from routes.submission_ai import analysis_current
        sub["tyres_current"] = await analysis_current(sub)
    return sub, orders, status


@router.get("/submissions/{sub_id}/trust-report/sections")
async def trust_report_sections(sub_id: str, current: dict = Depends(get_current_user)):
    """The Trust Report's reports for the car's own dealership: each one included, arriving, available or unavailable
    (with the reason). A status read: it never orders or charges anything, and shows no prices.

    Response: {"sections": [{"code", "label", "detail", "state", "reason"?}], "arriving": bool}"""
    return trust_sections.view(*await _pick_state(sub_id, current))


@router.post("/submissions/{sub_id}/trust-report/sections")
async def order_trust_report_sections(sub_id: str, payload: TrustReportPicks,
                                      current: dict = Depends(get_current_user)):
    """Order the picked reports for the car's Trust Report (#1479). A report the car already has is reused: no
    supplier call, charged once if it isn't in this Trust Report yet. Any other goes through its own order flow and its
    own claim, so it is never paid for twice. One request per car at a time. Blocked while the dealership is on hold
    (billing.suspension). Request: {"sections": [codes]}. Response: as the GET, with "errors": {code: message}."""
    if current.get("role") == "admin":
        raise HTTPException(403, "Admins cannot order reports on behalf of a dealer. The dealer must place the "
                                 "order themselves.")
    await _pick_state(sub_id, current)  # the car's own dealership, before anything else
    picks = [c for c in trust_sections.SECTIONS if c in payload.sections]
    errors: dict = {}
    if picks:
        from routes.submission_ai import _one_at_a_time
        errors = await _one_at_a_time(sub_id, "trust_report_order", current,
                                      lambda: _order_picks(sub_id, picks, current))
    return {**trust_sections.view(*await _pick_state(sub_id, current)), "errors": errors}


async def _order_picks(sub_id: str, picks: list, current: dict) -> dict:
    from routes.cartrust import NOT_CONFIRMED
    await report_carry.refuse_replaced(sub_id)
    sub, orders, job = await _pick_state(sub_id, current)
    states = {r["code"]: r for r in trust_sections.view(sub, orders, job)["sections"]}
    errors: dict = {}
    reuse: set = set()
    flows: dict = {}
    for code in picks:
        state = states[code]
        if state["state"] == "unavailable":
            errors[code] = state["reason"]
        elif state["state"] in ("included", "arriving"):
            continue
        elif code == "tyres":
            if _both_current(sub):
                reuse.add(code)
            else:  # none, one, or made before the car's details changed; not charged again if it was bought
                flows[code] = _pick_tyres(sub_id, current, "tyres" not in trust_sections.bought(sub, orders))
        elif code in trust_sections.OWNERSHIP:
            continue  # below: one supplier call for both
        elif trust_sections.has(code, sub, orders):
            reuse.add(code)
        else:
            flows[code] = _pick_report(code, sub, current)
    owned = [c for c in trust_sections.OWNERSHIP if c in picks and c not in errors
             and states[c]["state"] not in ("included", "arriving")]
    if owned:
        flows["ownership" if "ownership" in owned else "finance"] = _pick_ownership(sub, owned, current)
    results = dict(zip(flows, await asyncio.gather(*flows.values(), return_exceptions=True)))
    delivered: set = set()
    for code, result in results.items():
        codes = owned if code in trust_sections.OWNERSHIP else [code]
        if isinstance(result, BaseException):
            status = getattr(result, "status_code", None)
            logger.warning("Trust Report pick %s on %s failed (%s)", code, sub_id, status or type(result).__name__)
            detail = getattr(result, "detail", None)  # ours, when it was sent but not confirmed, or not saved (#1499)
            errors.update(dict.fromkeys(codes, detail if detail in (NOT_CONFIRMED, NOT_SAVED)
                                        else _PICK_FAILED.get(status, _PICK_FAILED_OTHER)))
        else:
            delivered |= set(result.get("delivered", ()))
    if await _keep_picks(sub, reuse, delivered, current):
        errors["tyres"] = "This car's details changed while the reports were ordered. Please pick this report again."
    return errors


async def _pick_report(code: str, sub: dict, current: dict) -> dict:
    """Accident, spec or service: the report's own order route (its checks, claim, delivery and charge)."""
    sub_id = sub["id"]
    if code == "accident":
        from routes.kredo_vin_history import KredoVinHistoryRequest, kredo_vin_history
        await kredo_vin_history(KredoVinHistoryRequest(vin=sub.get("vin") or "", submission_id=sub_id), current)
    else:
        from routes.vehicle_reports import ReportOrderCreate, order_submission_report
        kind = trust_sections.spec_type(sub) if code == "spec" else trust_sections.service_type(sub)
        await order_submission_report(sub_id, ReportOrderCreate(type=kind), current)
    return {"delivered": [code]}


def _both_current(sub: dict) -> bool:
    return bool(sub.get("tyre_estimate") and sub.get("vehicle_insights") and sub.get("tyres_current"))


async def _pick_tyres(sub_id: str, current: dict, charge: bool) -> dict:
    await report_ai.request(sub_id, current, charge)  # made in the background; charged and kept when it is delivered
    return {}


async def _pick_ownership(sub: dict, codes: list, current: dict) -> dict:
    """Ownership and finance history: one supplier call delivers both. Added to the car's order (on its way or
    delivered: cartrust.add_sections, which charges a delivered one), or ordered through its own flow and claim, as is
    one the supplier never answered (#1499)."""
    from routes import cartrust
    again = can_reorder((sub.get("reports") or {}).get("kredo_cartrust"))
    if again or not await cartrust.add_sections(sub["id"], tuple(codes), current):
        await cartrust.order_ownership(cartrust.KredoCartrustOrderRequest(submission_id=sub["id"]), current,
                                       sections=tuple(codes))
    return {}


async def _keep_picks(sub: dict, reuse: set, delivered: set, current: dict) -> bool:
    """Store the bought sections on the car (a union: never removes one) and charge each reused report that isn't in
    the Trust Report yet, in one write. A car from before #1479 keeps what it already printed (trust_sections.legacy).
    Accident, spec and service were charged by their own delivery; ownership and finance history live on their order
    (cartrust.add_sections). True when the tyres and recall analysis was left out: the car changed or went since it was
    checked, so it is neither kept nor charged. Everything is decided on the car's locked row, so no edit can come
    between the check and the charge (#1488 review); nothing under the lock calls a supplier."""
    if not (reuse or delivered):
        return False
    import docstore
    from routes.submission_ai import analysis_complete
    sub_id = sub["id"]
    await docstore.prepare(db, ("submissions", "report_orders", *billing_capture.tables()))
    async with docstore.transaction(db):
        fresh = (await db.submissions.find_locked({"id": sub_id}, trust_sections.PROJECTION) or [None])[0]
        if fresh is None:
            return "tyres" in reuse
        changed = "tyres" in reuse and not await analysis_complete(fresh)
        if changed:
            reuse = reuse - {"tyres"}
            if not (reuse or delivered):
                return True
        orders = await db.report_orders.find({"submission_id": sub_id}, {"_id": 0, "type": 1, "status": 1}).to_list(50)
        charge = reuse - trust_sections.bought(fresh, orders)
        await db.submissions.update_one({"id": sub_id}, {"$addToSet": {trust_sections.FIELD: {
            "$each": sorted(reuse | delivered | trust_sections.legacy(fresh))}}})
        if "tyres" in charge:
            await trust_sections.charge("tyres", fresh, current)
    return changed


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
        raise HTTPException(500, "Failed to generate PDF. Please try again; if it keeps failing, contact TradeApp.") from None

    filename = f"reconditioning_{sub.get('reference') or sub_id}.pdf".replace(" ", "_")
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"', **PDF_HEADERS},
    )
