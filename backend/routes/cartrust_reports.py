"""Reading CarTrust results: order status for a submission and the report PDF."""
from __future__ import annotations

import asyncio
import base64 as _base64
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pdf_documents.cartrust import _render_cartrust_pdf_from_json
from services.cartrust_ownership import _derive_ownership_status, _derive_ownership_summary, _pdf_extract_ownership_summary, _pdf_has_ownership_rows

from core.auth import get_current_user, get_user_flexible
from core.config import logger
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
                        import base64 as _b64
                        pdf_bytes = _b64.b64decode(pdf_b64)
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
                                import base64 as _b64
                                pdf_bytes = _b64.b64decode(pdf_b64)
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
                    update_set["reports.kredo_cartrust.ownership_summary"] = summary
                await db.submissions.update_one(
                    {"id": submission_id},
                    {"$set": update_set},
                )
        # Legacy backfill: reports that were already `populated` from a
        # prior callback (predating the owner-history peek feature) still
        # need `ownership_summary` derived once so the card can render it.
        elif current_ownership == "populated" and cb and (
            not report.get("ownership_summary")
            or not (report.get("ownership_summary") or {}).get("timeline")
        ):
            legacy_summary = report.get("ownership_summary") or _derive_ownership_summary(cb)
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
                        import base64 as _b64
                        pdf_bytes = _b64.b64decode(pdf_b64)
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
                {"$set": {"reports.kredo_cartrust.ownership_summary": legacy_summary}},
            )
    if report.get("status") == "completed":  # the answer carries the report (#283); the app's polling is one view
        from core import business_events
        await business_events.viewed("viewed.paid_report", "Opened a paid report: CarTrust", "submissions", submission_id,
                                     dealership_id=sub.get("dealership_id"), reports=["kredo_cartrust"])
    return {"status": report.get("status", "unknown"), "report": report}


@router.get("/kredo/cartrust/pdf/{submission_id}")
async def kredo_cartrust_pdf(
    submission_id: str,
    current: dict = Depends(get_user_flexible),
):
    """Stream the CarTrust PDF back to authorised callers.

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
      * Aug 2026 (v3, current) — Prefer Kredo's PDF (the richest
        source of truth), and only fall back to the locally-rendered
        PDF if the stored bytes are missing or corrupt.

    Dealers may only read their own dealership's PDFs; admins may read
    any.
    """
    sub = await db.submissions.find_one(
        {"id": submission_id},
        {
            "_id": 0,
            "dealership_id": 1,
            "reference": 1,
            "make_name": 1, "model_name": 1, "derivative_name": 1,
            "year": 1, "mileage": 1, "vin": 1, "colour": 1,
            "reports.kredo_cartrust": 1,
        },
    )
    if not sub:
        raise HTTPException(404, "Submission not found")
    if current.get("role") != "admin":
        if not await owns(current, sub):
            raise HTTPException(403, "You cannot access this report")
    report = ((sub.get("reports") or {}).get("kredo_cartrust") or None)
    if not report or report.get("status") != "completed":
        raise HTTPException(404, "No completed CarTrust report for this submission")
    from core import business_events
    await business_events.viewed("viewed.paid_report", "Opened a paid report as a PDF: CarTrust", "submissions", submission_id,
                                 view="pdf:kredo_cartrust", dealership_id=sub.get("dealership_id"), reports=["kredo_cartrust"])

    # v3: Prefer Kredo's own PDF — it contains sections (Owner history,
    # Requested-By metadata, Mileage-over-time) that the callback JSON
    # doesn't expose.
    pdf_bytes: Optional[bytes] = None
    pdf_b64 = report.get("pdf_b64")
    if pdf_b64:
        try:
            pdf_bytes = _base64.b64decode(pdf_b64)
        except Exception:
            logger.warning("cartrust: stored pdf_b64 is corrupt for %s, will try JSON render", submission_id)
            pdf_bytes = None

    # Fallback — render from JSON if Kredo's PDF bytes aren't stored
    # or failed to decode.  This is intentionally a fallback because
    # the JSON is a subset of what Kredo prints.
    if pdf_bytes is None:
        ct_raw = ((report.get("callback_payload") or {}).get("cartrust_json"))
        if ct_raw:
            try:
                pdf_bytes = _render_cartrust_pdf_from_json(ct_raw, sub)
            except Exception as exc:  # noqa: BLE001
                logger.exception("cartrust: local PDF render failed for %s: %s", submission_id, exc)

    if pdf_bytes is None:
        raise HTTPException(
            404,
            "PDF bytes missing — report may have been ordered before PDF hosting was enabled. Please re-order.",
        )

    filename = f"cartrust_{sub.get('reference') or submission_id}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="{filename}"',
            # No caching — the underlying PDF payload has churned twice
            # this month (Kredo original → local render → back to Kredo).
            # Cache-Control: no-store forces the browser to refetch on
            # every open so a stale copy never confuses the dealer.
            "Cache-Control": "no-store, no-cache, must-revalidate, private",
            "Pragma": "no-cache",
        },
    )
