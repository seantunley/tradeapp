"""CarTrust vehicle history via Kredo: ordering, status, the signed vendor callback and the report PDF."""
from __future__ import annotations

import asyncio
import base64 as _base64
import hashlib as _hashlib
import hmac as _hmac
import html
import json as _json
import math
import os
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import httpx as _httpx
import uuid
import docstore
from services.ownership_calendar import plan, read_calendar
from services.cartrust_ownership import ownership_progress
from services import ownership_notifications
import governance
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from pymongo.errors import DuplicateKeyError
from services.cartrust_ownership import REORDER_AFTER, derive_bounded, lists_owners, ownership_fields
from services.kredo_client import get_kredo_client, KredoAPIError
from services.kredo_support import OtherCarsDisc, _condition_label_from_score, _extract_plate_from_license_disk, _kredo_502, _ocr_plate_from_disk_photo

from billing import capture as billing_capture
from core import business_events
from services import cartrust_files
from services.cartrust_store import MAX_PDF_BYTES, payload_content, seal_payload, trimmed_ack
from core.auth import get_current_user
from core.car_fields import car_fields
from core.config import IS_PRODUCTION, SUPPORT_EMAIL, logger
from core.cover_view import ownership_report_view
from core.db import db
from core.report_carry import REPLACED
from core.tenancy import owns
from core.util import now_utc
from core.vin import VIN_RE, typed_vin, vin_unknown
from core import trust_sections

router = APIRouter()


CARTRUST_COST_ZAR = float(os.environ.get("CARTRUST_COST_ZAR", "0"))
CARTRUST_VIN_FEE_ZAR = 100  # standalone CarTrust VIN report, flat fee (vin_reports catalogue)
# Shown to dealers when the vendor reports a failure; the vendor's own text goes to the log only (#386).
OWNERSHIP_FAILED = "The ownership report couldn't be completed. Try ordering it again later."
OTHER_CARS_DISC = ("The licence disc on this car shows a different VIN, so the ownership report wasn't ordered. "
                   "Edit the car, scan its own licence disc, then order again.")
# The order was sent and its answer never came: it may have been accepted, so it is never said to have failed (#1499).
NOT_CONFIRMED = ("Your order was sent, but it isn't confirmed yet. We are checking it, and the report will appear here "
                 "if it went through. You don't need to order it again.")


# Kredo/Whozhoo callback signature header — captured from a real callback
# on 2026-07-24 (see /app/backend/logs/kredo_cartrust_callback.log).
# Both X-WZ-Signature (base64 HMAC-SHA256) and X-WZ-Timestamp (epoch
# seconds) are sent by their v2 webhook signer.
CARTRUST_HMAC_HEADER = os.environ.get("KREDO_CARTRUST_HMAC_HEADER", "x-wz-signature")


CARTRUST_TIMESTAMP_HEADER = os.environ.get("KREDO_CARTRUST_TIMESTAMP_HEADER", "x-wz-timestamp")


class KredoCartrustOrderRequest(BaseModel):
    submission_id: str


@router.post("/kredo/cartrust/order")
async def kredo_cartrust_order(
    payload: KredoCartrustOrderRequest,
    current: dict = Depends(get_current_user),
):
    """Order a CarTrust PDF report for a submission.

    Only the owning dealer may place the order — admins can VIEW a
    delivered CarTrust report but cannot order one on behalf of a
    dealer. This mirrors the same rule the `/submissions/{id}/reports`
    endpoint enforces for other VIN reports (JLR OSH, BMW options,
    etc.), so admins never appear to have "shadow-ordered" a report the
    dealer didn't ask for.

    Kredo processes the request asynchronously and will POST to
    `/api/kredo/cartrust/callback` when the PDF is ready.
    """
    return await order_ownership(payload, current)


async def add_sections(sub_id: str, codes: tuple, actor: dict) -> bool:
    """Add what the dealer wants (ownership, finance history) to the car's existing ownership order: no supplier call.
    On its way: its callback charges each. Delivered already: each one added is charged here, in the same write (never
    when nothing was found). False when there is no such order, or it is only being placed (storing it writes its
    own sections, so one added now would be lost). An order from before #1479 (no sections) holds both."""
    await docstore.prepare(db, ("submissions", *billing_capture.tables()))
    fields = {"_id": 0, "id": 1, "dealership_id": 1, **{f"reports.kredo_cartrust.{k}": 1 for k in (
        "status", "sections", "ownership_status", "ack.client_guid")}}
    async with docstore.transaction(db):
        before = await db.submissions.find_one({"id": sub_id}, fields)
        held = trust_sections.ownership_sections(((before or {}).get("reports") or {}).get("kredo_cartrust") or {})
        if set(codes) <= held:
            return True
        done = await db.submissions.update_one(
            {"id": sub_id, "reports.kredo_cartrust.status": {"$in": ["pending", "completed"]},
             "reports.kredo_cartrust.sections": {"$exists": True}},
            {"$addToSet": {"reports.kredo_cartrust.sections": {"$each": list(codes)}}})
        if not done.matched_count:
            return False
        # Read again now the row is locked: a callback that completed it meanwhile didn't see these, so they are
        # charged here; one that comes after reads them itself. The charge keys refuse a second charge either way.
        sub = await db.submissions.find_one({"id": sub_id}, fields)
        kct = sub["reports"]["kredo_cartrust"]
        if (kct["status"] == "completed" and kct.get("ownership_status") != "no_record"
                and "ownership" in set(codes) - held):
            await billing_capture.report("kredo_cartrust", (kct.get("ack") or {}).get("client_guid") or sub_id,
                                         sub.get("dealership_id"), actor)
        if "finance" in set(codes) - held:
            await trust_sections.charge_finance(sub_id, actor)
    return True


async def order_ownership(payload: KredoCartrustOrderRequest, current: dict, sections: tuple = ("ownership",)) -> dict:
    """The order itself. `sections`: what it is for (core.trust_sections, #1479): the ownership report, finance history
    (the title holders, from the same supplier call) or both. Kept on the order, so its callback charges each."""
    if current.get("role") == "admin":
        raise HTTPException(
            403,
            "Admins cannot order reports on behalf of a dealer. The dealer must place the order themselves.",
        )
    # What the order sends and checks (#555), not the photos or the other reports. The disc photo is read only when the
    # plate must be recovered from it (_disc_photo).
    sub = await db.submissions.find_one({"id": payload.submission_id}, car_fields(*ORDER_FIELDS))
    if not sub:
        raise HTTPException(404, "Valuation not found")
    # Access control — dealers only their own dealership.
    if not await owns(current, sub):
        raise HTTPException(403, "You cannot order a report for another dealership")

    # One canonical VIN, checked as stored (never upper-cased first) and the same one sent and kept (#456).
    if vin_unknown(sub.get("vin")):
        raise HTTPException(400, "Submission does not have a valid VIN")
    vin = typed_vin(sub.get("vin"))
    if not VIN_RE.match(vin):  # a malformed VIN is never sent to a paid supplier (#456)
        raise HTTPException(400, "This car's VIN isn't a valid 17-character VIN, so this report can't be ordered.")

    # Claim the order before calling Kredo (RTE-11): only one request can flip the report to "ordering", so a
    # double tap can't pay Kredo twice. A report still "pending" after 24 h (Kredo never called back) can be
    # ordered again, and an "ordering" claim older than 5 minutes is released only if it provably never reached the
    # supplier: no `dispatched_at` (#326 review 2). A claim that was sent is never released on its own.
    existing = ((sub.get("reports") or {}).get("kredo_cartrust") or None)
    if existing and existing.get("status") == "pending":  # ordered again after no answer: still for all it was for
        sections = tuple(dict.fromkeys((*(existing.get("sections") or ()), *sections)))
    now_dt = datetime.now(timezone.utc)
    claimed_at = now_utc()
    # Our own reference, stored with the claim before the supplier is called (#1499): a report whose order was never
    # answered still finds its car when it arrives.
    guid = str(uuid.uuid4())
    claim = await db.submissions.update_one(
        {"id": payload.submission_id, "retracted": {"$ne": True}, "$or": [
            {"reports.kredo_cartrust": {"$exists": False}},
            {"reports.kredo_cartrust.status": {"$nin": ["pending", "completed", "ordering"]}},
            # Not one the supplier accepted but that was stored only after a failure (`reconcile`, #326 review): staff
            # check it with the supplier first, so it is never sent again on its own. The same rule as can_reorder.
            {"reports.kredo_cartrust.status": "pending", "reports.kredo_cartrust.reconcile": {"$exists": False},
             "$or": [{"reports.kredo_cartrust.hold.deadline_at": {"$exists": False}},
                     {"reports.kredo_cartrust.hold.deadline_at": {"$lte": claimed_at}}],
             "reports.kredo_cartrust.ordered_at": {"$lt": (now_dt - REORDER_AFTER).isoformat()}},
            {"reports.kredo_cartrust.status": "ordering", "reports.kredo_cartrust.dispatched_at": {"$exists": False},
             "reports.kredo_cartrust.ordered_at": {"$lt": (now_dt - timedelta(minutes=5)).isoformat()}},
        ]},
        {"$set": {"reports.kredo_cartrust": {"status": "ordering", "ordered_at": claimed_at, "ordered_by_id": current["id"],
                                                  "ordered_by_role": current.get("role"), "sections": list(sections),
                                                  "vin": vin, "ack": {"client_guid": guid}}}},
    )
    if claim.matched_count == 0:
        # Another order holds it, or it completed meanwhile: the report as it is now, as a dealer may see it (#404).
        now_sub = await db.submissions.find_one({"id": payload.submission_id}, {
            "_id": 0, "retracted": 1, "reports.kredo_cartrust": 1})
        if (now_sub or {}).get("retracted") is True:
            raise HTTPException(409, REPLACED)
        report = ((now_sub or {}).get("reports") or {}).get("kredo_cartrust")
        if set(sections) - trust_sections.ownership_sections(report or {}):
            if not await add_sections(payload.submission_id, sections, current):
                raise HTTPException(409, "This report is being ordered just now. Please try again in a moment.")
            # One bought for finance history alone now holds what this order is for, with no supplier call (#1479).
            report = {**(report or {}), "sections": [*((report or {}).get("sections") or ()), *sections]}
        return {"status": (report or {}).get("status"), "report": ownership_report_view(report), **ownership_progress(report or {})}
    # This claim, and nothing that replaced it: every later write is fenced on it.
    fence = {"id": payload.submission_id, "reports.kredo_cartrust.status": "ordering",
             "reports.kredo_cartrust.ack.client_guid": guid}
    sent: list = []

    async def mark_sent() -> None:
        """Recorded before the supplier is called (#326 review 2). If this write fails, nothing was sent."""
        done = await db.submissions.update_one(fence, {"$set": {"reports.kredo_cartrust.dispatched_at": now_utc()}})
        if not done.matched_count:
            raise HTTPException(409, "This report order changed meanwhile. Please open the car again.")
        sent.append(True)

    try:
        # Every table storing the order and its event touches, opened before the supplier is paid (#326 review 3).
        await business_events.prepare("submissions")
        return await _place_cartrust_order(payload, current, sub, vin, mark_sent, sections, guid, fence)
    except _AcceptedNotStored as kept:
        # The supplier accepted the order (and will bill it), but storing it failed. Never put the previous state
        # back: that would let it be paid for again. Kept as pending, marked for staff to reconcile (#326 review).
        return await _keep_for_reconciliation(payload.submission_id, sub, kept, fence)
    except BaseException as exc:
        if sent and not never_accepted(exc):
            # It reached the supplier and we don't know the outcome (a timeout, a dropped connection, a server error
            # on their side): it may have been accepted, so it is never released or sent again on its own.
            await _keep_unknown(payload.submission_id, sub, vin, guid, fence, exc)
            if isinstance(exc, HTTPException):
                raise HTTPException(502, NOT_CONFIRMED) from exc
            raise
        # The order wasn't placed (refused before sending, or refused by the supplier): put the previous report state
        # back so it can be retried.
        if existing:
            await db.submissions.update_one(fence, {"$set": {"reports.kredo_cartrust": existing}})
        else:
            await db.submissions.update_one(fence, {"$unset": {"reports.kredo_cartrust": ""}})
        raise


def never_accepted(exc: BaseException) -> bool:
    """The order provably wasn't accepted, so it may be placed again: the supplier answered and refused it (a 4xx), or
    it never left (the sign-in failed or no connection was made, #1499)."""
    cause = exc if isinstance(exc, KredoAPIError) else exc.__cause__
    if not isinstance(cause, KredoAPIError):
        return False
    return cause.not_sent or 400 <= int(cause.upstream_status or 0) < 500


async def _keep_unknown(sub_id: str, sub: dict, vin: str, guid: str, fence: dict, exc: BaseException) -> None:
    """A sent order whose outcome is unknown: kept as "ordering" with its `dispatched_at` (never released) and a
    `reconcile` mark for staff, who are told and check with the supplier before anything is ordered again
    (Operations, Ownership History)."""
    logger.error("cartrust_order: the order for %s was sent but its outcome is unknown (%s); kept for staff to "
                 "reconcile, never ordered again on its own", sub_id, type(exc).__name__)
    try:
        await docstore.prepare(db, ("submissions", *STAFF_TABLES))
        async with docstore.transaction(db):
            await db.submissions.update_one(fence, {"$set": {"reports.kredo_cartrust.reconcile": {
                "reason": "sent, outcome unknown", "at": now_utc(), "error": type(exc).__name__}}})
            await tell_staff("ownership_order_unknown", guid, f"Ownership order not confirmed: {sub.get('reference') or sub_id}",
                             "A dealer's ownership order was sent, but the supplier's answer never came. It may have been "
                             "accepted. Ask the supplier for an order with this reference, then release or keep it in "
                             "Operations, Ownership History. Nothing is ordered again until then.",
                             submission_id=sub_id, Car=sub.get("reference") or sub_id, VIN=vin,
                             **{"Order reference": guid})
    except Exception:  # noqa: BLE001  dispatched_at already keeps it from being released; logged for staff
        logger.exception("cartrust_order: could not mark the sent order for %s to reconcile", sub_id)


STAFF_TABLES = (docstore.AUDIT_COLLECTION, "audit_findings", "notify_outbox")  # what tell_staff writes: opened before its transaction


async def tell_staff(kind: str, key: str, title: str, text: str, **facts) -> None:
    """Staff have an ownership order or report to sort out (#1499): one finding in the cockpit and one email to support
    for each `key`, inside the caller's transaction (as cartrust_reorder._alert)."""
    from core import log_scans, notify_outbox
    await log_scans.raise_finding(db, log_scans._finding(kind, "system", "medium", key, title, text, **facts),
                                  datetime.now(timezone.utc))
    rows = "".join(f"<tr><td>{html.escape(k)}</td><td>{html.escape(str(v))}</td></tr>"
                   for k, v in facts.items() if k != "submission_id")
    await notify_outbox.enqueue(f"{kind.replace('_', '-')}:{key}", "email", SUPPORT_EMAIL, {
        "subject": title, "html": f"<p>{html.escape(text)}</p><table>{rows}</table>"})


async def _disc_photo(sub_id: str) -> Optional[str]:
    """The licence-disc photo as uploaded, read only when the plate must be recovered from it (#555): a second, narrow
    read instead of carrying the photo on every order. A record not moved to the photo store yet has it inline, which
    comes first; a moved one has its original in the store (core.photo_store, #552)."""
    row = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "license_disk_photo": 1}) or {}
    if row.get("license_disk_photo"):
        return row["license_disk_photo"]
    from core import photo_store
    return (await photo_store.originals(sub_id, ("license_disk_photo",))).get("license_disk_photo")


async def _place_cartrust_order(payload, current: dict, sub: dict, vin: str, before_send, sections: tuple,
                                guid: str, fence: dict) -> dict:
    calendar, revision = await read_calendar(db)
    raw = await _kredo_order(current, sub, vin, before_send, guid)
    now = now_utc()
    record = {
        "status": "pending",
        "ordered_at": now,
        "hold": plan(calendar, revision, datetime.now(timezone.utc), payload.submission_id, 0),
        "ordered_by_id": current["id"],
        "ordered_by_role": current.get("role"),
        "sections": list(sections),  # what the callback charges (#1479)
        "ordered_by_email": current.get("email"),
        # Kredo's acknowledgement: only the client_guid the callback is matched by (#472); ours when it names none.
        "ack": trimmed_ack(raw) or {"client_guid": guid},
        "vin": vin,
        "cost_zar": CARTRUST_COST_ZAR,
    }
    stored = record
    # From here the supplier has accepted the order: a failure no longer means "not placed" (#326 review). The event
    # can't undo the order (emit_paid keeps the order and writes the event after the commit), and a failed write of
    # the order itself is raised as _AcceptedNotStored, which the caller keeps for staff instead of releasing.
    try:
        async with business_events.change("submissions"):  # the placed order and its named event commit together (#326)
            done = await db.submissions.update_one(fence, {"$set": {"reports.kredo_cartrust": record}})
            if not done.matched_count:
                # Its report arrived before the supplier's answer did (#1499): nothing is written over it.
                stored = await _ordered_report(guid)
                if stored is None:
                    raise RuntimeError("the order's claim was replaced")
            await business_events.emit_paid("report.ordered", f"Ownership report ordered on {sub.get('reference') or payload.submission_id}",
                                            "submissions", payload.submission_id, dealership_id=sub.get("dealership_id"),
                                            kind="kredo_cartrust", status="pending")
    except (Exception, asyncio.CancelledError) as exc:  # noqa: BLE001  any failure after the supplier accepted, a dropped request too
        raise _AcceptedNotStored(record) from exc
    return {"status": stored.get("status"), "report": ownership_report_view(stored), **ownership_progress(stored)}  # never the vendor's acknowledgement


async def _ordered_report(guid: str) -> Optional[dict]:
    """The car's report that holds this order now, found by the order's reference."""
    row = await db.submissions.find_one({"reports.kredo_cartrust.ack.client_guid": guid}, {"_id": 0, "reports.kredo_cartrust": 1})
    return ((row or {}).get("reports") or {}).get("kredo_cartrust")


class _AcceptedNotStored(Exception):
    """The supplier accepted an order, but storing it failed. Carries the order as it should have been stored."""

    def __init__(self, record: dict):
        super().__init__("The supplier accepted the order but it could not be stored")
        self.record = record


RECONCILE_ATTEMPTS = 3


async def _keep_for_reconciliation(sub_id: str, sub: dict, kept: _AcceptedNotStored, fence: dict) -> dict:
    """Store an accepted order whose first write failed, as pending with a `reconcile` mark (#326 review). The mark
    keeps it from being ordered again after 24 hours: staff check with the supplier first. Its callback still matches
    by the acknowledgement. Fenced on this order's own claim, and idempotent (#326 review 2): if the first write did
    commit and only its answer was lost, the claim no longer matches, the stored order carries this order's
    acknowledgement, and nothing more is written, so its one named event stays the only one. A database that can't
    take even this write leaves the claim "ordering" with its `dispatched_at`, which is never released on its own,
    and the error is logged for staff. The dealer is told the order is pending either way, because it is."""
    cause = kept.__cause__
    guid = (kept.record.get("ack") or {}).get("client_guid")
    record = {**kept.record, "reconcile": {"reason": "stored after a failed write", "at": now_utc(),
                                           "error": type(cause).__name__ if cause else None}}
    for attempt in range(RECONCILE_ATTEMPTS):
        try:
            async with business_events.change("submissions"):
                done = await db.submissions.update_one(fence, {"$set": {"reports.kredo_cartrust": record}})
                if done.matched_count:
                    await business_events.emit_paid("report.ordered", f"Ownership report ordered on {sub.get('reference') or sub_id} "
                                                    "(stored after a failure; to reconcile)", "submissions", sub_id,
                                                    dealership_id=sub.get("dealership_id"), kind="kredo_cartrust",
                                                    status="pending", reconcile=True)
            if done.matched_count:
                logger.error("cartrust_order: the supplier accepted the order for %s but storing it failed (%s); kept "
                             "for staff to reconcile, never ordered again on its own", sub_id,
                             type(cause).__name__ if cause else "unknown")
                return {"status": "pending", "report": ownership_report_view(record), **ownership_progress(record or {})}
            row = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "reports.kredo_cartrust": 1}) or {}
            stored = (row.get("reports") or {}).get("kredo_cartrust") or {}
            if guid and (stored.get("ack") or {}).get("client_guid") == guid:
                # The first write committed; only its answer was lost. Already stored, with its one event.
                return {"status": stored.get("status"), "report": ownership_report_view(stored), **ownership_progress(stored or {})}
            logger.error("cartrust_order: the accepted order for %s (client GUID %s) could not be kept because its "
                         "claim was replaced meanwhile; reconcile it with the supplier", sub_id, guid)
            return {"status": stored.get("status"), "report": ownership_report_view(stored), **ownership_progress(stored or {})}
        except Exception:  # noqa: BLE001  tried again; the last failure is logged below
            if attempt + 1 == RECONCILE_ATTEMPTS:
                logger.exception("cartrust_order: could not keep the accepted order for %s; it stays sent and is never "
                                 "released on its own; reconcile it with the supplier", sub_id)
            else:
                logger.warning("cartrust_order: keeping the accepted order for %s failed (attempt %d); trying again",
                               sub_id, attempt + 1, exc_info=True)
                await asyncio.sleep(0.2 * (attempt + 1))
    return {"status": "pending", "report": ownership_report_view(record), **ownership_progress(record or {})}


# The car's fields an order sends and checks (#555), not the photos or the other reports.
ORDER_FIELDS = ("vin", "reports.kredo_cartrust", "license_number", "license_plate", "licence_no", "plate",
                "license_disk_data", "cosmetic_condition", "condition", "mileage", "service_history", "make_name",
                "model_name", "derivative_name", "engine_number", "colour", "year")


async def _kredo_order(current: dict, sub: dict, vin: str, before_send=None, client_guid: Optional[str] = None) -> dict:
    """The supplier call itself, as `current` (the dealer who orders): the plate, recovered from the disc photo when
    needed, and the order. Kredo's raw acknowledgement. Reached from the dealer's order route and from the one
    automatic re-order (routes/cartrust_reorder, #1114), nothing else. `before_send` runs just before the supplier is
    called, after every check that can refuse the order here (#326 review 2): what it records means "sent".
    `client_guid`: our reference for it, stored by the caller before the call (#1499)."""
    dealer_info = current.get("dealer_info") or {}
    try:
        licence_no = _extract_plate_from_license_disk(sub, vin)
    except OtherCarsDisc:  # the saved barcode text is that car's: its photo isn't read either (#1493)
        logger.warning("cartrust_order: the disc text of %s is another car's; not ordered", sub["id"])
        raise HTTPException(400, OTHER_CARS_DISC) from None

    # ---- Fallback: re-OCR the license-disk photo we already have ----
    # `_extract_plate_from_license_disk` only knows how to read the
    # PDF-417 barcode string in `license_disk_data`. When the original
    # decode fell back to LLM-OCR (typical for photos with glare / bad
    # angle / cropped edges — verified on FB-000156), the barcode string
    # is null and no top-level plate field was ever set, so the plate
    # is effectively lost. However, the license-disk photograph itself
    # is stored with the submission and we can re-OCR it on-demand right here
    # to recover the registration. We then persist the recovered plate
    # on the submission so subsequent orders / retries are instant.
    disc_photo = None if licence_no else await _disc_photo(sub["id"])
    if disc_photo:
        try:
            recovered = await _ocr_plate_from_disk_photo(disc_photo, vin)
        except OtherCarsDisc:  # its plate belongs to that car: nothing is saved and no order is sent
            logger.warning("cartrust_order: the disc photo of %s is another car's; not ordered", sub["id"])
            raise HTTPException(400, OTHER_CARS_DISC) from None
        except Exception:
            logger.exception(
                "cartrust_order: license-disk photo re-OCR threw for %s",
                sub["id"],
            )
            recovered = None
        if recovered:
            licence_no = recovered
            # Backfill so we don't OCR again next time.
            await db.submissions.update_one(
                {"id": sub["id"]},
                {"$set": {"license_plate": recovered}},
            )
            logger.info(
                "cartrust_order: recovered the plate for %s from the disc photo",
                sub["id"],
            )

    if not licence_no:
        raise HTTPException(
            400,
            "Registration number could not be determined for this vehicle. "
            "The ownership report needs the licence plate — please re-scan the licence disc.",
        )

    # Use the strongest condition rating we have available — cosmetic tends
    # to be what buyers care about for a history report.
    condition_label = _condition_label_from_score(
        sub.get("cosmetic_condition") or sub.get("condition")
    )

    client = get_kredo_client()  # a client that can't be built fails here, before anything is sent
    if before_send is not None:
        await before_send()
    try:
        raw = await client.order_cartrust_pdf(
            requester_name=(dealer_info.get("first_name") or current.get("email") or "Dealer"),
            requester_surname=(dealer_info.get("last_name") or "User"),
            requester_email=current.get("email") or "noreply@tradeapp.co.za",
            requester_phone=(dealer_info.get("phone") or "0000000000"),
            vin=vin,
            registration_number=(licence_no or ""),
            mileage=int(sub.get("mileage") or 0),
            vehicle_condition=condition_label,
            service_history=str(sub.get("service_history") or ""),
            # Extra vehicle-confirmation hints — previously CarTrust
            # reports showed "NOT SUPPLIED" for Manufacturer, Model
            # Description, Variant, Engine Number, Colour and Year of
            # Registration because we only ever sent VIN + reg. Now
            # we also forward everything the submission knows so the
            # report shows TradeAPP's values in the "Information
            # Supplied" column and a proper MATCH/mismatch verdict.
            manufacturer=str(sub.get("make_name") or ""),
            model=str(sub.get("model_name") or ""),
            variant=str(sub.get("derivative_name") or ""),
            engine_number=str(sub.get("engine_number") or ""),
            colour=str(sub.get("colour") or ""),
            year_of_registration=str(sub.get("year") or ""),
            client_guid=client_guid,
        )
    except KredoAPIError as e:
        raise _kredo_502(e, "ownership_order", sub["id"]) from e
    return raw


CARTRUST_MAX_AGE_SECONDS = int(os.environ.get("KREDO_CARTRUST_MAX_AGE_SECONDS", "900"))


def _signed_at(timestamp: str) -> Optional[float]:
    """When the callback was signed, in epoch seconds (sent as seconds or milliseconds), or None when it can't be
    read. NaN and infinity can't be read: every comparison with NaN is false, so it would pass any age check."""
    try:
        sent = float(timestamp)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(sent):
        return None
    return sent / 1000 if sent > 1e12 else sent  # milliseconds


def _callback_age_seconds(timestamp: str) -> Optional[float]:
    """Seconds since the callback was signed, or None when its timestamp can't be read."""
    sent = _signed_at(timestamp)
    return None if sent is None else datetime.now(timezone.utc).timestamp() - sent


def _learn_mode() -> bool:
    """KREDO_CARTRUST_SKIP_HMAC=1: signatures not checked, for first-time callback activation. Never in production."""
    return os.environ.get("KREDO_CARTRUST_SKIP_HMAC") == "1" and not IS_PRODUCTION


def _callback_secret() -> Optional[bytes]:
    """The key callbacks are signed with: KREDO_CALLBACK_SECRET when Kredo issues a separate one (#187), otherwise
    the API key, as Kredo's callback docs say. None when neither is set."""
    secret = os.environ.get("KREDO_CALLBACK_SECRET") or os.environ.get("KREDO_API_KEY")
    return secret.encode("utf-8") if secret else None


def _legacy_signatures() -> bool:
    """KREDO_CARTRUST_LEGACY_SIGNATURES=true: also accept Kredo's pre-WZ body-only signatures (#184). Not in
    production, where the timestamp must always be signed."""
    return os.environ.get("KREDO_CARTRUST_LEGACY_SIGNATURES", "").lower() == "true" and not IS_PRODUCTION


def _callback_ips() -> set[str]:
    """KREDO_CALLBACK_IPS: the addresses Kredo's callbacks come from (#188), comma-separated. Empty: any address."""
    return {a.strip() for a in (os.environ.get("KREDO_CALLBACK_IPS") or "").split(",") if a.strip()}


_warned_unconfigured = False


def _refuse_unconfigured() -> None:
    """No key to check callbacks with (#189): 503, warned once per process, nothing read or stored."""
    global _warned_unconfigured
    if not _warned_unconfigured:
        _warned_unconfigured = True
        logger.warning("cartrust_callback: neither KREDO_CALLBACK_SECRET nor KREDO_API_KEY is set; callbacks refused (503)")
    raise HTTPException(503, "Ownership report callbacks are not configured on this server")


# Accepted callbacks, remembered so the same signed delivery is applied once (#185). A timestamp passes while within
# CARTRUST_MAX_AGE_SECONDS either side of our clock, so a delivery is kept for twice that, plus a margin; the docstore
# TTL on `at` then deletes it.
DELIVERY_KEEP_SECONDS = 2 * CARTRUST_MAX_AGE_SECONDS + 300
# How long a claim on a delivery holds. Longer than one apply (the PDF download is cut off at CARTRUST_PDF_TIMEOUT_S);
# a claim left by a crash runs out, and Kredo's next retry of that delivery is applied.
DELIVERY_LEASE_SECONDS = 120
CALLBACK_MAX_BYTES = 1024 * 1024  # a callback is JSON with a link to the PDF, never the PDF itself
RETRY_LATER = "Not applied yet. Send this callback again shortly."


def _retry_later() -> HTTPException:
    """A 503 Kredo retries: the delivery was not applied and nothing of it was kept."""
    return HTTPException(503, RETRY_LATER, headers={"Retry-After": "30"})


def _delivery_key(body: bytes, timestamp: str) -> str:
    """The delivery's identity: what is signed (the timestamp and the body), never the signature header as sent, so
    `sha256=<sig>`, `<sig>` and ` <sig> ` are one delivery."""
    return _hashlib.sha256(f"{timestamp}.".encode("utf-8") + body).hexdigest()


async def _claim_delivery(body: bytes, timestamp: str, legacy_body: Optional[bytes] = None) -> Optional[tuple[str, str]]:
    """Claim this delivery for applying: (key, lease token), or None when it was applied already. While another
    request's claim holds, raises a 503 to retry; a claim whose lease ran out (its process died) is taken over.
    `body` is the signed content (canonical); `legacy_body`, the bytes as sent, finds a delivery handled before
    #459 under its old key: applied (a duplicate), being applied (retry), or left by a process that died. A dead
    claim is fenced off once (its holder can never mark it applied) and the delivery is claimed under the new key."""
    coll = db.cartrust_callback_deliveries
    await coll.create_index("at", expireAfterSeconds=DELIVERY_KEEP_SECONDS)  # in-process
    now = datetime.now(timezone.utc)
    if legacy_body is not None and legacy_body != body:
        # ponytail: only needed for DELIVERY_KEEP_SECONDS after #459 is deployed (old rows expire); then removable.
        old_key = _delivery_key(legacy_body, timestamp)
        old = await coll.find_one({"_id": old_key}, {"state": 1, "lease_until": 1, "lease_token": 1}) or {}
        if old.get("state") == "applied":
            return None
        if old.get("state") == "processing":
            if (old.get("lease_until") or "") >= now.isoformat():  # an old process is applying it: Kredo retries
                raise _retry_later()
            fenced = await coll.update_one(  # its process died: _mark_applied under that claim can never match now
                {"_id": old_key, "state": "processing", "lease_token": old.get("lease_token")},
                {"$set": {"state": "superseded", "lease_until": None}})
            if not fenced.modified_count:  # it changed meanwhile: look again on Kredo's retry
                raise _retry_later()
            logger.warning("cartrust_callback: took over an old-key delivery whose claim ran out")
    key, token = _delivery_key(body, timestamp), uuid.uuid4().hex
    lease = {"state": "processing", "lease_token": token,
             "lease_until": (now + timedelta(seconds=DELIVERY_LEASE_SECONDS)).isoformat()}
    try:
        await coll.insert_one({"_id": key, "id": key, "at": now, **lease})
        return key, token
    except DuplicateKeyError:
        pass
    row = await coll.find_one({"_id": key}) or {}
    if row.get("state") == "applied":
        return None
    if row.get("state") == "processing" and (row.get("lease_until") or "") < now.isoformat():
        taken = await coll.update_one({"_id": key, "state": "processing", "lease_token": row.get("lease_token")},
                                      {"$set": lease})
        if taken.modified_count:
            logger.warning("cartrust_callback: took over a delivery whose claim ran out")
            return key, token
    raise _retry_later()


async def _mark_applied(delivery: tuple[str, str]) -> None:
    """Inside the transaction that applies the delivery: mark it applied, under its claim. A claim that ran out and
    was taken over no longer matches: this raises, the transaction rolls back, and only the new holder commits."""
    key, token = delivery
    done = await db.cartrust_callback_deliveries.update_one(
        {"_id": key, "state": "processing", "lease_token": token}, {"$set": {"state": "applied", "lease_until": None}})
    if not done.modified_count:
        raise _retry_later()


async def _release_delivery(delivery: tuple[str, str]) -> None:
    """Not applied: drop the claim (only if still ours), so Kredo's retry is applied rather than waiting out the lease."""
    key, token = delivery
    try:
        await db.cartrust_callback_deliveries.delete_one({"_id": key, "state": "processing", "lease_token": token})
    except Exception:
        logger.exception("cartrust_callback: couldn't release an unapplied delivery; its lease will run out")


_TEXT_FIELDS = ("vin", "download_url", "downloadUrl", "url", "client_guid", "clientGuid", "status", "error", "message")
_LINK_FIELDS = ("download_url", "downloadUrl", "url")
def _callback_payload(obj: Optional[dict]) -> dict:
    """The callback's JSON (parsed by _strict_json) without its unsigned `hmac` object: an object whose known fields
    are text (or absent). Anything else is a 400."""
    if obj is None:
        raise HTTPException(status_code=400, detail="invalid JSON body")
    payload = {k: v for k, v in obj.items() if k != "hmac"}  # not signed: never used, kept or logged (#459 review)
    bad = [k for k in _TEXT_FIELDS if payload.get(k) is not None and not isinstance(payload[k], str)]
    if bad:
        raise HTTPException(400, f"These callback fields must be text: {', '.join(bad)}.")
    return payload


_SIG_RE = re.compile(r"^[A-Za-z0-9+/]{16,200}={0,2}$")  # base64 (hex is a subset); nothing else reaches a MAC
CALLBACK_MAX_DEPTH = 32  # a callback is a flat object with one JSON string in it


def _depth(value: Any) -> int:
    """How deeply a parsed JSON value nests (stops counting past CALLBACK_MAX_DEPTH)."""
    deepest, stack = 0, [(value, 1)]
    while stack:
        v, d = stack.pop()
        deepest = max(deepest, d)
        if d > CALLBACK_MAX_DEPTH:
            break
        if isinstance(v, dict):
            stack.extend((x, d + 1) for x in v.values())
        elif isinstance(v, list):
            stack.extend((x, d + 1) for x in v)
    return deepest


def _strict_json(body: bytes) -> Optional[dict]:
    """The callback body parsed once, strictly (#459 review): UTF-8, a JSON object, no repeated key, no NaN or
    Infinity, at most CALLBACK_MAX_DEPTH levels, and text that writes back as UTF-8 (no lone surrogates). None
    otherwise. The same parse serves the signature check and the callback itself."""
    def no_repeats(pairs: list) -> dict:
        obj: dict = {}
        for k, v in pairs:
            if k in obj:
                raise ValueError("repeated key")
            obj[k] = v
        return obj

    def no_constants(name: str) -> Any:
        raise ValueError(name)

    def finite(text: str) -> float:  # 1e400 would otherwise decode as Infinity
        value = float(text)
        if not math.isfinite(value):
            raise ValueError("number out of range")
        return value
    try:
        obj = _json.loads(body.decode("utf-8"), object_pairs_hook=no_repeats, parse_constant=no_constants,
                          parse_float=finite)
        _json.dumps(obj, ensure_ascii=False, allow_nan=False).encode("utf-8")  # a lone surrogate fails here
    except (ValueError, RecursionError, UnicodeError):  # JSONDecodeError and UnicodeDecodeError are ValueErrors
        return None
    if not isinstance(obj, dict) or _depth(obj) > CALLBACK_MAX_DEPTH:
        return None
    return obj


def _canonical(obj: dict, ascii_only: bool = True) -> bytes:
    """The callback as Kredo signs it (their reply, 7 December 2026, #458): without its `hmac` object, compact JSON,
    keys sorted, values as sent (`cartrust_json` stays a string)."""
    signed = {k: v for k, v in obj.items() if k != "hmac"}
    return _json.dumps(signed, separators=(",", ":"), sort_keys=True, ensure_ascii=ascii_only,
                       allow_nan=False).encode("utf-8")


def _canonical_bodies(obj: Optional[dict]) -> list[bytes]:
    """The canonical forms a signature may be over: non-ASCII as written and as escapes (Kredo's reply doesn't say
    which); each still needs the key. None for a body that didn't parse strictly."""
    if obj is None:
        return []
    out: list[bytes] = []
    for ascii_only in (False, True):
        try:
            s = _canonical(obj, ascii_only)
        except (ValueError, RecursionError, UnicodeError):
            continue
        if s not in out:
            out.append(s)
    return out


def _verify_cartrust_signature(
    body: bytes,
    provided_signature: str,
    timestamp: str = "",
    parsed: Optional[dict] = None,
) -> bool:
    """Verify the HMAC-SHA256 signature Kredo sends on callback POSTs.

    Per Kredo's public callback docs (2026-10-08 handover from Dave):
      * Algorithm: HMAC-SHA256
      * Shared secret: the Kredo API key (same value as `x-api-key`)
      * String to sign: ``f"{timestamp}.{body}"`` where ``timestamp``
        is the integer-epoch value from the ``X-WZ-Timestamp`` header
        and ``body`` is the exact request bytes (the document) or, as Kredo
        actually signs (their reply, 7 December 2026, #458), the JSON
        without its ``hmac`` object, compact, keys sorted
        (``_canonical_bodies``). ``parsed``, when given, is a dict the
        body's one strict parse is kept in (``"obj"``), made only after the
        cheap checks and only if the raw form doesn't verify.
      * Encoding: base64 of the raw digest (NOT hex).

    The signing key is ``KREDO_CALLBACK_SECRET`` when Kredo issues a
    separate one, else the API key (#187, `_callback_secret`).

    The timestamp is required and signed (#184): a callback without one, or
    with one we can't read or more than CARTRUST_MAX_AGE_SECONDS from our
    clock, is refused. Kredo's older pre-WZ schemes (the raw body alone,
    hex or base64) don't sign the timestamp, so a captured callback could
    be resent under any time: they are accepted only while
    ``KREDO_CARTRUST_LEGACY_SIGNATURES=true`` is set, and never in
    production.

    While ``KREDO_CARTRUST_SKIP_HMAC=1`` is set, verification is bypassed
    entirely — "learn mode" for first-time callback activation.
    """
    if _learn_mode():
        logger.warning(
            "cartrust_callback: HMAC verification BYPASSED via KREDO_CARTRUST_SKIP_HMAC=1"
        )
        return True
    secret = _callback_secret()
    if secret is None:  # the callback route answers 503 before it gets here (#189)
        return False
    provided = (provided_signature or "").strip()
    if provided.lower().startswith("sha256="):
        provided = provided.split("=", 1)[1].strip()
    if not _SIG_RE.match(provided):  # not base64 or hex: refused before any MAC (and never a non-ASCII compare)
        return False

    # Kredo's scheme: sign "<timestamp>.<body>", base64, where the body is the raw bytes (their document) or, as
    # Kredo's callbacks actually do (their reply, #458), the canonical JSON. The timestamp is checked first: a
    # captured callback replayed later carries an old one (#162), and nothing is computed for it.
    if timestamp:
        age = _callback_age_seconds(timestamp)
        if age is None or abs(age) > CARTRUST_MAX_AGE_SECONDS:
            logger.warning("cartrust_callback: timestamp %s; refused", "unreadable" if age is None else f"{int(age)} s off")
            return False
        prefix = f"{timestamp}.".encode("utf-8")

        def signs(message: bytes) -> bool:
            mac = _hmac.new(secret, prefix + message, _hashlib.sha256).digest()
            return _hmac.compare_digest(provided, _base64.b64encode(mac).decode("ascii"))
        if signs(body):
            return True
        cache = parsed if parsed is not None else {}
        if "obj" not in cache:
            cache["obj"] = _strict_json(body)
        if any(signs(form) for form in _canonical_bodies(cache["obj"])):
            return True

    if not _legacy_signatures():
        return False
    # Kredo's pre-WZ callback: the raw body signed, hex-encoded or base64-encoded (no timestamp signed).
    mac_raw = _hmac.new(secret, body, _hashlib.sha256)
    hex_sig = mac_raw.hexdigest()
    b64_sig = _base64.b64encode(mac_raw.digest()).decode("ascii")
    return (
        _hmac.compare_digest(provided.lower(), hex_sig)
        or _hmac.compare_digest(provided, b64_sig)
    )


CARTRUST_PDF_MAX_BYTES = MAX_PDF_BYTES  # a CarTrust PDF is ~50 KB; the one size source (services/cartrust_store)
CARTRUST_PDF_TIMEOUT_S = 30.0  # the whole download
_PDF_TYPES = {"application/pdf", "application/octet-stream", "binary/octet-stream"}  # S3 sends binary/octet-stream
_PDF_TRANSPORT: Optional[_httpx.AsyncBaseTransport] = None  # tests put a mock transport here


class CartrustPdfRefused(Exception):
    """The report link, or what it returned, was refused for good (#186). The message is the reason shown on the
    report; it is always our own text, never the storage's."""


class CartrustPdfUnavailable(Exception):
    """The report couldn't be downloaded this time (a timeout, a network error, the storage busy or failing): the
    callback isn't applied and Kredo's retry tries again. The message is for the log only."""


# Amazon S3 endpoints only (bucket.s3.amazonaws.com, bucket.s3.<region>.amazonaws.com, s3.<region>.amazonaws.com),
# not the rest of amazonaws.com (API gateways, load balancers, EC2 hosts anyone can run).
_S3_HOST = re.compile(r"(?:[a-z0-9][a-z0-9.-]*\.)?s3(?:[.-][a-z]{2}(?:-[a-z]+)+-\d+)?\.amazonaws\.com")


def _pdf_hosts() -> list[str]:
    """KREDO_CARTRUST_PDF_HOSTS: hosts the report may be downloaded from, comma-separated; `*.example.com` matches
    any subdomain. Set it to the host of Kredo's report bucket. Unset: any Amazon S3 host (_S3_HOST)."""
    raw = os.environ.get("KREDO_CARTRUST_PDF_HOSTS") or ""
    return [h.strip().lower() for h in raw.split(",") if h.strip()]


def _pdf_host_allowed(host: str) -> bool:
    hosts = _pdf_hosts()
    if not hosts:
        return bool(_S3_HOST.fullmatch(host))
    return any(host == p or (p.startswith("*.") and host.endswith(p[1:])) for p in hosts)


def _pdf_link_refusal(url: str) -> Optional[str]:
    """Why the report link may not be fetched, or None when it may."""
    try:
        u = _httpx.URL(url)
    except Exception:  # silent-ok: the refusal is returned, and the caller records it with the report
        return "The report link isn't a valid address."
    if u.scheme != "https":
        return "The report link isn't https."
    if u.port not in (None, 443):
        return "The report link uses an unexpected port."
    if u.userinfo:
        return "The report link carries a user name or password."
    host = (u.host or "").lower().rstrip(".")
    if not host or not _pdf_host_allowed(host):
        logger.warning("cartrust_callback: report host %s isn't allowed (KREDO_CARTRUST_PDF_HOSTS)", host or "missing")
        return "The report link isn't on the report storage we accept."
    return None


async def _download_pdf(url: str) -> bytes:
    """The PDF at `url`: no redirects, streamed with a size cap, a PDF content type and the %PDF header."""
    async with _httpx.AsyncClient(timeout=CARTRUST_PDF_TIMEOUT_S, follow_redirects=False, transport=_PDF_TRANSPORT) as http:
        async with http.stream("GET", url) as r:
            if r.is_redirect:
                raise CartrustPdfRefused("The report link redirects elsewhere.")
            if r.status_code in (408, 425, 429) or r.status_code >= 500:
                raise CartrustPdfUnavailable(f"storage answered {r.status_code}")
            if r.status_code != 200:  # e.g. 403: the link's signature expired or is wrong
                raise CartrustPdfRefused(f"The report storage answered {r.status_code}.")
            if r.headers.get("content-type", "").split(";")[0].strip().lower() not in _PDF_TYPES:
                raise CartrustPdfRefused("The report link didn't return a PDF.")
            too_big = CartrustPdfRefused("The report is larger than 10 MB.")
            length = r.headers.get("content-length") or ""
            if length.isdigit() and int(length) > CARTRUST_PDF_MAX_BYTES:
                raise too_big
            data = bytearray()
            async for chunk in r.aiter_bytes():
                data += chunk
                if len(data) > CARTRUST_PDF_MAX_BYTES:
                    raise too_big
    if not data.startswith(b"%PDF"):
        raise CartrustPdfRefused("The report link didn't return a PDF.")
    return bytes(data)


async def _fetch_and_host_cartrust_pdf(
    submission_id: str, download_url: str
) -> Optional[dict]:
    """Fetch the CarTrust PDF from Kredo's presigned S3 URL.

    Returns a dict describing where the PDF now lives:
        {"pdf_b64": "<base64 bytes>", "size_bytes": <int>}

    We store the PDF inline (base64) on the submission's report record —
    CarTrust PDFs are ~50 KB so document size stays well within Mongo's
    16 MB per-doc limit even with a couple of them per submission, and
    inline storage lets us serve authenticated downloads through our own
    backend without leaning on any third-party delivery config.

    The link comes from the callback body, so it is checked first (#186): https on a host in
    KREDO_CARTRUST_PDF_HOSTS, no redirects, at most CARTRUST_PDF_TIMEOUT_S in all, at most CARTRUST_PDF_MAX_BYTES,
    and it must be a PDF. Anything else raises CartrustPdfRefused with a plain reason; nothing it returned is kept.
    A failure that may pass (a timeout, a network error, the storage busy) raises CartrustPdfUnavailable instead.
    """
    why = _pdf_link_refusal(download_url)
    if why:
        raise CartrustPdfRefused(why)
    try:
        pdf_bytes = await asyncio.wait_for(_download_pdf(download_url), CARTRUST_PDF_TIMEOUT_S)
    except (asyncio.TimeoutError, _httpx.TransportError) as e:
        raise CartrustPdfUnavailable(type(e).__name__) from None

    result: dict[str, Any] = {
        "pdf_b64": _base64.b64encode(pdf_bytes).decode("ascii"),
        "size_bytes": len(pdf_bytes),
    }

    return result


def _content_refresh(fields: dict, ownership_status: str, prefix: str) -> dict:
    """The content a later callback may write to an already completed report. Ownership can be added, never
    taken away: an empty or unreadable ownership section doesn't replace the stored one."""
    if ownership_status == "populated":
        return fields
    kept = {k: v for k, v in fields.items() if not k.startswith(prefix + "ownership_")}
    # The new content isn't derived here: the report is unstamped, so the status poll and the background worker
    # derive it from what is now stored (#473 re-review).
    kept[prefix + "ownership_derivation"] = None
    return kept


@router.post("/kredo/cartrust/callback")
async def kredo_cartrust_callback(request: Request):
    """Webhook receiver for Kredo CarTrust PDF completions.

    Kredo POSTs here with an HMAC-signed body containing the presigned
    `download_url` (15-min TTL). We verify the signature, fetch the PDF,
    keep it with the report for permanence, and mark the submission's
    report record as completed.

    NOTE: this endpoint is intentionally unauthenticated (no Bearer). It
    is protected by the HMAC signature, and before the body is read by
    Kredo's addresses when KREDO_CALLBACK_IPS is set (#188) and by a key
    being configured at all (#189). An accepted delivery is applied once
    (#185): it is claimed with a lease, and marked applied in the same
    transaction as its writes. The same signed callback again is answered
    200 "duplicate" once applied, and 503 (retry) while another request
    holds the claim; a claim left by a crash runs out and the next retry
    applies it. Anything not applied (e.g. the PDF download failed for
    now) is answered 503 with nothing kept, so Kredo's retry applies it.
    """
    allowed = _callback_ips()
    if allowed:
        ip = governance.request_ip(request)  # the address our proxy saw, never a caller-supplied header
        if ip not in allowed:  # an unknown address fails closed
            logger.warning("cartrust_callback: refused from %s, not in KREDO_CALLBACK_IPS", ip or "unknown")
            raise HTTPException(403, "This address may not send ownership report callbacks.")
    if _callback_secret() is None and not _learn_mode():
        _refuse_unconfigured()
    declared = request.headers.get("content-length") or ""  # always sent: server.py refuses a chunked body
    if declared.isdigit() and int(declared) > CALLBACK_MAX_BYTES:
        raise HTTPException(413, "The callback is too large.")
    body = await request.body()
    if len(body) > CALLBACK_MAX_BYTES:
        raise HTTPException(413, "The callback is too large.")

    # Header names only: values (signatures) and the body (personal data) are never written to a file or log.
    # The old "learn mode" capture wrote both to logs/kredo_cartrust_callback.log, served by a debug endpoint
    # (removed, ARCH-11); every callback is on the audit trail instead.
    logger.info("cartrust_callback received: %d bytes, headers=%s", len(body), sorted(request.headers.keys()))

    provided = request.headers.get(CARTRUST_HMAC_HEADER) or request.headers.get(
        CARTRUST_HMAC_HEADER.title()
    ) or ""
    # Timestamp (header name configurable via KREDO_CARTRUST_TIMESTAMP_HEADER)
    # feeds into the HMAC string-to-sign per Kredo's current spec. Without
    # one the callback is refused (#184), unless the legacy schemes are on.
    timestamp = (
        request.headers.get(CARTRUST_TIMESTAMP_HEADER)
        or request.headers.get(CARTRUST_TIMESTAMP_HEADER.title())
        or ""
    )
    parsed: dict = {}  # the body's one strict parse, made after the cheap checks (#459 review)
    if not _verify_cartrust_signature(body, provided, timestamp=timestamp, parsed=parsed):
        logger.warning("cartrust_callback: HMAC verification failed")
        raise HTTPException(status_code=401, detail="signature verification failed")

    request.state.webhook_verified = not _learn_mode()
    payload = _callback_payload(parsed["obj"] if "obj" in parsed else _strict_json(body))
    # One delivery however it was formatted: its identity is the signed content (canonical, without the unsigned
    # hmac object), not the bytes as sent (#459 review).
    delivery = await _claim_delivery(_canonical(payload), timestamp, legacy_body=body)
    if delivery is None:
        logger.info("cartrust_callback: the same signed callback again; nothing changed")
        # Applied before, matched to its order, with its certificate still pending: fetched now (#471, #472).
        await _retry_certificate(_delivery_key(_canonical(payload), timestamp), payload, _signed_at(timestamp))
        request.state.webhook_duplicate = True
        return {"ok": True, "duplicate": True}
    try:
        return await _apply_callback(payload, delivery, _signed_at(timestamp))
    except BaseException:
        # Not applied (a retryable failure, an error): nothing of it was kept, so Kredo's retry is applied.
        # A crash before this line leaves the claim to run out instead.
        await _release_delivery(delivery)
        raise


def _newest_so_far(field: str, signed_at: Optional[float]) -> dict:
    """Filter: no callback signed later than this one has been applied here, so an older one arriving late can't
    overwrite a newer one. Without a readable timestamp (development's legacy signatures only), no order is known."""
    if signed_at is None:
        return {}
    return {"$or": [{field: {"$exists": False}}, {field: {"$lte": signed_at}}]}


async def _fetch_report(ref: Optional[str], url: Optional[str]) -> tuple[Optional[dict], Optional[str]]:
    """(the callback's report, why it was refused for good). Raises the 503 that has Kredo send the callback again when
    the download may pass next time: nothing is kept."""
    if not url:
        return None, None
    try:
        return await _fetch_and_host_cartrust_pdf(ref, url), None
    except CartrustPdfRefused as e:  # the link or its answer refused for good (#186): our plain reason
        logger.warning("cartrust_callback: report download refused (ref=%s): %s", ref, e)
        return None, str(e)
    except Exception as e:  # may pass (CartrustPdfUnavailable) or unexpected: nothing kept, Kredo retries
        logger.warning("cartrust_callback: report download failed, not applied, retry asked (ref=%s): %s", ref,
                       e if isinstance(e, CartrustPdfUnavailable) else type(e).__name__)
        raise _retry_later() from None


# A report that matches no order keeps its PDF inside the sealed content of its quarantine row (#1499): the link lapses
# in 15 minutes, long before a person looks. Small enough for that content to be opened again (MAX_SEALED, 2 MB).
KEPT_PDF = "report_pdf_b64"
KEPT_PDF_MAX = 1024 * 1024


async def _quarantine(payload: dict, delivery: tuple[str, str], signed_at: Optional[float], reason: str, vin: str,
                      client_guid: Optional[str], status: str, url: Optional[str]) -> dict:
    """A callback that matches no order: kept whole with its report, listed in Operations, Ownership History, and staff
    are told once. A person attaches it to its order or dismisses it (routes/operations_ownership), never a guess."""
    fetched, refused = await _fetch_report("unmatched", url)
    if fetched and fetched["size_bytes"] > KEPT_PDF_MAX:
        fetched, refused = None, "The report is too large to keep."
    kept = seal_payload({**payload, KEPT_PDF: fetched["pdf_b64"] if fetched else None})
    row_id = str(uuid.uuid4())
    async with docstore.transaction(db):
        await _mark_applied(delivery)
        await db.cartrust_unmatched_callbacks.insert_one({
            "id": row_id, "received_at": now_utc(), "reason": reason, "vin": vin, "client_guid": client_guid,
            "status": status, "payload": kept, "resolved": False, "signed_at": signed_at, "has_report": bool(fetched),
            "fetch_error": refused})
        await tell_staff("ownership_report_unmatched", str(client_guid or row_id), "An ownership report matches no order",
                         "The supplier sent an ownership report that matches no order. It is kept in Operations, "
                         "Ownership History: attach it to its order there, or dismiss it.",
                         VIN=vin or "unknown", Reason=reason, **{"Order reference": client_guid or "none"})
    logger.warning("cartrust_callback quarantined (%s) vin=%s", reason, vin)
    return {"ok": True, "matched": False, "quarantined": True}


async def attach_kept(row: dict, client_guid: str, settle) -> dict:
    """A kept report put on the order a person chose for it (#1499), by exactly the writes of that order's own callback:
    completed and charged once, under the order's reference. `settle` runs first inside the same transaction (the
    row is settled, the person checked again)."""
    content = payload_content(row.get("payload"))
    pdf = content.get(KEPT_PDF)
    if not isinstance(pdf, str) or not pdf:
        raise HTTPException(409, "No copy of this report was kept, so it can't be attached.")
    fetched = {"pdf_b64": pdf, "size_bytes": len(_base64.b64decode(pdf))}
    payload = {k: v for k, v in content.items() if k not in (KEPT_PDF, "clientGuid")}
    return await _apply_callback({**payload, "client_guid": client_guid}, None, row.get("signed_at"),
                                 attach=(fetched, settle))


class _OrderMoved(Exception):
    """The order left the car it was matched on while its report was being fetched (#1499): it was replaced by a new
    order, or the car was edited. Nothing was written."""


async def _apply_callback(payload: dict, delivery: Optional[tuple[str, str]], signed_at: Optional[float],
                          attach: Optional[tuple] = None) -> dict:
    """_apply_once, matched again when the order moved meanwhile: a report that was paid for is put where its order is
    now, or kept for staff when no car holds that order any more. It is never marked applied and dropped."""
    for _attempt in range(3):
        try:
            return await _apply_once(payload, delivery, signed_at, attach)
        except _OrderMoved:
            logger.warning("cartrust_callback: the order moved while its report was applied; matching it again")
    raise _retry_later()


async def _apply_once(payload: dict, delivery: Optional[tuple[str, str]], signed_at: Optional[float],
                      attach: Optional[tuple]) -> dict:
    """Apply a verified, claimed callback: match it to its order and record the report (or quarantine it). Every
    outcome is written in one transaction with _mark_applied; a failure that may pass raises a 503 with nothing kept.
    The certificate (#471) is written on its own fences in the same transaction; one that may still come is asked for
    again by a 503 after the report is applied (the retry is a duplicate, which fetches only the certificate).
    `attach` (attach_kept): (the report as it was kept, what settles it in place of the delivery). It must land on its
    order, or nothing is written."""
    started = time.monotonic()
    await docstore.prepare(db, ("submissions", "vin_report_orders", "cartrust_callback_deliveries",
                                "cartrust_unmatched_callbacks", *ownership_notifications.TABLES, *cartrust_files.TABLES,
                                *STAFF_TABLES, *billing_capture.tables()))

    async def settled() -> None:
        await (attach[1]() if attach else _mark_applied(delivery))

    # The docs describe the callback as containing at minimum:
    #   { "vin": ..., "download_url": ..., "client_guid": ..., "status": ... }
    # We tolerate different top-level keys defensively.
    vin = typed_vin(payload.get("vin"))
    download_url = (
        payload.get("download_url")
        or payload.get("downloadUrl")
        or payload.get("url")
    )
    kredo_status = (payload.get("status") or "completed").lower()

    # Locate the order by the client_guid we sent with it: it identifies one order exactly. A callback without
    # one, or whose id matches nothing, is quarantined for an admin to resolve, never matched by VIN (two
    # dealerships can order the same VIN, and a guess would hand one dealership's report to the other). One whose
    # VIN differs from the order's is quarantined too.
    sub: Optional[dict] = None
    vin_order: Optional[dict] = None
    client_guid = payload.get("client_guid") or payload.get("clientGuid")
    guid_field = "reports.kredo_cartrust.ack.client_guid"
    sub_projection = {"_id": 0, "id": 1, "reports.kredo_cartrust.status": 1, "reports.kredo_cartrust.vin": 1,  # fences
                      "dealership_id": 1, "reports.kredo_cartrust.ordered_by_id": 1,  # who is charged, who ordered
                      "reports.kredo_cartrust.ordered_by_role": 1,
                      "reports.kredo_cartrust.ordered_at": 1,
                      "reports.kredo_cartrust.auto_reorder.first_client_guid": 1}  # which attempt a callback is for
    if client_guid:
        sub = await db.submissions.find_one({guid_field: client_guid}, sub_projection)
        if not sub:
            vin_order = await db.vin_report_orders.find_one(
                {"report_type": "kredo_cartrust", "kredo_client_guid": client_guid},
                {"_id": 0, "id": 1, "status": 1, "vin": 1, "dealership_id": 1, "user_id": 1, "user_role": 1}
            )
        if not sub and not vin_order:
            # A late part of an order the system re-ordered (#1114): the report now waits on the re-order, but owners
            # from the first order are still taken. Looked up only for a callback nothing else matched (rare).
            guid_field = "reports.kredo_cartrust.auto_reorder.first_client_guid"
            sub = await db.submissions.find_one({guid_field: client_guid}, sub_projection)
    order_vin = typed_vin(((sub or {}).get("reports") or {}).get("kredo_cartrust", {}).get("vin")
                          or (vin_order or {}).get("vin"))
    reason = None
    if not sub and not vin_order:
        reason = "no client_guid" if not client_guid else "no order with this client_guid"
    elif vin and order_vin and vin != order_vin:
        reason = "the VIN differs from the order's"
    if reason and attach:
        raise HTTPException(409, "That order has changed. Refresh and choose again.")
    if reason:
        return await _quarantine(payload, delivery, signed_at, reason, vin, client_guid, kredo_status, download_url)
    # What is kept (#466, services/cartrust_store): plain metadata, the rest sealed; no link, no ID number.
    kept = seal_payload(payload)

    sub_id = sub["id"] if sub else None
    vin_order_id = vin_order["id"] if vin_order else None
    now = now_utc()
    # Only a hint for the fetch below: every state change re-checks "not completed" inside its own update.
    already_completed = (
        ((sub or {}).get("reports") or {}).get("kredo_cartrust", {}).get("status") == "completed"
        or (vin_order or {}).get("status") == "completed"
    )
    # Every write re-checks, as it commits, that the order is still the one this callback is for (a re-order gives
    # the submission a new client_guid) and that no callback signed later has been applied to it.
    # A car's report can wait on two orders: the dealer's and the system's one re-order (#1114). A callback of either
    # fills the report (owners in either are kept), and each order keeps its own signing order, so one signed later in
    # the other order never blocks it. Both fences hold at commit, whichever order replaced `ack` in the meantime.
    first_guid = (((sub or {}).get("reports") or {}).get("kredo_cartrust", {}).get("auto_reorder") or {}).get("first_client_guid")
    stamp_field = ("reports.kredo_cartrust.auto_reorder.callback_signed_at" if first_guid and client_guid != first_guid
                   else "reports.kredo_cartrust.callback_signed_at")
    attempt = {"$or": [{"reports.kredo_cartrust.ack.client_guid": client_guid},
                       {"reports.kredo_cartrust.auto_reorder.first_client_guid": client_guid}]}
    sub_match = {"id": sub_id, "$and": [attempt], **_newest_so_far(stamp_field, signed_at)}
    order_match = {"id": vin_order_id, "kredo_client_guid": client_guid, **_newest_so_far("callback_signed_at", signed_at)}
    sub_open = {**sub_match, "reports.kredo_cartrust.status": {"$ne": "completed"}}
    order_open = {**order_match, "status": {"$ne": "completed"}}
    sub_stamp = {} if signed_at is None else {stamp_field: signed_at}
    order_stamp = {} if signed_at is None else {"callback_signed_at": signed_at}

    async def still_its_car() -> None:
        """Inside the transaction, when nothing was written: only because a later callback came first."""
        if sub_id and not await db.submissions.find_one({"id": sub_id, **attempt}, {"_id": 0, "id": 1}):
            raise _OrderMoved

    if kredo_status in ("failed", "error", "rejected"):
        # A failure never touches a completed (delivered) report, even one completed a moment ago. Dealers see our
        # own message; the vendor's text goes to the log only (#386).
        logger.warning("cartrust_callback: vendor reported failure (sub=%s order=%s, status=%s, message %s)", sub_id,
                       vin_order_id, kredo_status, "given" if payload.get("error") or payload.get("message") else "none")
        changed = 0
        async with docstore.transaction(db):
            await settled()
            if sub_id:
                changed += (await db.submissions.update_one(
                    sub_open,
                    {"$set": {
                        "reports.kredo_cartrust.status": "failed",
                        "reports.kredo_cartrust.failed_at": now,
                        "reports.kredo_cartrust.error": OWNERSHIP_FAILED,
                        **sub_stamp,
                    }},
                )).matched_count
            if vin_order_id:
                # An order already released stays released (expired): the failure is recorded beside it (RR-29).
                changed += (await db.vin_report_orders.update_one(
                    {**order_match, "status": "expired"}, {"$set": {"vendor_failed_at": now, **order_stamp}},
                )).matched_count
                changed += (await db.vin_report_orders.update_one(
                    {**order_open, "status": {"$nin": ["completed", "expired"]}},
                    {"$set": {"status": "failed", "error": OWNERSHIP_FAILED, "completed_at": now, **order_stamp}},
                )).matched_count
            if not changed:
                await still_its_car()
        if not changed:
            logger.warning("cartrust_callback: failure ignored: report completed, re-ordered or a later callback "
                           "applied (sub=%s order=%s)", sub_id, vin_order_id)
            return {"ok": True, "matched": True, "ignored": True}
        return {"ok": True, "matched": True, "status": "failed"}

    fetched, fetch_error = (attach[0], None) if attach else await _fetch_report(sub_id or vin_order_id, download_url)

    # The certificate Kredo sends beside the report (#471): fetched the same safe way, within the delivery's lease,
    # stored sealed, for admins only. One that can't be fetched doesn't hold the report up.
    certificate, certificate_error, certificate_may_pass = await _fetch_certificate(
        payload, sub_id or vin_order_id, started)
    # Where it goes: this order, as matched now (its guid, its VIN), recorded on the delivery for a retry.
    certificate_target = {"coll": "submissions" if sub_id else "vin_report_orders", "id": sub_id or vin_order_id,
                          "guid": client_guid,
                          "vin": (((sub or {}).get("reports") or {}).get("kredo_cartrust") or {}).get("vin")
                          if sub_id else (vin_order or {}).get("vin")}

    if already_completed and not fetched:
        # e.g. an ownership update whose PDF was refused: keep the delivered report as it is; a certificate it brings
        # is still stored (it never replaces the report).
        logger.warning("cartrust_callback: update for completed report not applied (sub=%s order=%s): %s",
                       sub_id, vin_order_id, fetch_error or "no download_url")
        files: dict = {}
        async with docstore.transaction(db):
            await settled()
            await _write_certificate(certificate_target, signed_at, certificate, certificate_error, files=files)
            if certificate_may_pass:
                await _certificate_pending(delivery, certificate_target)
            await cartrust_files.store(files)
        if certificate_may_pass:
            raise _retry_later()  # applied; Kredo's retry is a duplicate that fetches the certificate again
        return {"ok": True, "matched": True, "status": "completed", "ignored": True}

    set_updates: dict = {
        "reports.kredo_cartrust.callback_payload": kept,
        "reports.kredo_cartrust.fetch_error": fetch_error,
        **sub_stamp,
    }
    first_completion = {
        "reports.kredo_cartrust.status": "completed" if fetched else "failed",
        "reports.kredo_cartrust.completed_at": now,
    }
    sub_files: dict = {}  # the PDF's sealed file, once the cutover puts it in the store, not on the record (#588)
    if fetched:
        set_updates.update({f"reports.kredo_cartrust.{k}": v for k, v in cartrust_files.fields(
            "submissions", "pdf_b64", fetched["pdf_b64"], sub_files).items()})
        set_updates["reports.kredo_cartrust.pdf_size_bytes"] = fetched["size_bytes"]

    # Ownership at a glance (#467, #473 review): the PDF's confirmed owner rows, else the callback JSON; "no_record"
    # only when that is authoritative, "unknown" when the evidence couldn't be read. Stamped with the derivation's
    # version and source, so it isn't derived again from the same data. A later callback with owners replaces it
    # (_content_refresh writes ownership only when populated).
    # Derived from the content as kept, through the same bounded admission as every derivation (#473 re-review):
    # busy or slow, the report is left unstamped and the status poll or the background worker derives it.
    pdf_b64 = (fetched or {}).get("pdf_b64")
    derived = await derive_bounded(f"callback:{sub_id or vin_order_id}", lambda: (
        payload_content(kept), _base64.b64decode(pdf_b64) if pdf_b64 else None))
    ownership_status = derived[0] if derived else None
    # A later callback carrying title holders but listing no owner leaves ownership to the worker, which derives it
    # with the owners on record in hand: they are kept and the title holders added (#1087 review).
    title_only = bool(derived and (derived[1] or {}).get("timeline") and not lists_owners(derived[1]))
    refresh_status = None if title_only else ownership_status

    ownership = ownership_fields(*derived[:2], None, derived[2]) if derived else {"ownership_derivation": None}
    set_updates.update({f"reports.kredo_cartrust.{k}": v for k, v in ownership.items()})
    set_updates["reports.kredo_cartrust.last_callback_at"] = now

    # Persist the first check with the first delivery. A later delivery cannot reset the clock.
    hold = None
    if sub_id and fetched and ownership_status in ("not_included", "unknown", None):
        hold = plan(*await read_calendar(db), datetime.now(timezone.utc), sub_id, 1)
        if ownership_status != "not_included":
            hold["verification_pending"] = True
        first_completion["reports.kredo_cartrust.hold"] = hold

    applied = 0
    delivered = False  # a car's report delivered for the first time by this callback
    files: dict = {}  # sealed files the records written here name, stored after the row writes (#588)
    async with docstore.transaction(db):  # state, content and the delivery's "applied" commit together or not at all
        await settled()
        if sub_id:
            first = await db.submissions.update_one(sub_open, {"$set": {**set_updates, **first_completion}})
            applied += first.matched_count
            delivered = bool(first.matched_count and fetched)
            if first.matched_count and fetched and ownership_status != "no_record":
                # The report reached the dealer for the first time: charged now, with the completion (billing, #863),
                # if the ownership report is what it was ordered for (#1479; finance history is charged below).
                # Read after the completion locked the row: a pick added while it was on its way is either seen here
                # or, arriving after, finds the report completed and is charged by the pick itself.
                ordered = (sub.get("reports") or {}).get("kredo_cartrust") or {}
                actor = {"id": ordered.get("ordered_by_id"), "role": ordered.get("ordered_by_role")}
                now_kct = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "reports.kredo_cartrust.sections": 1})
                if trust_sections.charges_ownership(((now_kct or {}).get("reports") or {}).get("kredo_cartrust") or {}):
                    await billing_capture.report("kredo_cartrust", client_guid, sub.get("dealership_id"), actor)
            if not first.matched_count and fetched:
                # Completed already, maybe a moment ago by another callback: refresh the content only from a
                # verified PDF, never from a failed fetch, and never the status (#37 RR-5).
                first = await db.submissions.update_one(
                    sub_match, {"$set": _content_refresh(set_updates, refresh_status, "reports.kredo_cartrust.")})
                applied += first.matched_count
            if first.matched_count:
                if fetched and ownership_status == "populated":
                    await ownership_notifications.mark_received(db, sub_id=sub_id)
                files |= sub_files
                await trust_sections.charge_finance(sub_id)  # this delivery, or a later one, may bring a title holder
                # No tyre estimate and recall check follows the report any more: it is made only when the dealer picks
                # it for the Trust Report (#1479, routes/report_ai.request).

        if vin_order_id:
            completed_ok = bool(fetched)
            order_files: dict = {}  # its sealed file, once the cutover puts it in the store (#589)
            result_data = {
                "callback_payload": kept,
                **cartrust_files.fields("vin_report_orders", "pdf_b64", (fetched or {}).get("pdf_b64"), order_files),
                "pdf_size_bytes": (fetched or {}).get("size_bytes"),
                **ownership,
            }
            # Status and completion date are set once, on first completion; a report arriving after its order
            # expired is still delivered.
            once = {"status": "completed" if completed_ok else "failed", "completed_at": now}
            if not completed_ok:
                once["error"] = fetch_error or "Vendor could not deliver the PDF."
            first = await db.vin_report_orders.update_one(
                order_open, {"$set": {"result_data": result_data, **once, **order_stamp}})
            applied += first.matched_count
            if first.matched_count and completed_ok and ownership_status != "no_record":  # charged with the completion
                await billing_capture.report("kredo_cartrust", client_guid, vin_order.get("dealership_id"),
                                             {"id": vin_order.get("user_id"), "role": vin_order.get("user_role")})
            if not first.matched_count and completed_ok:
                # e.g. the ownership update: refresh the report, keep its status as it was
                first = await db.vin_report_orders.update_one(order_match, {"$set": {**_content_refresh(
                    {f"result_data.{k}": v for k, v in result_data.items()}, refresh_status, "result_data."),
                    **order_stamp}})
                applied += first.matched_count
            if first.matched_count:
                if fetched and ownership_status == "populated":
                    await ownership_notifications.mark_received(db, vin_order_id=vin_order_id)
                files |= order_files
        if not applied:
            await still_its_car()
            if attach:  # nothing is settled for a report that landed nowhere
                raise HTTPException(409, "That order has changed. Refresh and choose again.")
        if applied:
            await _write_certificate(certificate_target, signed_at, certificate, certificate_error, files=files)
            if certificate_may_pass:
                await _certificate_pending(delivery, certificate_target)
        await cartrust_files.store(files)  # last: every row is locked already (rows, then the sweep lock)

    if applied:
        await _ask_for_derivation_if_unstamped(sub_id, vin_order_id)
    if delivered and hold:  # its check when the hold is due: re-ordered once if the ownership section is missing (#1114)
        from routes import cartrust_reorder
        cartrust_reorder.nudge()  # the check job looks again for its next due time
    if applied and certificate_may_pass:
        raise _retry_later()  # the report is applied; Kredo's retry is a duplicate that fetches the certificate again
    if not applied:
        logger.warning("cartrust_callback: not applied: report re-ordered or a later callback applied first "
                       "(sub=%s order=%s)", sub_id, vin_order_id)
        return {"ok": True, "matched": True, "ignored": True}
    return {"ok": True, "matched": True, "status": "completed", "ownership_status": ownership_status}


async def _ask_for_derivation_if_unstamped(sub_id: Optional[str], vin_order_id: Optional[str]) -> None:
    """After the commit (#473 re-review): a completed report left unstamped (a busy derivation, or a refresh not
    derived inline) has the background worker derive it. Asked after the commit, so the worker's scan sees it."""
    unstamped = False
    if sub_id:
        s = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "reports.kredo_cartrust.status": 1,
                                                          "reports.kredo_cartrust.ownership_derivation": 1}) or {}
        r = (s.get("reports") or {}).get("kredo_cartrust") or {}
        unstamped = r.get("status") == "completed" and not r.get("ownership_derivation")
    if vin_order_id and not unstamped:
        o = await db.vin_report_orders.find_one({"id": vin_order_id}, {"_id": 0, "status": 1,
                                                                       "result_data.ownership_derivation": 1}) or {}
        unstamped = o.get("status") == "completed" and not (o.get("result_data") or {}).get("ownership_derivation")
    if unstamped:
        from core.startup import _BACKGROUND
        from routes.cartrust_reports import start_ownership_rederive
        start_ownership_rederive(_BACKGROUND)


# ---- The certificate (#471) ----

LEASE_MARGIN_S = 20  # the delivery's work must end this long before its lease does (DELIVERY_LEASE_SECONDS)
CERTIFICATE_LATER = "The certificate couldn't be downloaded just now."


async def _fetch_certificate(payload: dict, ref: Optional[str], started: float) -> tuple[Optional[dict], Optional[str], bool]:
    """(certificate, error, may_pass) for a callback's certificate link, within what is left of the delivery's lease
    after the report's download. A refusal (the link or its answer) is for good; a timeout, a network error or no time
    left may pass. (None, None, False) when the callback has no certificate."""
    url = payload.get("certificate_download_url")
    if not isinstance(url, str) or not url:
        return None, None, False
    left = DELIVERY_LEASE_SECONDS - LEASE_MARGIN_S - (time.monotonic() - started)
    if left < 5:
        return None, CERTIFICATE_LATER, True
    try:
        return await asyncio.wait_for(_fetch_and_host_cartrust_pdf(ref, url), min(left, CARTRUST_PDF_TIMEOUT_S)), None, False
    except CartrustPdfRefused as e:
        logger.warning("cartrust_callback: certificate refused (ref=%s): %s", ref, e)
        return None, str(e), False
    except Exception as e:  # noqa: BLE001  (a timeout, the network, the storage busy: may pass)
        logger.warning("cartrust_callback: certificate download failed (ref=%s): %s", ref, type(e).__name__)
        return None, CERTIFICATE_LATER, True


CERTIFICATE_RETRIES = 8  # retries of one delivery's certificate, at most


def _certificate_fence(target: dict, missing: bool = False) -> tuple[dict, str]:
    """The order a certificate belongs to, as it was matched: the same client_guid (a re-order changes it), completed,
    the same VIN; with `missing`, still without a certificate. A car's report is found by its order alone: an edit
    moves it to the car's new version (core/report_carry, #1499)."""
    if target.get("coll") == "submissions":
        p = "reports.kredo_cartrust."
        # either of the car's orders: the dealer's, or the system's one re-order (#1114)
        fence = {p + "status": "completed", "$and": [{"$or": [
            {p + "ack.client_guid": target.get("guid")}, {p + "auto_reorder.first_client_guid": target.get("guid")}]}]}
        if target.get("vin"):
            fence[p + "vin"] = target["vin"]
    else:
        p = "result_data."
        fence = {"id": target.get("id"), "report_type": "kredo_cartrust", "kredo_client_guid": target.get("guid"),
                 "status": "completed"}
        if target.get("vin"):
            fence["vin"] = target["vin"]
    if missing:
        fence |= _no_certificate(p)
    return fence, p


def _no_certificate(p: str) -> dict:
    """No certificate stored, on the record or in the store (#588)."""
    return {p + "certificate_b64": None, p + "certificate_key": None}


async def _write_certificate(target: dict, signed_at: Optional[float], certificate: Optional[dict],
                             error: Optional[str], missing_only: bool = False, *, files: dict) -> bool:
    """Store a fetched certificate, sealed, inside the caller's transaction, fenced to the order it was matched to
    (_certificate_fence) and to certificates signed no later (with `missing_only`: only while none is stored). A failure
    is recorded only while no certificate is stored, so it never replaces a good one. True when a write matched. Once
    the cutover puts it in the store (#588), its sealed file is added to `files`, which the caller stores after its
    row writes (cartrust_files.store)."""
    if not target.get("id") or not target.get("guid"):
        return False
    fence, p = _certificate_fence(target, missing=missing_only)
    coll = db[target["coll"]]
    if certificate:
        mine: dict = {}
        stored = cartrust_files.fields(target["coll"], "certificate_b64", certificate["pdf_b64"], mine)
        res = await coll.update_one({**fence, **_newest_so_far(p + "certificate_signed_at", signed_at)}, {"$set": {
            **{p + k: v for k, v in stored.items()},
            p + "certificate_size_bytes": certificate["size_bytes"], p + "certificate_error": None,
            **({p + "certificate_signed_at": signed_at} if signed_at is not None else {})}})
        if res.matched_count:
            files |= mine
        return bool(res.matched_count)
    if error:
        res = await coll.update_one({**fence, **_no_certificate(p)}, {"$set": {p + "certificate_error": error}})
        return bool(res.matched_count)
    return False


async def _certificate_pending(delivery: tuple[str, str], target: dict) -> None:
    """Inside the delivery's transaction: its certificate may still come; a retry of this delivery may fetch it for
    `target` only. Nothing else (a quarantined, failed or unmatched delivery) ever gets a certificate retry."""
    await db.cartrust_callback_deliveries.update_one(
        {"_id": delivery[0]}, {"$set": {"certificate": {"state": "pending", "target": target, "attempts": 0}}})


async def _retry_certificate(key: str, payload: dict, signed_at: Optional[float]) -> None:
    """A repeat of an applied delivery whose certificate is pending: fetch it now for the order it was matched to.
    - Claim: a compare-and-swap on the delivery (pending, this attempt count, below CERTIFICATE_RETRIES, no live lease)
      that takes a lease token. A delivery past the limit gives up only while no retry holds a live lease.
    - The order is checked again before the download (same id and guid, completed, same VIN, still no certificate).
    - Commit, in one transaction: the delivery is first updated under our lease token (which also locks it: a retry
      taking over after our lease ran out makes this fail, and nothing is written), then the certificate under the
      order's fence; the state records what the write actually matched (stored, failed, or void when nothing did).
    Raises a 503 when the download may pass again (Kredo retries while its link lasts) or another retry holds it."""
    coll = db.cartrust_callback_deliveries
    row = await coll.find_one({"_id": key}, {"_id": 0, "state": 1, "certificate": 1}) or {}
    cert = row.get("certificate") or {}
    if row.get("state") != "applied" or cert.get("state") != "pending" or not isinstance(cert.get("target"), dict):
        return
    now = datetime.now(timezone.utc)
    free = [{"certificate.lease_until": None}, {"certificate.lease_until": {"$lt": now.isoformat()}}]
    attempts = int(cert.get("attempts") or 0)
    if attempts >= CERTIFICATE_RETRIES:
        gave_up = await coll.update_one(
            {"_id": key, "certificate.state": "pending", "certificate.attempts": {"$gte": CERTIFICATE_RETRIES},
             "$or": free}, {"$set": {"certificate.state": "gave_up"}})
        if not gave_up.modified_count:
            raise _retry_later()  # a retry still holds a live lease: it decides
        logger.warning("cartrust_callback: certificate retries used up (ref=%s)", cert["target"].get("id"))
        return
    token = uuid.uuid4().hex
    claimed = await coll.update_one(
        {"_id": key, "certificate.state": "pending", "certificate.attempts": attempts, "$or": free},
        {"$set": {"certificate.lease_until": (now + timedelta(seconds=DELIVERY_LEASE_SECONDS)).isoformat(),
                  "certificate.lease_token": token, "certificate.attempts": attempts + 1}})
    if not claimed.modified_count:
        raise _retry_later()  # another retry of it is running
    target = cert["target"]
    fence, _p = _certificate_fence(target, missing=True)
    if not await db[target["coll"]].find_one(fence, {"_id": 0, "id": 1}):
        await coll.update_one({"_id": key, "certificate.state": "pending", "certificate.lease_token": token},
                              {"$set": {"certificate.state": "void", "certificate.lease_until": None}})
        return  # re-ordered, failed, another VIN, or a certificate arrived meanwhile: nothing to fetch
    certificate, error, may_pass = await _fetch_certificate(payload, target["id"], time.monotonic())
    await docstore.prepare(db, (target["coll"], *cartrust_files.TABLES))  # before the transaction uses them
    async with docstore.transaction(db):
        held = await coll.update_one(
            {"_id": key, "certificate.state": "pending", "certificate.lease_token": token,
             "certificate.lease_until": {"$gte": datetime.now(timezone.utc).isoformat()}},
            {"$set": {"certificate.lease_until": None}})
        if not held.modified_count:
            logger.warning("cartrust_callback: certificate retry lost its lease; nothing written (ref=%s)", target["id"])
            raise _retry_later()
        files: dict = {}
        wrote = await _write_certificate(target, signed_at, certificate, error, missing_only=True, files=files)
        state = "pending" if may_pass else ("stored" if certificate and wrote else "failed" if wrote else "void")
        await coll.update_one({"_id": key, "certificate.lease_token": token}, {"$set": {"certificate.state": state}})
        await cartrust_files.store(files)  # last: after the row writes (#588)
    if may_pass:
        raise _retry_later()
