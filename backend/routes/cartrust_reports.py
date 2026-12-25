"""Reading CarTrust results: order status for a submission and the report PDF."""
from __future__ import annotations

import asyncio
import os
import base64 as _base64
import threading
import time
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable, Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pdf_documents.cartrust import ReportEmpty, render_ownership_report
from services.cartrust_ownership import (OWNERSHIP_DERIVATION_VERSION, can_reorder, derive_bounded,
                                         history_arriving, submission_report_arriving, needs_ownership, ownership_progress,
                                         ownership_fields, source_fingerprint)

from billing import capture as billing_capture
from core import field_crypto, trust_sections
import docstore
from services import cartrust_files, ownership_notifications
from services.cartrust_store import MAX_PDF_B64, MAX_SEALED_PDF, open_summary, payload_content
from core.auth import get_current_user, get_user_flexible, reload_user
from core.config import logger
from core.cover_view import ownership_report_view
from core.db import db
from core.tenancy import owns
from core.trust_sections import FIELD, bought, finance_withheld, ownership_withheld

router = APIRouter()


@router.get("/kredo/cartrust/status/{submission_id}")
async def kredo_cartrust_status(
    submission_id: str,
    current: dict = Depends(get_current_user),
):
    """Poll the current CarTrust order status for a submission."""
    # Polled every few seconds while ownership is pending, so it reads only what it answers with (#550): a dealer's
    # view never reads the stored PDF, callback or certificate.
    sub = await db.submissions.find_one({"id": submission_id}, _poll_fields(current))
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if current.get("role") != "admin":
        if not await owns(current, sub):
            raise HTTPException(403, "You cannot view a report for another dealership")
    report = ((sub.get("reports") or {}).get("kredo_cartrust") or None)
    if not report:
        return {"status": "not_ordered", "report": None}
    if report.get("status") == "completed" and current.get("role") != "admin" and ownership_withheld(report):
        return {"status": "not_ordered", "report": None, "arriving": False}  # bought as finance history alone (#1479)
    if needs_ownership(report):
        # Never derived by this version (#467, #473 reviews): derived in the bounded derivation slot from the stored
        # content, read for this alone, and written compare-and-set. Busy: answered as stored, the next poll tries
        # again. Then the caller and the record are read again, admins too. A report stamped by this version is
        # answered as stored: its content was derived when it was written (#550).
        full = await db.submissions.find_one({"id": submission_id}, {"_id": 0, "id": 1, "reports.kredo_cartrust": 1})
        if full:
            await rederive_ownership(db.submissions, full, "reports.kredo_cartrust.", SUB_VERSION)
        current = await reload_user(current)  # signed out, suspended or demoted meanwhile: refused here
        sub = await db.submissions.find_one({"id": submission_id}, _poll_fields(current))
        if not sub:
            raise HTTPException(404, "Valuation not found")
        if current.get("role") != "admin" and not await owns(current, sub):
            raise HTTPException(403, "You cannot view a report for another dealership")
        report = (sub.get("reports") or {}).get("kredo_cartrust")
        if not report:
            return {"status": "not_ordered", "report": None}
        if report.get("status") == "completed":  # the answer carries the report (#283); the app's polling is one view
            from core import business_events
            await business_events.viewed("viewed.paid_report", "Opened a paid report: ownership", "submissions",
                                         submission_id, view={"as": "status"}, reports=[_report_id(report)],
                                         dealership_id=sub.get("dealership_id"))
    # A dealer gets what the app shows, never the vendor's PDF, callback, links or acknowledgement (#390 review).
    args = (report.get("status"), report.get("ordered_at"), report.get("ownership_status"))
    hold = report.get("hold")
    arriving = submission_report_arriving(*args, hold=hold)
    enriching = report.get("status") == "completed" and history_arriving(*args, hold=hold)
    extra = ownership_progress(report)
    if can_reorder(report):
        extra["can_reorder"] = True
    if enriching and extra.get("ownership_stage") != "scheduled":
        extra["ownership_arriving"] = True
    if current.get("role") == "admin":
        return {"status": report.get("status", "unknown"), "report": report, "arriving": arriving, **extra}
    view = ownership_report_view(report) or {}
    return {"status": view.get("status") or "unknown", "report": view, "arriving": arriving, **extra}


# What the poll reads: what owns() checks, the stamp, and the report as the caller sees it. An admin is answered with
# the whole stored report (as before #550); a dealer only with ownership_report_view's allowlist, so only those fields.
_POLL_BASE = {"_id": 0, "id": 1, "dealership_id": 1, "dealer_id": 1}
_POLL_DEALER = {**_POLL_BASE, **{f"reports.kredo_cartrust.{k}": 1 for k in (
    "status", "sections", "ordered_at", "completed_at", "failed_at", "last_callback_at", "error", "ownership_status",
    "ownership_summary", "ownership_derivation", "hold.open", "hold.due_at", "hold.deadline_at",
    "hold.resumes_at", "ownership_received_at", "reconcile.at", "dispatched_at")}}  # the last two: is it confirmed?


def _poll_fields(user: dict) -> dict:
    return {**_POLL_BASE, "reports.kredo_cartrust": 1} if user.get("role") == "admin" else _POLL_DEALER


REDERIVE_PAGE = 50
REDERIVE_TRIES = 60       # a busy slot: tried again a second apart, then left for the worker's next round
REDERIVE_ROUNDS = 10      # rounds a start-up worker runs while reports are left over, REDERIVE_PAUSE_S apart
REDERIVE_PAUSE_S = 60
_rederive_task: Optional[asyncio.Task] = None
_rederive_again = False   # asked to run again while running (a callback that couldn't derive)


def _sources(report: dict) -> tuple[dict, Optional[bytes]]:
    """A stored report's callback content and PDF, opened (#466: sealed at rest; a report stored before as it is).
    Runs in the derivation worker: the only place a derivation reads stored data."""
    return payload_content(report.get("callback_payload")), _decode(report.get("pdf_b64"))


def _at(doc: dict, path: str) -> Any:
    for part in path.split("."):
        doc = doc.get(part) if isinstance(doc, dict) else None
    return doc


async def rederive_ownership(coll: Any, doc: dict, prefix: str, version_fields: tuple, *, force: bool = False) -> Any:
    """Derive one stored report's ownership again (``doc``: the record as read; its report at ``prefix``) and write it
    only if the record is still the one read: compare-and-set on its version fields (status, completion, the last
    callback, the order's client GUID), the report's ownership status and stamp, and the stored callback and PDF
    themselves, exactly (content identity: a same-size replacement, a legacy plain callback changed or sealed by
    the migration, is a change). A callback or a re-order meanwhile wins. Returns the fields written ({} when the
    content is what the stamp says: nothing to write); False when the record changed meanwhile; None when busy or
    timed out (derive later). The content is always opened and fingerprinted in full (never a sampled digest): a
    stored value that no longer decrypts reads as unreadable, so its "no record" becomes "unknown"."""
    report = _at(doc, prefix.rstrip(".")) or {}
    stamp = report.get("ownership_derivation") or {}
    known = stamp.get("source") if not force and stamp.get("v") == OWNERSHIP_DERIVATION_VERSION else None
    try:  # the PDF on the record, or its file in the store (#588); opened in the worker either way
        pdf = await cartrust_files.value(report, "pdf_b64")
    except cartrust_files.Unavailable as e:  # not "unreadable": never derived from a store that didn't answer
        logger.warning("cartrust: the stored PDF of %s couldn't be read just now (%s); derived later", doc.get("id"), e)
        return None
    out = await derive_bounded(f"{prefix}{doc.get('id')}", lambda: _sources({**report, "pdf_b64": pdf}), known)
    if out is None:
        return None
    status, summary, source = out
    if status == "unchanged":
        return {}
    fields = ownership_fields(status, summary, report.get("ownership_status"), source,
                              open_summary(report.get("ownership_summary")))  # owners on record are kept (#1087)
    if force:
        fields["ownership_derivation"]["checked_at"] = datetime.now(timezone.utc).isoformat()
        fields["ownership_derivation"]["classification"] = status
    paths = (*version_fields, *(prefix + k for k in (
        "ownership_status", "ownership_derivation.v", "ownership_derivation.source", "pdf_b64", "pdf_key")))
    match = {p: _at(doc, p) for p in paths}
    # The stored callback exactly (sealed, or plain from before #472), compared key by key: a projected read returns
    # its keys in jsonb order and the docstore compares objects in key order, so the whole object never matches.
    # ponytail: values are compared whole; a nested object in a legacy plain callback (sealed ones hold text only)
    # never matches, so that report is left for the next round until the migration seals it.
    cb = report.get("callback_payload")
    match.update({f"{prefix}callback_payload.{k}": v for k, v in cb.items()} if isinstance(cb, dict)
                 else {prefix + "callback_payload": cb})
    match.setdefault(prefix + "callback_payload.sealed", None)  # sealed since it was read: a change
    update = {"$set": {prefix + k: v for k, v in fields.items()}}
    vehicle = prefix == "reports.kredo_cartrust."
    # A derivation migration must never notify the entire historical order book.
    active = (report.get("hold") or {}).get("deadline_at") if vehicle else doc.get("ownership_starts_at")
    received = active and status == "populated" and report.get("ownership_status") != "populated"
    finance = vehicle and fields.get("ownership_summary")  # may bring the first title holder: charged with it (#1479)
    if received or finance:
        table = "submissions" if vehicle else "vin_report_orders"
        await docstore.prepare(db, (table, *ownership_notifications.TABLES, *billing_capture.tables()))
        async with docstore.transaction(db):
            done = await coll.update_one({"id": doc["id"], **match}, update)
            if done.matched_count and finance:
                await trust_sections.charge_finance(doc["id"])
            if done.matched_count and received:
                key = "sub_id" if vehicle else "vin_order_id"
                await ownership_notifications.mark_received(db, **{key: doc["id"]})
    else:
        done = await coll.update_one({"id": doc.get("id"), **match}, update)
    if not done.matched_count:
        logger.info("cartrust: ownership not written for %s: the report changed while it was derived", doc.get("id"))
        return False
    return fields


SUB_VERSION = ("reports.kredo_cartrust.status", "reports.kredo_cartrust.completed_at",
               "reports.kredo_cartrust.last_callback_at", "reports.kredo_cartrust.callback_signed_at",
               "reports.kredo_cartrust.ack.client_guid")  # the order this report is (a re-order is another)
ORDER_VERSION = ("status", "completed_at", "callback_signed_at", "kredo_client_guid")


async def _cars_due(last: str) -> list[dict]:
    """The next page of cars whose completed ownership report isn't derived by this version. One JSON path, so the
    car's index finds the completed reports and no other car is opened (#1444): the general filter reads every car in
    full, photos included, 15 seconds for 10,000 cars at each start."""
    cars = db.submissions
    async with docstore._acquire(await cars._conn_pool()) as conn:
        return [dict(r) for r in await conn.fetch(f"""
            SELECT id FROM (SELECT (doc->>'id') COLLATE "C" AS id FROM {cars._tbl} WHERE doc @? $1::jsonpath) due
             WHERE id > $2 ORDER BY id LIMIT $3""",
            '$.reports.kredo_cartrust ? (@.status == "completed" && '
            f'!(@.ownership_derivation.v == {OWNERSHIP_DERIVATION_VERSION}))', last, REDERIVE_PAGE)]


async def rederive_stored_ownership() -> tuple[int, int]:
    """Every completed ownership report never derived by this version (needs_ownership: unstamped, or an older
    version), on cars and on VIN report orders, derived again (#467, #473 review). Only those are read: the filter
    runs in Postgres, so a start with every report stamped reads nothing (#554). A stamped report's content was
    derived when it was written; it is not opened again. Pages of at most REDERIVE_PAGE ids in id order (none starved
    behind the first page), each report then read on its own (one stored PDF in memory at a time); the stamp each
    write carries is the checkpoint. A report still busy after REDERIVE_TRIES is left for the next round. Returns
    (written, left)."""
    due = {"$ne": OWNERSHIP_DERIVATION_VERSION}
    jobs = ((db.submissions, {"reports.kredo_cartrust.status": "completed",
                              "reports.kredo_cartrust.ownership_derivation.v": due},
             {"_id": 0, "id": 1, "reports.kredo_cartrust": 1}, "reports.kredo_cartrust.", SUB_VERSION),
            (db.vin_report_orders, {"report_type": "kredo_cartrust", "status": "completed",
                                    "result_data.ownership_derivation.v": due},
             {"_id": 0, "id": 1, "status": 1, "completed_at": 1, "callback_signed_at": 1, "kredo_client_guid": 1, "ownership_starts_at": 1,
              "result_data": 1},
             "result_data.", ORDER_VERSION))
    written = left = 0
    for coll, query, projection, prefix, version in jobs:
        last = ""
        while True:
            # Ids only per page; each report is then read on its own, so at most one stored PDF is in memory.
            ids = await (_cars_due(last) if coll is db.submissions else
                         coll.find({**query, "id": {"$gt": last}}, {"_id": 0, "id": 1}).sort("id", 1)
                         .limit(REDERIVE_PAGE).to_list(None))
            if not ids:
                break
            for row in ids:
                last = row["id"]
                doc = await coll.find_one({**query, "id": last}, projection)
                if not doc:  # derived or changed since the page was read
                    continue
                for _ in range(REDERIVE_TRIES):
                    out = await rederive_ownership(coll, doc, prefix, version)
                    if out is not None:
                        written += bool(out)
                        left += out is False  # changed meanwhile: the next round reads it as it is now
                        break
                    await asyncio.sleep(1)
                else:
                    left += 1
    if written or left:
        logger.info("cartrust: ownership derived again for %s stored report(s); %s left for the next round", written,
                    left)
    return written, left


def start_ownership_rederive(background: set) -> None:
    """The stored reports' ownership derived again in the background, one worker at a time (singleflight). Asked
    while it runs, it runs another round when done. Rounds repeat while reports are left over (busy), at most
    REDERIVE_ROUNDS, REDERIVE_PAUSE_S apart; the next start or the status poll picks up anything after that."""
    global _rederive_task, _rederive_again
    if os.environ.get("APP_ENV") == "test":  # tests run the worker themselves: no task outliving a test's database
        return
    if _rederive_task is not None and not _rederive_task.done():
        _rederive_again = True
        return

    async def run():
        global _rederive_again
        for _ in range(REDERIVE_ROUNDS):
            _rederive_again = False
            try:
                _written, left = await rederive_stored_ownership()
            except Exception:  # noqa: BLE001
                logger.exception("cartrust: ownership re-derive failed; the next round or start tries again")
                left = 1
            if not left and not _rederive_again:
                return
            await asyncio.sleep(REDERIVE_PAUSE_S)
    _rederive_task = asyncio.create_task(run(), name="ownership-rederive")
    background.add(_rederive_task)
    _rederive_task.add_done_callback(background.discard)


# The weekly check of stored reports (owner, 8 Dec 2026, PR #572): neither the poll nor the start-up worker opens a
# stamped report, so this does, slowly. A sweep starts a week after the last one started and walks every stamped
# report in id order, one run every VERIFY_EVERY_S (economy mode: at the shared wake-up only, so the database still
# sleeps). A run stops at whichever comes first: VERIFY_BATCH reports opened, VERIFY_SCAN completed reports looked at
# (unstamped ones are passed over, but each counts, so many of them can't make a run long), or VERIFY_BUDGET_S. Its
# checkpoint, the last id looked at, is a row in db.migrations, so the next run and a restart carry on from there.
# ponytail: economy mode runs 4 batches a day, so a sweep covers about 1,400 reports a week; raise VERIFY_BATCH past
# that. Two servers at once may check the same batch twice (read-only, harmless).
VERIFY_JOB = "cartrust_report_check"
VERIFY_BATCH = 50
VERIFY_SCAN = 500
VERIFY_BUDGET_S = 30.0
VERIFY_EVERY_S = 3600
VERIFY_SWEEP_S = 7 * 24 * 3600
_VERIFY_JOBS = (
    ("submissions", {"reports.kredo_cartrust.status": "completed"}, "reports.kredo_cartrust"),
    ("vin_report_orders", {"report_type": "kredo_cartrust", "status": "completed"}, "result_data"))
# The PDF and certificate on the record, or by key in the store (#588: cartrust_files.resolved reads either).
_VERIFY_FIELDS = ("pdf_b64", "pdf_key", "callback_payload", "certificate_b64", "certificate_key", "ownership_derivation")


def _damage(report: dict) -> Optional[str]:
    """Why a stamped report is damaged, or None: its PDF, callback or certificate can't be opened, or what it holds
    opened is no longer what its ownership was derived from (the stamp's fingerprint). Runs in a worker thread, on the
    report as cartrust_files.resolved gives it (a document kept by key: its sealed file, b"" when missing or damaged)."""
    content, pdf = _sources(report)
    if pdf == b"":
        return "its PDF can't be opened"
    cb = report.get("callback_payload")
    if isinstance(cb, dict) and "sealed" in cb and not content:
        return "its callback can't be opened"
    if source_fingerprint(content, pdf) != (report.get("ownership_derivation") or {}).get("source"):
        return "its content no longer matches the fingerprint its ownership was derived from"
    if cartrust_files.stored(report, "certificate_b64") and \
            _decode(report.get("certificate_b64"), field_crypto.CARTRUST_CERT) in (b"", None):
        return "its certificate can't be opened"
    return None


async def verify_stored_reports(now: Optional[float] = None) -> dict:
    """One run of the weekly check, from the checkpoint, within its bounds (VERIFY_BATCH opened, VERIFY_SCAN looked at,
    VERIFY_BUDGET_S): each stamped report read on its own with only what checking it needs, opened and fingerprinted.
    A damaged one is logged as an error (the System Log, for admins) and returned; nothing is changed and no dealer
    sees anything different. Returns {"checked", "examined", "damaged": [(collection, id, why)], "done"}."""
    now = time.time() if now is None else now
    deadline = time.monotonic() + VERIFY_BUDGET_S
    state = await db.migrations.find_one({"id": VERIFY_JOB}, {"_id": 0}) or {}
    checkpoint = state.get("checkpoint")
    if checkpoint is None:  # no sweep under way: the next starts a week after the last one started
        if now - float(state.get("started") or 0) < VERIFY_SWEEP_S:
            return {"checked": 0, "examined": 0, "damaged": [], "done": True}
        checkpoint, state["started"] = {}, now
    checked = examined = 0
    damaged: list = []

    def room() -> bool:
        return checked < VERIFY_BATCH and examined < VERIFY_SCAN and time.monotonic() < deadline
    for name, query, path in _VERIFY_JOBS:
        last = checkpoint.get(name) or ""
        stamp = f"{path}.ownership_derivation.v"
        while last != "done" and room():
            page = await db[name].find({**query, "id": {"$gt": last}}, {"_id": 0, "id": 1, stamp: 1}).sort("id", 1) \
                .limit(min(VERIFY_BATCH - checked, VERIFY_SCAN - examined)).to_list(None)
            if not page:
                last = "done"
                break
            for row in page:
                if not room():
                    break  # out of time: the checkpoint is the last report looked at
                last = row["id"]
                examined += 1
                if _at(row, stamp) != OWNERSHIP_DERIVATION_VERSION:
                    continue  # never derived by this version: the start-up worker and the poll derive it
                checked += 1
                # Still stamped when read: a callback that replaced the content since clears the stamp, and that
                # report is the deriver's again, not damaged.
                doc = await db[name].find_one({**query, "id": last, stamp: OWNERSHIP_DERIVATION_VERSION},
                                              {"_id": 0, **{f"{path}.{k}": 1 for k in _VERIFY_FIELDS}})
                report = _at(doc or {}, path) or {}
                try:  # each document from the record, or its file from the store (#588)
                    report = await cartrust_files.resolved(report) if report else report
                except cartrust_files.Unavailable as e:  # the store didn't answer: not checked this sweep, not damaged
                    logger.warning("cartrust: the stored report on %s %s couldn't be read just now (%s); checked next "
                                   "sweep", name, last, e)
                    continue
                why = await asyncio.to_thread(_damage, report) if report else None
                if why:
                    damaged.append((name, last, why))
                    logger.error("cartrust: the stored ownership report on %s %s is damaged: %s. Order the report "
                                 "again or restore it; dealers still see its ownership as stored.", name, last, why)
        checkpoint[name] = last
        if not room():
            break
    done = all(checkpoint.get(n) == "done" for n, _q, _p in _VERIFY_JOBS)
    await db.migrations.update_one({"id": VERIFY_JOB}, {"$set": {
        "started": state["started"], "checkpoint": None if done else checkpoint,
        **({"finished": now} if done else {})}}, upsert=True)
    if done:
        logger.info("cartrust: weekly check of stored ownership reports finished")
    return {"checked": checked, "examined": examined, "damaged": damaged, "done": done}


def start_report_check(background: set) -> Optional[asyncio.Task]:
    """The weekly check's runs, through the shared tracked job loop (core/job_loop: recorded, registered with the
    operations console, a failed run logged; economy mode: at the shared wake-up)."""
    if os.environ.get("APP_ENV") == "test":  # tests run verify_stored_reports themselves
        return None
    from core import job_loop
    return job_loop.start(VERIFY_JOB, VERIFY_EVERY_S, verify_stored_reports, background, logger)


# Renders run in worker threads, at most RENDER_SLOTS at once; a request past that is told to try again (503), never
# queued. A slot is held until its worker thread really ends, even when the request times out or is cancelled (a
# thread can't be stopped), so a slow PDF can't pile up threads. RENDER_TIMEOUT_S bounds the whole build for the
# caller. Review of #404.
RENDER_SLOTS = 2
RENDER_TIMEOUT_S = 45
_render_slots = threading.BoundedSemaphore(RENDER_SLOTS)
NO_STORE = {"Cache-Control": "private, no-store", "Pragma": "no-cache"}
REPORT_BUSY = "Ownership reports are busy just now. Please try again in a minute."
REPORT_FAILED = "The ownership report could not be built. Please try again; if it keeps failing, contact TradeApp."
REPORT_EMPTY = "This ownership report holds no readable information, so it can't be shown. Please contact TradeApp."




def _decode(b64: Any, field: str = field_crypto.CARTRUST_PDF) -> Optional[bytes]:
    """A stored vendor PDF (sealed at rest, #466, or plain from before): None when none is stored; b"" when it is over
    MAX_PDF_B64, corrupt or can't be opened (never decoded unbounded; a report then says its document could not be
    read). Bytes are a sealed file from the store (#588, cartrust_files.value): opened under the same kind."""
    if isinstance(b64, bytes):
        return cartrust_files.open_file(b64, field)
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


def _render_in_slot(sub: dict, ct_raw, b64, finance: bool) -> bytes:
    try:  # the decode too runs only once a slot is held (#404 review)
        return render_ownership_report(sub, ct_raw, _decode(b64), finance)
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


async def _stored(report: dict, name: str):
    """A supplier document as stored: the record's own value, or its sealed file from the store (#588). 503 when the
    store can't be read just now."""
    try:
        return await cartrust_files.value(report, name)
    except cartrust_files.Unavailable as e:
        logger.warning("cartrust: a stored %s couldn't be read just now (%s)", name, e)
        raise HTTPException(503, REPORT_BUSY, headers={**NO_STORE, "Retry-After": "30"}) from None


async def certificate_pdf(report: dict) -> bytes:
    """The supplier's certificate (#471), stored sealed beside the report: admins only (checked by the caller). 404
    when none is stored, or it can't be opened (corrupt, or sealed under a key no longer listed)."""
    cert = await _opened_in_slot(await _stored(report, "certificate_b64"), field_crypto.CARTRUST_CERT)
    if not cert:
        raise HTTPException(404, "No certificate is stored for this report, or it can't be opened.", headers=NO_STORE)
    return cert


async def ownership_report_pdf(report: dict, sub: dict, original: bool = False, finance: bool = True) -> bytes:
    """TradeAPP's ownership report from a stored result (a submission's report, or a VIN order's ``result_data``),
    rendered from the stored vendor PDF and callback JSON (#390). ``original`` (admins only, checked by the caller)
    returns the vendor's own PDF instead, within the same size limit. ``finance`` False: without the title holders
    and financial interest, which the dealer hasn't bought (#1479). 404 when neither is stored; 422 when neither
    holds a fact (fail closed); 503 when the render slots are full or the build runs past RENDER_TIMEOUT_S. Errors are
    generic: the cause is logged."""
    b64 = await _stored(report, "pdf_b64")  # on the record, or a sealed file from the store (#588)
    if original:
        vendor_pdf = await _opened_in_slot(b64, field_crypto.CARTRUST_PDF)
        if not vendor_pdf:
            raise HTTPException(404, "The original PDF is not stored for this report, or can't be opened.",
                                headers=NO_STORE)
        return vendor_pdf
    ct_raw = payload_content(report.get("callback_payload")).get("cartrust_json")  # stored sealed (#466)
    if not (isinstance(b64, (str, bytes)) and b64) and not ct_raw:
        raise HTTPException(404, "This ownership report has no stored data. Please contact TradeApp.", headers=NO_STORE)
    if not _render_slots.acquire(blocking=False):
        logger.warning("cartrust: ownership report render refused, all %s slots busy", RENDER_SLOTS)
        raise HTTPException(503, REPORT_BUSY, headers={**NO_STORE, "Retry-After": "30"})
    try:  # handed to the executor now, so the worker always runs and releases the slot
        fut = asyncio.get_running_loop().run_in_executor(None, _render_in_slot, sub, ct_raw, b64, finance)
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


def _report_id(report: dict) -> str:
    """The ownership report a view saw, for its entry (#372 review): the type and when it was ordered (a report ordered
    again is another view)."""
    return f"kredo_cartrust:{report.get('ordered_at') or ''}"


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
        "tyre_estimate": 1, "vehicle_insights": 1, FIELD: 1,
    }
    sub = await db.submissions.find_one({"id": submission_id}, projection)
    if not sub:
        raise HTTPException(404, "Valuation not found")
    admin = current.get("role") == "admin"
    if not admin and not await owns(current, sub):
        raise HTTPException(403, "You cannot access this report")
    report = ((sub.get("reports") or {}).get("kredo_cartrust") or None)
    if not report or report.get("status") != "completed" or (not admin and ownership_withheld(report)):
        raise HTTPException(404, "No completed ownership report for this valuation")

    # The tyre estimate and recalls only while their inputs are unchanged (the app's own check); a stale one, or one
    # made before inputs were fingerprinted, is left out (#390 review).
    from routes.submission_ai import current_ai_results
    ai = {k: sub[k] for k in ("tyre_estimate", "vehicle_insights") if isinstance(sub.get(k), dict)}
    if not admin and "tyres" not in bought(sub, ()):  # its own paid report (#1479)
        ai = {}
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
        pdf_bytes = await ownership_report_pdf(report, sub, original=original and admin,
                                               finance=admin or not finance_withheld(report))
    # The render can take a while: the caller, the car and the report are read again (admins too).
    again = await db.submissions.find_one({"id": submission_id}, {
        "_id": 0, "dealership_id": 1, "dealer_id": 1, **{f"reports.kredo_cartrust.{k}": 1 for k in REPORT_KEY}})

    async def may(fresh: dict) -> bool:
        return bool(again) and await owns(fresh, again)
    await recheck_after_render(current, admin, may, report, ((again or {}).get("reports") or {}).get("kredo_cartrust"))
    # Recorded once the document is built and the caller checked again: a failed build is not a view (#372 review).
    from core import business_events
    shown = "certificate" if certificate else "original" if original and admin else "pdf"
    await business_events.viewed("viewed.paid_report", f"Opened a paid report as a PDF: ownership ({shown})", "submissions",
                                 submission_id, view={"as": shown}, reports=[_report_id(report)],
                                 dealership_id=sub.get("dealership_id"))
    filename =f"{'certificate' if certificate else 'ownership-report'}_{sub.get('reference') or submission_id}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"', **NO_STORE},
    )
