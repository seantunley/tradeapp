"""Reading CarTrust results: order status for a submission and the report PDF."""
from __future__ import annotations

import asyncio
import base64 as _base64
import threading
from typing import Any, Awaitable, Callable, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pdf_documents.cartrust import ReportEmpty, render_ownership_report
from services.cartrust_ownership import (MAX_PDF_BYTES, OWNERSHIP_DERIVATION_VERSION, derive_ownership,
                                         needs_ownership, ownership_fields, source_fingerprint)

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
    if report.get("status") == "completed" and needs_ownership(report):
        # Derived once per source (#467, #473 review): bounded, one at a time, and written only if the report is
        # still the one read. Busy: answered as stored, the next poll derives it.
        fields = await rederive_ownership(db.submissions, sub, "reports.kredo_cartrust.", SUB_VERSION)
        if fields:
            report = {**report, **fields}
        elif fields is False:  # changed meanwhile (a callback, a re-order): answered as it is now
            sub = await db.submissions.find_one({"id": submission_id}, {"_id": 0}) or {}
            report = (sub.get("reports") or {}).get("kredo_cartrust")
            if not report:
                return {"status": "not_ordered", "report": None}
        if current.get("role") != "admin" and not await owns(await reload_user(current), sub):
            raise HTTPException(403, "You cannot view a report for another dealership")  # access changed meanwhile
    # A dealer gets what the app shows, never the vendor's PDF, callback, links or acknowledgement (#390 review).
    return {"status": report.get("status", "unknown"),
            "report": report if current.get("role") == "admin" else ownership_report_view(report)}


DERIVE_SLOTS = 1  # ownership derivations at once, beside the RENDER_SLOTS renders (#473 review)
_derive_slots = threading.BoundedSemaphore(DERIVE_SLOTS)
_deriving: set = set()  # the reports being derived now: one derivation per report (singleflight)
REDERIVE_PAGE = 50
_rederive_task: Optional[asyncio.Task] = None


def _sources(report: dict) -> tuple[dict, Any]:
    """The callback JSON and the stored PDF (base64) a derivation reads. The one place to change for #472's
    decrypting readers."""
    return report.get("callback_payload") or {}, report.get("pdf_b64")


def _at(doc: dict, path: str) -> Any:
    for part in path.split("."):
        doc = doc.get(part) if isinstance(doc, dict) else None
    return doc


async def _derive_bounded(key: str, report: dict) -> Optional[tuple]:
    """derive_ownership for one report in a worker thread: one at a time per report, at most DERIVE_SLOTS in all,
    the slot held until the worker really ends (#404's pattern). None when busy or past RENDER_TIMEOUT_S: the caller
    tries again later; nothing waits on a parse."""
    if key in _deriving or not _derive_slots.acquire(blocking=False):
        return None
    _deriving.add(key)
    cb, b64 = _sources(report)

    def work():
        try:
            return derive_ownership(cb, _decode(b64))
        finally:
            _derive_slots.release()
    try:
        fut = asyncio.get_running_loop().run_in_executor(None, work)
    except BaseException:
        _derive_slots.release()
        _deriving.discard(key)
        raise
    fut.add_done_callback(lambda f: (_deriving.discard(key), f.cancelled() or f.exception()))
    try:
        return await asyncio.wait_for(asyncio.shield(fut), RENDER_TIMEOUT_S)
    except asyncio.TimeoutError:
        logger.warning("cartrust: ownership derivation passed %ss; it keeps its slot until it ends", RENDER_TIMEOUT_S)
        return None


async def rederive_ownership(coll: Any, doc: dict, prefix: str, version_fields: tuple) -> Optional[dict]:
    """Derive one stored report's ownership again (``doc``: the record as read; its report at ``prefix``) and write it
    only if the record is still the one read: compare-and-set on its version fields (status, completion, the last
    callback), the report's ownership status, stamp and stored PDF. A callback or a re-order meanwhile wins (it
    derives from its own data). Returns the fields written; False when the record changed meanwhile (nothing
    written); None when busy or timed out (try again later)."""
    report = _at(doc, prefix.rstrip(".")) or {}
    derived = await _derive_bounded(f"{prefix}{doc.get('id')}", report)
    if derived is None:
        return None
    cb, b64 = _sources(report)
    fields = ownership_fields(*derived, report.get("ownership_status"), source_fingerprint(cb, b64))
    paths = (*version_fields, *(prefix + k for k in ("ownership_status", "ownership_derivation.v",
                                                     "ownership_derivation.source", "pdf_size_bytes", "pdf_url")))
    cas = {"id": doc.get("id"), **{p: _at(doc, p) for p in paths}}
    done = await coll.update_one(cas, {"$set": {prefix + k: v for k, v in fields.items()}})
    if not done.matched_count:
        logger.info("cartrust: ownership not written for %s: the report changed while it was derived", doc.get("id"))
        return False
    return fields


SUB_VERSION = ("reports.kredo_cartrust.status", "reports.kredo_cartrust.completed_at",
               "reports.kredo_cartrust.last_callback_at")
ORDER_VERSION = ("status", "completed_at", "callback_signed_at")


async def rederive_stored_ownership() -> int:
    """Every completed ownership report derived by an older version (or never), on cars and on VIN report orders,
    derived again (#467, #473 review). Pages of REDERIVE_PAGE in id order, so none is starved behind the first page;
    the stamp each write carries is the checkpoint, so a restart goes on where it stopped and a report is parsed
    once. Waits for a free derivation slot between reports rather than taking renders' slots."""
    stale = {"$ne": OWNERSHIP_DERIVATION_VERSION}
    jobs = ((db.submissions, {"reports.kredo_cartrust.status": "completed",
                              "reports.kredo_cartrust.ownership_derivation.v": stale},
             {"_id": 0, "id": 1, "reports.kredo_cartrust": 1}, "reports.kredo_cartrust.", SUB_VERSION),
            (db.vin_report_orders, {"report_type": "kredo_cartrust", "status": "completed",
                                    "result_data.ownership_derivation.v": stale},
             {"_id": 0, "id": 1, "status": 1, "completed_at": 1, "callback_signed_at": 1, "result_data": 1},
             "result_data.", ORDER_VERSION))
    written = 0
    for coll, query, projection, prefix, version in jobs:
        last = ""
        while True:
            page = await coll.find({**query, "id": {"$gt": last}}, projection).sort("id", 1).to_list(REDERIVE_PAGE)
            if not page:
                break
            for doc in page:
                last = doc["id"]
                report = _at(doc, prefix.rstrip(".")) or {}
                if not needs_ownership({**report, "status": report.get("status") or doc.get("status")}):
                    continue
                for _ in range(60):  # a busy slot: wait for it (bounded), never parse two at once
                    out = await rederive_ownership(coll, doc, prefix, version)
                    if out is not None:  # written, or changed meanwhile (its own callback derived it)
                        written += bool(out)
                        break
                    await asyncio.sleep(1)
    if written:
        logger.info("cartrust: ownership derived again for %s stored report(s)", written)
    return written


def start_ownership_rederive(background: set) -> None:
    """Start-up: the stored reports' ownership derived again in the background, one worker at a time
    (singleflight): starting again while one runs does nothing."""
    global _rederive_task
    if _rederive_task is not None and not _rederive_task.done():
        return

    async def run():
        try:
            await rederive_stored_ownership()
        except Exception:  # noqa: BLE001
            logger.exception("cartrust: ownership re-derive failed; it runs again at the next start-up")
    _rederive_task = asyncio.create_task(run(), name="ownership-rederive")
    background.add(_rederive_task)
    _rederive_task.add_done_callback(background.discard)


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


def _decode(b64: Any) -> Optional[bytes]:
    """The stored vendor PDF: None when none is stored; b"" when it is over MAX_PDF_B64 or corrupt (never decoded
    unbounded; a report then says its document could not be read)."""
    if not isinstance(b64, str) or not b64:
        return None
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


async def ownership_report_pdf(report: dict, sub: dict, original: bool = False) -> bytes:
    """TradeAPP's ownership report from a stored result (a submission's report, or a VIN order's ``result_data``),
    rendered from the stored vendor PDF and callback JSON (#390). ``original`` (admins only, checked by the caller)
    returns the vendor's own PDF instead, within the same size limit. 404 when neither is stored; 422 when neither
    holds a fact (fail closed); 503 when the render slots are full or the build runs past RENDER_TIMEOUT_S. Errors are
    generic: the cause is logged."""
    b64 = report.get("pdf_b64")
    if original:
        vendor_pdf = _decode(b64)
        if not vendor_pdf:
            raise HTTPException(404, "The original PDF is not stored for this report, or can't be opened.",
                                headers=NO_STORE)
        return vendor_pdf
    ct_raw = (report.get("callback_payload") or {}).get("cartrust_json")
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
REPORT_KEY = ("status", "ordered_at", "completed_at", "last_callback_at")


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

    pdf_bytes = await ownership_report_pdf(report, sub, original=original and admin)
    # The render can take a while: the caller, the car and the report are read again (admins too).
    again = await db.submissions.find_one({"id": submission_id}, {
        "_id": 0, "dealership_id": 1, "dealer_id": 1, **{f"reports.kredo_cartrust.{k}": 1 for k in REPORT_KEY}})

    async def may(fresh: dict) -> bool:
        return bool(again) and await owns(fresh, again)
    await recheck_after_render(current, admin, may, report, ((again or {}).get("reports") or {}).get("kredo_cartrust"))
    filename = f"ownership-report_{sub.get('reference') or submission_id}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"', **NO_STORE},
    )
