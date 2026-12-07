"""Reading CarTrust results: order status for a submission and the report PDF."""
from __future__ import annotations

import asyncio
import base64 as _base64
import threading
from typing import Any, Awaitable, Callable, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pdf_documents.cartrust import ReportEmpty, render_ownership_report
from services.cartrust_ownership import (MAX_PDF_BYTES, _derive_ownership_status, _derive_ownership_summary,
                                         _pdf_extract_ownership_summary, _pdf_has_ownership_rows)

from core import field_crypto
from services.cartrust_store import open_summary, payload_content, seal_summary
from core.auth import get_current_user, get_user_flexible, reload_user
from core.config import logger
from core.cover_view import ownership_report_view
from core.db import db
from core.tenancy import owns

router = APIRouter()


@router.get("/kredo/cartrust/status/{submission_id}")
async def kredo_cartrust_status(
    submission_id: str,
    current: dict = Depends(get_current_user),
):
    """Poll the current CarTrust order status for a submission."""
    sub = await db.submissions.find_one({"id": submission_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if current.get("role") != "admin":
        if not await owns(current, sub):
            raise HTTPException(403, "You cannot view a report for another dealership")
    report = ((sub.get("reports") or {}).get("kredo_cartrust") or None)
    if not report:
        return {"status": "not_ordered", "report": None}
    # Ownership-status derivation. Two triggers:
    #   1) Backfill for reports that landed before we started stamping
    #      the field (missing entirely).
    #   2) Re-derive on every poll WHILE status stays "pending" — Kredo
    #      sometimes fulfils the NaTIS owners query via a follow-up
    #      webhook that updates callback_payload in place. Re-running
    #      the derivation is cheap (pure Python over the stored blob)
    #      and lets the client detect the pending → populated flip
    #      without waiting for a new webhook to also stamp the field.
    #
    # Aug 2026 refinement: on FB-000155-style reports Kredo delivers
    # the owner history in the PDF but leaves the JSON block full of
    # "No Record Found" markers. If the JSON derivation says pending
    # we also scan the stored PDF text — presence of "Ownership
    # History / TITLE_HOLDER / CURRENT OWNER" markers means the
    # backfill has landed even if the JSON never got updated.
    if report.get("status") == "completed":
        cb = report.get("callback_payload") or {}
        current_ownership = report.get("ownership_status")
        should_derive = cb and (
            not current_ownership or current_ownership == "pending"
        )
        if should_derive:
            derived = _derive_ownership_status(cb)
            # Fall-back: if JSON still says pending, try the PDF text.
            if derived == "pending":
                pdf_b64 = report.get("pdf_b64")
                if pdf_b64:
                    try:
                        pdf_bytes = _decode(pdf_b64) or b""  # bounded (#404 review)
                        if await asyncio.to_thread(_pdf_has_ownership_rows, pdf_bytes):
                            derived = "populated"
                    except Exception:
                        logger.exception("cartrust status: PDF ownership scan failed")
            if derived != current_ownership:
                report["ownership_status"] = derived
                update_set: dict[str, Any] = {
                    "reports.kredo_cartrust.ownership_status": derived
                }
                # When we flip to populated, also derive & persist the
                # owner-history peek (count + last change) so the UI can
                # render it inline. JSON first, PDF fallback.
                if derived == "populated":
                    summary = _derive_ownership_summary(cb)
                    # Always try the PDF — it's the only place Kredo
                    # ships the full ownership timeline. Merge whichever
                    # fields the PDF fills that JSON left empty.
                    if (
                        summary.get("count") is None
                        or summary.get("last_change") is None
                        or not summary.get("timeline")
                    ):
                        pdf_b64 = report.get("pdf_b64")
                        if pdf_b64:
                            try:
                                pdf_bytes = _decode(pdf_b64) or b""  # bounded (#404 review)
                                pdf_summary = await asyncio.to_thread(_pdf_extract_ownership_summary, pdf_bytes)
                                if summary.get("count") is None and pdf_summary.get("count"):
                                    summary["count"] = pdf_summary["count"]
                                if summary.get("last_change") is None and pdf_summary.get("last_change"):
                                    summary["last_change"] = pdf_summary["last_change"]
                                if not summary.get("timeline") and pdf_summary.get("timeline"):
                                    summary["timeline"] = pdf_summary["timeline"]
                            except Exception:
                                logger.exception("cartrust status: PDF ownership summary scan failed")
                    report["ownership_summary"] = summary
                    update_set["reports.kredo_cartrust.ownership_summary"] = seal_summary(summary)  # sealed (#466)
                await db.submissions.update_one(
                    {"id": submission_id},
                    {"$set": update_set},
                )
        # Legacy backfill: reports that were already `populated` from a
        # prior callback (predating the owner-history peek feature) still
        # need `ownership_summary` derived once so the card can render it.
        elif current_ownership == "populated" and cb and (
            not open_summary(report.get("ownership_summary"))  # stored sealed (#466)
            or not (open_summary(report.get("ownership_summary")) or {}).get("timeline")
        ):
            legacy_summary = open_summary(report.get("ownership_summary")) or _derive_ownership_summary(cb)
            if not isinstance(legacy_summary, dict):
                legacy_summary = _derive_ownership_summary(cb)
            # Ensure timeline key exists so the merge branch below is
            # consistent with fresh summaries.
            legacy_summary.setdefault("timeline", [])
            if (
                legacy_summary.get("count") is None
                or legacy_summary.get("last_change") is None
                or not legacy_summary.get("timeline")
            ):
                pdf_b64 = report.get("pdf_b64")
                if pdf_b64:
                    try:
                        pdf_bytes = _decode(pdf_b64) or b""  # bounded (#404 review)
                        pdf_summary = await asyncio.to_thread(_pdf_extract_ownership_summary, pdf_bytes)
                        if legacy_summary.get("count") is None and pdf_summary.get("count"):
                            legacy_summary["count"] = pdf_summary["count"]
                        if legacy_summary.get("last_change") is None and pdf_summary.get("last_change"):
                            legacy_summary["last_change"] = pdf_summary["last_change"]
                        if not legacy_summary.get("timeline") and pdf_summary.get("timeline"):
                            legacy_summary["timeline"] = pdf_summary["timeline"]
                    except Exception:
                        logger.exception("cartrust status: legacy PDF summary scan failed")
            report["ownership_summary"] = legacy_summary
            await db.submissions.update_one(
                {"id": submission_id},
                {"$set": {"reports.kredo_cartrust.ownership_summary": seal_summary(legacy_summary)}},
            )
    # A dealer gets what the app shows, never the vendor's PDF, callback, links or acknowledgement (#390 review).
    return {"status": report.get("status", "unknown"),
            "report": report if current.get("role") == "admin" else ownership_report_view(report)}


# Renders run in worker threads, at most RENDER_SLOTS at once; a request past that is told to try again (503), never
# queued. A slot is held until its worker thread really ends, even when the request times out or is cancelled (a
# thread can't be stopped), so a slow PDF can't pile up threads. RENDER_TIMEOUT_S bounds the whole build for the
# caller. Review of #404.
RENDER_SLOTS = 2
RENDER_TIMEOUT_S = 45
_render_slots = threading.BoundedSemaphore(RENDER_SLOTS)
MAX_PDF_B64 = MAX_PDF_BYTES * 4 // 3 + 4  # the stored base64 of a PDF at the limit; longer is not decoded
NO_STORE = {"Cache-Control": "private, no-store", "Pragma": "no-cache"}
REPORT_BUSY = "Ownership reports are busy just now. Please try again in a minute."
REPORT_FAILED = "The ownership report could not be built. Please try again; if it keeps failing, contact TradeAPP."
REPORT_EMPTY = "This ownership report holds no readable information, so it can't be shown. Please contact TradeAPP."


MAX_SEALED_PDF = MAX_PDF_B64 * 4 // 3 + 128  # a sealed PDF at the limit (field_crypto adds base64 and a header)


def _decode(b64: Any, field: str = field_crypto.CARTRUST_PDF) -> Optional[bytes]:
    """A stored vendor PDF (sealed at rest, #466, or plain from before): None when none is stored; b"" when it is over
    MAX_PDF_B64, corrupt or can't be opened (never decoded unbounded; a report then says its document could not be
    read)."""
    if not isinstance(b64, str) or not b64:
        return None
    if b64.startswith(field_crypto.PREFIX + ":"):
        if len(b64) > MAX_SEALED_PDF:
            logger.warning("cartrust: stored sealed PDF is %s characters, over the limit; not read", len(b64))
            return b""
        b64 = field_crypto.open_text(b64, field)
        if not b64:  # can't be opened: field_crypto logged why
            return b""
    if len(b64) > MAX_PDF_B64:
        logger.warning("cartrust: stored pdf_b64 is %s characters, over the limit; not read", len(b64))
        return b""
    try:
        return _base64.b64decode(b64)
    except Exception:  # noqa: BLE001
        logger.warning("cartrust: stored pdf_b64 is corrupt; rendering from the callback JSON only")
        return b""


def _render_in_slot(sub: dict, ct_raw, b64) -> bytes:
    try:  # the decode too runs only once a slot is held (#404 review)
        return render_ownership_report(sub, ct_raw, _decode(b64))
    finally:
        _render_slots.release()


def _open_in_slot(b64: Any, field: str) -> Optional[bytes]:
    try:  # runs in the worker, which releases the slot when it really ends (#404 review)
        return _decode(b64, field)
    finally:
        _render_slots.release()


async def _opened_in_slot(b64: Any, field: str) -> Optional[bytes]:
    """A stored supplier document opened (decrypted and decoded) as a render is (#472 review): in a render slot, never
    queued (503 when they are full); the worker owns the slot and releases it when it really ends, even after the
    caller times out (RENDER_TIMEOUT_S) or is cancelled."""
    if not _render_slots.acquire(blocking=False):
        raise HTTPException(503, REPORT_BUSY, headers={**NO_STORE, "Retry-After": "30"})
    try:
        fut = asyncio.get_running_loop().run_in_executor(None, _open_in_slot, b64, field)
    except BaseException:
        _render_slots.release()
        raise
    fut.add_done_callback(lambda f: f.cancelled() or f.exception())  # a late failure is not "never retrieved"
    try:
        return await asyncio.wait_for(asyncio.shield(fut), RENDER_TIMEOUT_S)
    except asyncio.TimeoutError:
        logger.warning("cartrust: opening a stored document passed %ss; the worker keeps its slot until it ends",
                       RENDER_TIMEOUT_S)
        raise HTTPException(503, REPORT_BUSY, headers={**NO_STORE, "Retry-After": "30"}) from None


async def certificate_pdf(report: dict) -> bytes:
    """The supplier's certificate (#471), stored sealed beside the report: admins only (checked by the caller). 404
    when none is stored, or it can't be opened (corrupt, or sealed under a key no longer listed)."""
    cert = await _opened_in_slot(report.get("certificate_b64"), field_crypto.CARTRUST_CERT)
    if not cert:
        raise HTTPException(404, "No certificate is stored for this report, or it can't be opened.", headers=NO_STORE)
    return cert


async def ownership_report_pdf(report: dict, sub: dict, original: bool = False) -> bytes:
    """TradeAPP's ownership report from a stored result (a submission's report, or a VIN order's ``result_data``),
    rendered from the stored vendor PDF and callback JSON (#390). ``original`` (admins only, checked by the caller)
    returns the vendor's own PDF instead, within the same size limit. 404 when neither is stored; 422 when neither
    holds a fact (fail closed); 503 when the render slots are full or the build runs past RENDER_TIMEOUT_S. Errors are
    generic: the cause is logged."""
    b64 = report.get("pdf_b64")
    if original:
        vendor_pdf = await _opened_in_slot(b64, field_crypto.CARTRUST_PDF)
        if not vendor_pdf:
            raise HTTPException(404, "The original PDF is not stored for this report, or can't be opened.",
                                headers=NO_STORE)
        return vendor_pdf
    ct_raw = payload_content(report.get("callback_payload")).get("cartrust_json")  # stored sealed (#466)
    if not (isinstance(b64, str) and b64) and not ct_raw:
        raise HTTPException(404, "This ownership report has no stored data. Please contact TradeAPP.", headers=NO_STORE)
    if not _render_slots.acquire(blocking=False):
        logger.warning("cartrust: ownership report render refused, all %s slots busy", RENDER_SLOTS)
        raise HTTPException(503, REPORT_BUSY, headers={**NO_STORE, "Retry-After": "30"})
    try:  # handed to the executor now, so the worker always runs and releases the slot
        fut = asyncio.get_running_loop().run_in_executor(None, _render_in_slot, sub, ct_raw, b64)
    except BaseException:
        _render_slots.release()
        raise
    fut.add_done_callback(lambda f: f.cancelled() or f.exception())  # a late failure is not "never retrieved"
    try:
        return await asyncio.wait_for(asyncio.shield(fut), RENDER_TIMEOUT_S)
    except ReportEmpty:
        logger.warning("cartrust: ownership report has no facts in its stored PDF or JSON; refused")
        raise HTTPException(422, REPORT_EMPTY, headers=NO_STORE) from None
    except asyncio.TimeoutError:
        logger.warning("cartrust: ownership report render passed %ss; the worker keeps its slot until it ends",
                       RENDER_TIMEOUT_S)
        raise HTTPException(503, REPORT_BUSY, headers={**NO_STORE, "Retry-After": "30"}) from None
    except Exception:
        logger.exception("cartrust: ownership report render failed")
        raise HTTPException(500, REPORT_FAILED, headers=NO_STORE) from None


REPORT_CHANGED = "This report changed while it was being prepared. Please open it again."
REPORT_KEY = ("status", "ordered_at", "completed_at", "last_callback_at",
              "certificate_signed_at", "certificate_size_bytes")  # a certificate-only update is a new revision (#472)


def report_key(report: Any) -> tuple:
    """What a render was built from: a report ordered again, delivered again or failed meanwhile has another key."""
    r = report if isinstance(report, dict) else {}
    return tuple(r.get(k) for k in REPORT_KEY)


async def recheck_after_render(current: dict, admin: bool, may: Callable[[dict], Awaitable[bool]], before: Any,
                               now: Any) -> None:
    """After a long render, before the report goes out (#404 review). The caller is read again through every check a
    new request with the same session makes (core.auth.reload_user: the account and its dealership, the session
    including sign-out everywhere, the second factor, the group's reach and the acting dealership); it raises as
    signing in would. An admin must still be one; anyone else must still be allowed the record as read again now
    (``may``). And the report must be the one that was rendered (``before`` and ``now``: report_key)."""
    fresh = await reload_user(current)
    if not (fresh.get("role") == "admin" if admin else await may(fresh)):
        raise HTTPException(403, "You cannot access this report", headers=NO_STORE)
    if report_key(now) != report_key(before):
        raise HTTPException(409, REPORT_CHANGED, headers=NO_STORE)


@router.get("/kredo/cartrust/pdf/{submission_id}")
async def kredo_cartrust_pdf(
    submission_id: str,
    original: bool = False,
    certificate: bool = False,
    current: dict = Depends(get_user_flexible),
):
    """Stream the CarTrust PDF back to authorised callers. ``?certificate=1`` (admins only, #471): the certificate
    Kredo sends beside the report.

    Accepts either an ``Authorization: Bearer <jwt>`` header (used by the
    in-app fetch()) OR an ``?access_token=<jwt>`` query parameter — the
    latter lets us hand the URL directly to ``WebBrowser.openBrowserAsync``
    on native (which can't forward custom headers) so iOS opens the PDF
    inline in Safari View Controller instead of the share sheet.

    History:
      * Aug 2026 (v1) — Served Kredo's own PDF verbatim.
      * Aug 2026 (v2) — Switched to a locally-rendered PDF built from
        the callback JSON's ``pdf_sections`` because dealers complained
        Kredo's PDF looked "compact". That turned out to be wrong:
        Kredo's PDF actually contains DATA THAT ISN'T IN THE
        CALLBACK JSON (Owner history / previous owners, "Requested
        By" metadata, Mileage-over-time timeline). Rendering only
        from the JSON silently dropped those sections on FB-000154.
      * Aug 2026 (v3) — Prefer Kredo's PDF (the richest
        source of truth), and only fall back to the locally-rendered
        PDF if the stored bytes are missing or corrupt.
      * Dec 2026 (v4, current, #390) — Dealers never receive Kredo's
        branded PDF. Always TradeAPP's own report: the sections read
        from the stored Kredo PDF's text merged with the callback JSON,
        plus the car's tyre estimate and recalls when they have been
        run and are still current. An admin may open Kredo's original
        with ``?original=1``.

    Dealers may only read their own dealership's PDFs; admins may read
    any. Access is checked again after the render, before the report goes out.
    """
    projection = {
        "_id": 0, "id": 1, "dealership_id": 1, "dealer_id": 1, "reference": 1,
        "make_name": 1, "model_name": 1, "derivative_name": 1,
        "year": 1, "mileage": 1, "vin": 1, "colour": 1,
        "reports.kredo_cartrust": 1,
        "tyre_estimate": 1, "vehicle_insights": 1,
    }
    sub = await db.submissions.find_one({"id": submission_id}, projection)
    if not sub:
        raise HTTPException(404, "Submission not found")
    admin = current.get("role") == "admin"
    if not admin and not await owns(current, sub):
        raise HTTPException(403, "You cannot access this report")
    report = ((sub.get("reports") or {}).get("kredo_cartrust") or None)
    if not report or report.get("status") != "completed":
        raise HTTPException(404, "No completed ownership report for this submission")

    # The tyre estimate and recalls only while their inputs are unchanged (the app's own check); a stale one, or one
    # made before inputs were fingerprinted, is left out (#390 review).
    from routes.submission_ai import current_ai_results
    ai = {k: sub[k] for k in ("tyre_estimate", "vehicle_insights") if isinstance(sub.get(k), dict)}
    if ai:
        ai = await current_ai_results({"id": sub.get("id") or submission_id, **ai})
    for k in ("tyre_estimate", "vehicle_insights"):
        v = ai.get(k)
        sub[k] = v if isinstance(v, dict) and not v.get("inputs_unverified") else None

    if certificate and not admin:  # the supplier's own documents are for admins (#390, #471)
        raise HTTPException(403, "You cannot access this document", headers=NO_STORE)
    if certificate:
        pdf_bytes = await certificate_pdf(report)
    else:
        pdf_bytes = await ownership_report_pdf(report, sub, original=original and admin)
    # The render can take a while: the caller, the car and the report are read again (admins too).
    again = await db.submissions.find_one({"id": submission_id}, {
        "_id": 0, "dealership_id": 1, "dealer_id": 1, **{f"reports.kredo_cartrust.{k}": 1 for k in REPORT_KEY}})

    async def may(fresh: dict) -> bool:
        return bool(again) and await owns(fresh, again)
    await recheck_after_render(current, admin, may, report, ((again or {}).get("reports") or {}).get("kredo_cartrust"))
    filename = f"{'certificate' if certificate else 'ownership-report'}_{sub.get('reference') or submission_id}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"', **NO_STORE},
    )
