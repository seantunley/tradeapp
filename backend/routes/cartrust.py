"""CarTrust vehicle history via Kredo: ordering, status, the signed vendor callback and the report PDF."""
from __future__ import annotations

import asyncio
import base64 as _base64
import hashlib as _hashlib
import hmac as _hmac
import json as _json
import os
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import cloudinary.uploader
import httpx as _httpx
import uuid
import docstore
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from services.cartrust_ownership import _derive_ownership_status, _derive_ownership_summary, _pdf_extract_ownership_summary
from services.kredo_client import get_kredo_client, KredoAPIError
from services.kredo_support import _condition_label_from_score, _extract_plate_from_license_disk, _kredo_502, _ocr_plate_from_disk_photo

from core.auth import get_current_user, get_user_flexible
from core.config import IS_PRODUCTION, CLOUDINARY_ENABLED, logger
from core.db import db
from core.tenancy import owns
from core.util import now_utc
from core.vin import clean_vin

router = APIRouter()


CARTRUST_COST_ZAR = float(os.environ.get("CARTRUST_COST_ZAR", "0"))
CARTRUST_VIN_FEE_ZAR = 100  # standalone CarTrust VIN report, flat fee (vin_reports catalogue)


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
    if current.get("role") == "admin":
        raise HTTPException(
            403,
            "Admins cannot order reports on behalf of a dealer. The dealer must place the order themselves.",
        )
    sub = await db.submissions.find_one({"id": payload.submission_id}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Submission not found")
    # Access control — dealers only their own dealership.
    if not await owns(current, sub):
        raise HTTPException(403, "You cannot order a report for another dealership")

    vin = clean_vin(sub.get("vin"))
    if not vin or vin == "TBC":
        raise HTTPException(400, "Submission does not have a valid VIN")

    # Claim the order before calling Kredo (RTE-11): only one request can flip the report to "ordering", so a
    # double tap can't pay Kredo twice. A report still "pending" after 24 h (Kredo never called back) can be
    # ordered again, and an "ordering" claim older than 5 minutes (a crash mid-order) is released.
    existing = ((sub.get("reports") or {}).get("kredo_cartrust") or None)
    now_dt = datetime.now(timezone.utc)
    claim = await db.submissions.update_one(
        {"id": payload.submission_id, "$or": [
            {"reports.kredo_cartrust": {"$exists": False}},
            {"reports.kredo_cartrust.status": {"$nin": ["pending", "completed", "ordering"]}},
            {"reports.kredo_cartrust.status": "pending",
             "reports.kredo_cartrust.ordered_at": {"$lt": (now_dt - timedelta(hours=24)).isoformat()}},
            {"reports.kredo_cartrust.status": "ordering",
             "reports.kredo_cartrust.ordered_at": {"$lt": (now_dt - timedelta(minutes=5)).isoformat()}},
        ]},
        {"$set": {"reports.kredo_cartrust": {"status": "ordering", "ordered_at": now_utc(), "ordered_by_id": current["id"]}}},
    )
    if claim.matched_count == 0:
        return {"status": (existing or {}).get("status"), "report": existing}
    try:
        return await _place_cartrust_order(payload, current, sub, vin)
    except BaseException:
        # The order wasn't placed: put the previous report state back so it can be retried.
        if existing:
            await db.submissions.update_one({"id": payload.submission_id, "reports.kredo_cartrust.status": "ordering"},
                                            {"$set": {"reports.kredo_cartrust": existing}})
        else:
            await db.submissions.update_one({"id": payload.submission_id, "reports.kredo_cartrust.status": "ordering"},
                                            {"$unset": {"reports.kredo_cartrust": ""}})
        raise


async def _place_cartrust_order(payload, current: dict, sub: dict, vin: str) -> dict:

    dealer_info = current.get("dealer_info") or {}
    licence_no = _extract_plate_from_license_disk(sub)

    # ---- Fallback: re-OCR the license-disk photo we already have ----
    # `_extract_plate_from_license_disk` only knows how to read the
    # PDF-417 barcode string in `license_disk_data`. When the original
    # decode fell back to LLM-OCR (typical for photos with glare / bad
    # angle / cropped edges — verified on FB-000156), the barcode string
    # is null and no top-level plate field was ever set, so the plate
    # is effectively lost. However, the license-disk photograph itself
    # is stored on Cloudinary and we can re-OCR it on-demand right here
    # to recover the registration. We then persist the recovered plate
    # on the submission so subsequent orders / retries are instant.
    if not licence_no and sub.get("license_disk_photo"):
        try:
            recovered = await _ocr_plate_from_disk_photo(
                sub["license_disk_photo"]
            )
        except Exception:
            logger.exception(
                "cartrust_order: license-disk photo re-OCR threw for %s",
                payload.submission_id,
            )
            recovered = None
        if recovered:
            licence_no = recovered
            # Backfill so we don't OCR again next time.
            await db.submissions.update_one(
                {"id": payload.submission_id},
                {"$set": {"license_plate": recovered}},
            )
            logger.info(
                "cartrust_order: recovered plate %r for %s via photo re-OCR",
                recovered, payload.submission_id,
            )

    if not licence_no:
        raise HTTPException(
            400,
            "Registration number could not be determined for this submission. "
            "Kredo CarTrust requires the license plate — please re-scan the license disc.",
        )

    # Use the strongest condition rating we have available — cosmetic tends
    # to be what buyers care about for a history report.
    condition_label = _condition_label_from_score(
        sub.get("cosmetic_condition") or sub.get("condition")
    )

    try:
        raw = await get_kredo_client().order_cartrust_pdf(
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
        )
    except KredoAPIError as e:
        raise _kredo_502(e) from e

    now = now_utc()
    record = {
        "status": "pending",
        "ordered_at": now,
        "ordered_by_id": current["id"],
        "ordered_by_email": current.get("email"),
        "ack": raw,  # Kredo's sync acknowledgement (order id, etc.)
        "vin": vin,
        "cost_zar": CARTRUST_COST_ZAR,
    }
    await db.submissions.update_one(
        {"id": payload.submission_id},
        {"$set": {"reports.kredo_cartrust": record}},
    )
    return {"status": "pending", "report": record}


def _verify_cartrust_signature(
    body: bytes,
    provided_signature: str,
    timestamp: str = "",
) -> bool:
    """Verify the HMAC-SHA256 signature Kredo sends on callback POSTs.

    Per Kredo's public callback docs (2026-10-08 handover from Dave):
      * Algorithm: HMAC-SHA256
      * Shared secret: the Kredo API key (same value as `x-api-key`)
      * String to sign: ``f"{timestamp}.{raw_body}"`` where ``timestamp``
        is the integer-epoch value from the ``X-WZ-Timestamp`` header
        and ``raw_body`` is the EXACT request bytes Kredo sent (no
        reserialisation, no whitespace trim).
      * Encoding: base64 of the raw digest (NOT hex).

    We keep legacy hex + raw-body-only comparisons as additional
    accepted schemes for backwards compatibility — Kredo had an older
    pre-WZ callback that signed `body` directly and emitted hex. The
    live scheme is the first comparison; the others fire only if the
    first fails, so swapping schemes without re-deploying us is safe.

    While ``KREDO_CARTRUST_SKIP_HMAC=1`` is set, verification is bypassed
    entirely — "learn mode" for first-time callback activation.
    """
    if os.environ.get("KREDO_CARTRUST_SKIP_HMAC") == "1" and not IS_PRODUCTION:  # never in production
        logger.warning(
            "cartrust_callback: HMAC verification BYPASSED via KREDO_CARTRUST_SKIP_HMAC=1"
        )
        return True
    secret = os.environ["KREDO_API_KEY"].encode("utf-8")
    provided = (provided_signature or "").strip()
    if provided.lower().startswith("sha256="):
        provided = provided.split("=", 1)[1].strip()
    if not provided:
        return False

    # Primary (current Kredo scheme): sign "<timestamp>.<raw_body>", base64.
    if timestamp:
        ts_body = f"{timestamp}.".encode("utf-8") + body
        mac_ts = _hmac.new(secret, ts_body, _hashlib.sha256)
        wz_b64 = _base64.b64encode(mac_ts.digest()).decode("ascii")
        if _hmac.compare_digest(provided, wz_b64):
            return True

    # Legacy schemes we've seen Kredo use on the pre-WZ callback: raw
    # body signed, hex-encoded; raw body signed, base64-encoded. These
    # stay in as fallbacks so a one-off switch of scheme by Kredo
    # doesn't take us down between their notice and our redeploy.
    mac_raw = _hmac.new(secret, body, _hashlib.sha256)
    hex_sig = mac_raw.hexdigest()
    b64_sig = _base64.b64encode(mac_raw.digest()).decode("ascii")
    return (
        _hmac.compare_digest(provided.lower(), hex_sig)
        or _hmac.compare_digest(provided, b64_sig)
    )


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

    Cloudinary upload is also attempted best-effort as a redundant
    backup — the same authenticated bytes can then be replayed later if
    Mongo ever loses the record.
    """
    async with _httpx.AsyncClient(timeout=60.0) as http:
        r = await http.get(download_url)
        r.raise_for_status()
        pdf_bytes = r.content

    result: dict[str, Any] = {
        "pdf_b64": _base64.b64encode(pdf_bytes).decode("ascii"),
        "size_bytes": len(pdf_bytes),
    }

    # Optional Cloudinary backup — never blocks primary storage.
    if CLOUDINARY_ENABLED:
        try:
            data_url = f"data:application/pdf;base64,{result['pdf_b64']}"
            res = cloudinary.uploader.upload(
                data_url,
                folder=f"fourbuy/submissions/{submission_id}",
                public_id="cartrust_pdf",
                resource_type="raw",
                type="authenticated",
                overwrite=True,
                format="pdf",
            )
            result["pdf_public_id"] = res.get("public_id")
        except Exception:
            logger.exception("cartrust_callback: cloudinary backup failed (non-fatal)")

    return result


def _content_refresh(fields: dict, ownership_status: str, prefix: str) -> dict:
    """The content a later callback may write to an already completed report. Ownership can be added, never
    taken away: an empty or unreadable ownership section doesn't replace the stored one."""
    if ownership_status == "populated":
        return fields
    return {k: v for k, v in fields.items() if not k.startswith(prefix + "ownership_")}


@router.post("/kredo/cartrust/callback")
async def kredo_cartrust_callback(request: Request):
    """Webhook receiver for Kredo CarTrust PDF completions.

    Kredo POSTs here with an HMAC-signed body containing the presigned
    `download_url` (15-min TTL). We verify the signature, fetch the PDF,
    re-host it on Cloudinary for permanence, and mark the submission's
    report record as completed.

    NOTE: this endpoint is intentionally unauthenticated (no Bearer). It
    is protected by the HMAC signature only.
    """
    body = await request.body()

    # Header names only: values (signatures) and the body (personal data) are never written to a file or log.
    # The old "learn mode" capture wrote both to logs/kredo_cartrust_callback.log, served by a debug endpoint
    # (removed, ARCH-11); every callback is on the audit trail instead.
    logger.info("cartrust_callback received: %d bytes, headers=%s", len(body), sorted(request.headers.keys()))

    provided = request.headers.get(CARTRUST_HMAC_HEADER) or request.headers.get(
        CARTRUST_HMAC_HEADER.title()
    ) or ""
    # Timestamp (header name configurable via KREDO_CARTRUST_TIMESTAMP_HEADER)
    # feeds into the HMAC string-to-sign per Kredo's current spec.
    # Missing/empty timestamp falls back to the legacy raw-body schemes
    # inside `_verify_cartrust_signature`.
    timestamp = (
        request.headers.get(CARTRUST_TIMESTAMP_HEADER)
        or request.headers.get(CARTRUST_TIMESTAMP_HEADER.title())
        or ""
    )
    if not _verify_cartrust_signature(body, provided, timestamp=timestamp):
        logger.warning("cartrust_callback: HMAC verification failed")
        raise HTTPException(status_code=401, detail="signature verification failed")

    try:
        payload = _json.loads(body.decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=400, detail="invalid JSON body") from None

    # The docs describe the callback as containing at minimum:
    #   { "vin": ..., "download_url": ..., "client_guid": ..., "status": ... }
    # We tolerate different top-level keys defensively.
    vin = clean_vin(payload.get("vin"))
    download_url = (
        payload.get("download_url")
        or payload.get("downloadUrl")
        or payload.get("url")
    )
    kredo_status = (payload.get("status") or "completed").lower()

    # Locate the order by the client_guid we sent with it: it identifies one order exactly. A callback without
    # one, or whose id matches nothing, is quarantined for an admin to resolve, never matched by VIN (two
    # dealerships can order the same VIN, and a guess would hand one dealership's report to the other).
    sub: Optional[dict] = None
    vin_order: Optional[dict] = None
    client_guid = payload.get("client_guid") or payload.get("clientGuid")
    if client_guid:
        sub = await db.submissions.find_one(
            {"reports.kredo_cartrust.ack.client_guid": client_guid}, {"_id": 0, "id": 1, "reports.kredo_cartrust.status": 1}
        )
        if not sub:
            vin_order = await db.vin_report_orders.find_one(
                {"report_type": "kredo_cartrust", "kredo_client_guid": client_guid}, {"_id": 0, "id": 1, "status": 1}
            )
    if not sub and not vin_order:
        reason = "no client_guid" if not client_guid else "no order with this client_guid"
        await db.cartrust_unmatched_callbacks.insert_one({
            "id": str(uuid.uuid4()), "received_at": now_utc(), "reason": reason, "vin": vin,
            "client_guid": client_guid, "status": kredo_status, "payload": payload, "resolved": False,
        })
        logger.warning("cartrust_callback quarantined (%s) vin=%s", reason, vin)
        return {"ok": True, "matched": False, "quarantined": True}

    sub_id = sub["id"] if sub else None
    vin_order_id = vin_order["id"] if vin_order else None
    now = now_utc()
    # Only a hint for the fetch below: every state change re-checks "not completed" inside its own update.
    already_completed = (
        ((sub or {}).get("reports") or {}).get("kredo_cartrust", {}).get("status") == "completed"
        or (vin_order or {}).get("status") == "completed"
    )
    sub_open = {"id": sub_id, "reports.kredo_cartrust.status": {"$ne": "completed"}}
    # Held (delivered late, awaiting an admin): later callbacks may refresh its content but not change it (RR-23).
    order_open = {"id": vin_order_id, "status": {"$nin": ["completed", "late_held"]}}

    if kredo_status in ("failed", "error", "rejected"):
        # A failure never touches a completed (delivered and charged) report, even one completed a moment ago.
        changed = 0
        if sub_id:
            changed += (await db.submissions.update_one(
                sub_open,
                {"$set": {
                    "reports.kredo_cartrust.status": "failed",
                    "reports.kredo_cartrust.failed_at": now,
                    "reports.kredo_cartrust.error": payload.get("error") or payload.get("message"),
                }},
            )).matched_count
        if vin_order_id:
            error = payload.get("error") or payload.get("message") or "Kredo reported failure"
            # An order already released stays released (expired): the failure is recorded beside it (RR-29).
            changed += (await db.vin_report_orders.update_one(
                {"id": vin_order_id, "status": "expired"}, {"$set": {"vendor_error": error, "vendor_failed_at": now}},
            )).matched_count
            changed += (await db.vin_report_orders.update_one(
                {**order_open, "status": {"$nin": ["completed", "late_held", "expired"]}},
                {"$set": {"status": "failed", "error": error, "completed_at": now}},
            )).matched_count
        if not changed:
            logger.warning("cartrust_callback: failure for a completed report ignored (sub=%s order=%s)", sub_id, vin_order_id)
            return {"ok": True, "matched": True, "status": "completed", "ignored": True}
        return {"ok": True, "matched": True, "status": "failed"}

    fetched: Optional[dict] = None
    fetch_error: Optional[str] = None
    if download_url:
        try:
            fetched = await _fetch_and_host_cartrust_pdf(sub_id or vin_order_id, download_url)
        except Exception as e:
            fetch_error = f"{type(e).__name__}: {e}"
            logger.exception("cartrust_callback: fetch/host failed")

    if already_completed and not fetched:
        # e.g. an ownership update whose PDF couldn't be fetched: keep the delivered report as it is.
        logger.warning("cartrust_callback: update for completed report not applied (sub=%s order=%s): %s",
                       sub_id, vin_order_id, fetch_error or "no download_url")
        return {"ok": True, "matched": True, "status": "completed", "ignored": True}

    set_updates: dict = {
        # Keep the original Kredo presigned URL for a short debug window.
        "reports.kredo_cartrust.pdf_url": download_url,
        "reports.kredo_cartrust.callback_payload": payload,
        "reports.kredo_cartrust.fetch_error": fetch_error,
    }
    first_completion = {
        "reports.kredo_cartrust.status": "completed" if fetched else "failed",
        "reports.kredo_cartrust.completed_at": now,
    }
    if fetched:
        set_updates["reports.kredo_cartrust.pdf_b64"] = fetched["pdf_b64"]
        set_updates["reports.kredo_cartrust.pdf_size_bytes"] = fetched["size_bytes"]
        set_updates["reports.kredo_cartrust.pdf_public_id"] = fetched.get("pdf_public_id")
        set_updates["reports.kredo_cartrust.hosted_on_cloudinary"] = bool(fetched.get("pdf_public_id"))

    # Compute an at-a-glance ownership_status derived from the callback
    # payload so the mobile app doesn't need to walk the whole cartrust
    # JSON on every render. Kredo returns literal `"No Record Found"`
    # strings for every ownership field when their downstream data feed
    # has nothing on the VIN (verified on FB-000155 & FB-000156). We
    # surface this as `pending` on the report so the UI can show a
    # small "ownership pending" banner, and flip to `populated` on any
    # subsequent callback that carries a real value.
    ownership_status = _derive_ownership_status(payload)
    set_updates["reports.kredo_cartrust.ownership_status"] = ownership_status
    set_updates["reports.kredo_cartrust.last_callback_at"] = now

    # Owner-history peek — surfaced inline on the CarTrust card once the
    # NaTIS query resolves. Best-effort; JSON first, PDF fallback if the
    # JSON block came back empty but the PDF text has the data.
    if ownership_status == "populated":
        summary = _derive_ownership_summary(payload)
        # If the JSON-derived summary is thin (count/date/timeline), try
        # the PDF as a fallback. Kredo generally only publishes the full
        # ownership timeline inside the PDF.
        needs_pdf = (
            summary.get("count") is None
            or summary.get("last_change") is None
            or not summary.get("timeline")
        )
        if needs_pdf and fetched and fetched.get("pdf_b64"):
            try:
                pdf_summary = await asyncio.to_thread(_pdf_extract_ownership_summary, 
                    _base64.b64decode(fetched["pdf_b64"])
                )
                if summary.get("count") is None and pdf_summary.get("count"):
                    summary["count"] = pdf_summary["count"]
                if summary.get("last_change") is None and pdf_summary.get("last_change"):
                    summary["last_change"] = pdf_summary["last_change"]
                if not summary.get("timeline") and pdf_summary.get("timeline"):
                    summary["timeline"] = pdf_summary["timeline"]
            except Exception:
                logger.exception("cartrust callback: PDF ownership summary scan failed")
        set_updates["reports.kredo_cartrust.ownership_summary"] = summary

    from routes import late_reports
    from routes.billing import SPEND_COLLECTIONS
    await docstore.prepare(db, SPEND_COLLECTIONS)  # a late report takes the wallet lock inside the transaction
    charged_dealership = None
    async with docstore.transaction(db):  # state, content and the billing row commit together or not at all
        if sub_id:
            first = await db.submissions.update_one(sub_open, {"$set": {**set_updates, **first_completion}})
            if not first.matched_count and fetched:
                # Completed already, maybe a moment ago by another callback: refresh the content only from a
                # verified PDF, never from a failed fetch, and never the status (#37 RR-5).
                await db.submissions.update_one(
                    {"id": sub_id}, {"$set": _content_refresh(set_updates, ownership_status, "reports.kredo_cartrust.")})

        if vin_order_id:
            completed_ok = bool(fetched)
            result_data = {
                "callback_payload": payload,
                "pdf_url": download_url,
                "pdf_b64": (fetched or {}).get("pdf_b64"),
                "pdf_size_bytes": (fetched or {}).get("size_bytes"),
                "pdf_public_id": (fetched or {}).get("pdf_public_id"),
                "ownership_status": ownership_status,
            }
            if ownership_status == "populated" and "reports.kredo_cartrust.ownership_summary" in set_updates:
                result_data["ownership_summary"] = set_updates["reports.kredo_cartrust.ownership_summary"]
            # The wallet lock first, then the order row, the same order as every other path (RR-29); the dealership
            # never changes, so it can be read before locking. Then the decision is made on the locked, current row.
            owner = await db.vin_report_orders.find_one({"id": vin_order_id}, {"_id": 0, "dealership_id": 1}) or {}
            if owner.get("dealership_id"):
                await docstore.lock("wallet-spend:" + owner["dealership_id"])
            order_row = next(iter(await db.vin_report_orders.find_locked({"id": vin_order_id})), None)
            cost_zar = 0 if (order_row or {}).get("free_for_admin") else CARTRUST_VIN_FEE_ZAR
            # A reservation no longer counted against the wallet (released, failed, or past its time limit before the
            # sweep reached it): the dealer may have spent that money, so the report is charged only if a new
            # purchase would be allowed now, otherwise held for an admin (RR-23, RR-29).
            held = (completed_ok and cost_zar > 0 and order_row is not None
                    and order_row.get("status") not in ("completed", late_reports.LATE_HELD)
                    and not late_reports.reservation_counted(order_row)
                    and not await late_reports.may_charge_late(order_row.get("dealership_id")))
            once = {  # status, charge and charge date are set once, on first completion
                "status": late_reports.LATE_HELD if held else ("completed" if completed_ok else "failed"),
                "completed_at": now,
                "cost_zar": cost_zar if completed_ok and not held else 0,
                "billing_charge_cents": cost_zar * 100 if completed_ok and not held else 0,
                "billed": completed_ok and cost_zar > 0 and not held,
            }
            if held:
                once["error"] = late_reports.HELD_NOTE
                logger.error("CarTrust order %s delivered after release; held for an admin (not charged)", vin_order_id)
            elif not completed_ok:
                once["error"] = fetch_error or "Vendor could not deliver the PDF."
            first = await db.vin_report_orders.update_one(order_open, {"$set": {"result_data": result_data, **once}})
            if not first.matched_count:
                if completed_ok:  # e.g. the ownership update: refresh the report, keep status and charge as they were
                    await db.vin_report_orders.update_one({"id": vin_order_id}, {"$set": _content_refresh(
                        {f"result_data.{k}": v for k, v in result_data.items()}, ownership_status, "result_data.")})
            elif completed_ok and cost_zar > 0 and not held and order_row and order_row.get("dealership_id"):
                # The billing row, in the same transaction as the completion. Idempotent via vin_report_order_id.
                await db.report_orders.update_one(
                    {"vin_report_order_id": vin_order_id},
                    {"$setOnInsert": late_reports.billing_row(order_row, cost_zar, now, "Standalone VIN Report — CarTrust.")},
                    upsert=True,
                )
                charged_dealership = order_row["dealership_id"]
    if charged_dealership:  # after commit: the wallet total is derived, so a failure here is caught up next time
        try:
            from routes.billing import _recompute_wallet as _bill_recompute
            await _bill_recompute(charged_dealership)
        except Exception:
            logger.warning("cartrust: wallet recompute after charge failed; it is recomputed on the next read", exc_info=True)

    return {"ok": True, "matched": True, "status": "completed", "ownership_status": ownership_status}


