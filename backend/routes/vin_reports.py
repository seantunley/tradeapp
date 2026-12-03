"""VIN Reports — standalone (non-submission) vendor report ordering.

The dealer picks a make + enters a VIN, then chooses one of the
available reports for that make and orders it. Each order is billed
per its own price and stored on the dealer's profile in the new
`vin_report_orders` collection so it can be retrieved / reviewed
later without having to redo the vendor call.

Currently supported reports (Phase 1 — Nov 2026):

    * ``vin_history`` — Kredo VIN Accident / Claim History (R100)
    * ``outvin``      — Outvin multi-make OEM spec decode (R20 — supported makes only)

Bimmervin (BMW factory options) and MBTools (Mercedes datacard) were
delisted on 2026-10-08 at Dave's request — Outvin now covers both
marques for the same use case. The vendor clients
(``services.bimmervin_client`` / ``services.mbtools_client``) and any
historical ``vin_report_orders`` rows are intentionally preserved so
the reports can be re-enabled by restoring the catalog entries.

CarTrust is intentionally deferred to Phase 2 — that vendor needs
full make/model/derivative context which we don't collect in this
lightweight flow.
"""

from __future__ import annotations
import asyncio

import uuid
from typing import Any, Optional

import docstore
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

# Vendor clients — reused verbatim from the full-valuation flow.
from services.kredo_client import get_kredo_client, KredoAPIError
# Note: bimmervin_client / mbtools_client imports removed on 2026-10-08
# when those two report types were delisted from the catalog. The
# service modules remain on disk so the integration can be re-enabled
# by restoring both the imports and the matching catalog entries.
from services.outvin_client import (
    fetch_outvin_spec,
    is_outvin_supported_make,
    OUTVIN_SUPPORTED_MAKES,
)
from services.porsche_vin import decode_porsche_vin, is_porsche_supported_make
from services.ferrari_vin import decode_ferrari_vin, is_ferrari_supported_make

# Late-import from `server` — safe because this file is only imported
# at the bottom of `server.py` once all these names are defined.
from core.auth import get_current_user, get_user_flexible
from core.config import logger
from core.db import db
from core.util import now_utc

# Reuse the same normalisation helper the /kredo/vin-history route uses
# so the shape stored on the order matches what the app already knows
# how to render.
from routes.kredo_vin_history import _normalise_vin_history


router = APIRouter()


# ---------------------------------------------------------------------------
# Report catalogue
# ---------------------------------------------------------------------------
# Each report is described by:
#   * `id`        — machine name stored on the order row
#   * `label`     — human-readable title shown in the app
#   * `cost_zar`  — flat R fee billed on successful delivery. 0 for free.
#   * `blurb`     — short description surfaced in the picker UI
#   * `supports`  — callable that returns True when the report is
#                   available for the given make. Bimmervin only covers
#                   BMW, MBTools only Mercedes-Benz, Outvin its own
#                   supported-marque list. `vin_history` works on any
#                   make so its guard is always-True.
REPORT_CATALOG: list[dict[str, Any]] = [
    {
        "id": "vin_history",
        "label": "Accident & Claim History",
        "cost_zar": 100,
        "blurb": "Kredo VIN-based accident and insurance claim history.",
        "supports": lambda make: True,
    },
    {
        "id": "kredo_service_history",
        "label": "Service History",
        # R175 excl VAT per Kredo's 2026-10-08 price email. Our wallet
        # ledger stores the amount exclusive — invoicing applies VAT
        # downstream.
        "cost_zar": 175,
        "cost_vat_inclusive": False,
        "blurb": "Kredo Service History (via /vehicle/outvin) — ownership, maintenance and OEM spec records.",
        # Service History is VIN-based across all SA-registered makes.
        "supports": lambda make: True,
    },
    {
        "id": "outvin",
        "label": "OEM Spec Decode",
        "cost_zar": 20,
        "blurb": "Outvin multi-make OEM datacard — supports 30+ marques.",
        "supports": is_outvin_supported_make,
    },
    {
        "id": "kredo_cartrust",
        "label": "NaTIS Ownership History",
        "cost_zar": 100,
        "blurb": "NaTIS-linked ownership history, colour, engine/chassis alignment and mileage timeline.",
        # CarTrust works for any registered SA vehicle regardless of make.
        "supports": lambda make: True,
    },
    {
        "id": "porsche_vin",
        "label": "Porsche VIN Decode",
        "cost_zar": 20,
        "blurb": "Rule-based Porsche VIN decode — model, generation, model year, factory and production sequence.",
        "supports": is_porsche_supported_make,
    },
    {
        "id": "ferrari_vin",
        "label": "Ferrari VIN Decode",
        "cost_zar": 20,
        "blurb": "Rule-based Ferrari VIN decode — model family, era, model year, plant and production sequence.",
        "supports": is_ferrari_supported_make,
    },
]


def _catalog_entry(report_id: str) -> Optional[dict[str, Any]]:
    for r in REPORT_CATALOG:
        if r["id"] == report_id:
            return r
    return None


def _available_for_make(make: str) -> list[dict[str, Any]]:
    """Filter the catalog to reports whose vendor supports `make`.
    Each returned dict is the sanitised (JSON-safe) view — the `supports`
    callable is stripped."""
    out: list[dict[str, Any]] = []
    for r in REPORT_CATALOG:
        try:
            supported = bool(r["supports"](make))
        except Exception:
            logger.warning("_available_for_make: handled failure, continuing with: supported = False", exc_info=True)
            supported = False
        if supported:
            out.append({
                "id": r["id"],
                "label": r["label"],
                "cost_zar": r["cost_zar"],
                "blurb": r["blurb"],
            })
    return out


# ---------------------------------------------------------------------------
# GET /api/vin-reports/available?make=X
# ---------------------------------------------------------------------------
@router.get("/vin-reports/makes")
async def list_supported_makes(_: dict = Depends(get_current_user)):
    """Return a de-duplicated list of makes the platform knows about.

    Union of THREE sources so no dealer ever gets stuck without a make:
      1. ``db.makes`` — the canonical catalog seeded from admin. This
         matches what dealers see when submitting a valuation and is
         the source of truth for "makes the platform supports today".
      2. Outvin's supported-marque list — even if a make isn't in the
         admin catalog yet, if Outvin covers it we should still let
         users pull an OEM decode.
      3. ``Porsche`` and ``Ferrari`` — served by our own rule-based
         VIN decoders (no vendor dependency).

    All three are merged case-insensitively, then sorted alphabetically.
    """
    # Start with the admin-managed catalog — this is the same list the
    # /submit picker uses so dealers see a coherent set of makes.
    catalog = await db.makes.find({}, {"_id": 0, "name": 1}).to_list(1000)
    names: list[str] = [m.get("name") for m in catalog if m.get("name")]

    # Merge in vendor-supported makes we might not have in the catalog
    # yet — Outvin covers ~30+ marques (very broad), plus Porsche and
    # Ferrari for our rule-based decoders.
    for extra in list(OUTVIN_SUPPORTED_MAKES) + ["Porsche", "Ferrari"]:
        if not any(str(m).strip().upper() == extra.strip().upper() for m in names):
            names.append(extra)

    names.sort(key=lambda s: str(s).upper())
    return {"makes": names}


@router.get("/vin-reports/available")
async def available_reports(
    make: str,
    _: dict = Depends(get_current_user),
):
    if not (make or "").strip():
        raise HTTPException(400, "make is required")
    reports = _available_for_make(make.strip())
    return {"make": make, "reports": reports}


# ---------------------------------------------------------------------------
# POST /api/vin-reports/order
# ---------------------------------------------------------------------------
class VinReportOrderRequest(BaseModel):
    make: str = Field(..., min_length=1)
    vin: str = Field(..., min_length=1)
    report_type: str = Field(..., min_length=1)
    # Extra metadata that helps some vendors — optional. Bimmervin
    # can accept a model hint, Outvin doesn't; we forward whatever's
    # supplied.
    model_hint: Optional[str] = None
    # Required only for kredo_cartrust — the NaTIS registry key on
    # this VIN + the current odometer. The frontend prompts for these
    # inline when CarTrust is selected.
    registration_number: Optional[str] = None
    mileage: Optional[int] = None
    vehicle_condition: Optional[str] = None


@router.post("/vin-reports/order")
async def order_vin_report(
    payload: VinReportOrderRequest,
    current: dict = Depends(get_current_user),
):
    """Order a VIN-linked report and (on successful vendor response)
    bill the caller their tier's flat fee.

    Auto-debit — the caller is charged immediately on success. Failed
    vendor calls are stored as `status=failed` and NOT billed.
    """
    # Suspension guard — dealerships with a depleted wallet balance
    # cannot pull new VIN reports. Applied at the top so we don't burn
    # a Kredo/Bimmervin API call before failing.
    from routes.billing import assert_dealership_active as _assert_active_billing
    if current.get("role") == "dealer" and current.get("dealership_id"):
        await _assert_active_billing(current["dealership_id"], feature="VIN reports")
    make = payload.make.strip()
    vin = clean_vin(payload.vin)
    if len(vin) < 6:
        raise HTTPException(400, "Please enter a valid VIN.")
    entry = _catalog_entry(payload.report_type)
    if not entry:
        raise HTTPException(400, f"Unknown report_type '{payload.report_type}'.")
    try:
        if not entry["supports"](make):
            raise HTTPException(
                400,
                f"{entry['label']} is not available for {make}.",
            )
    except HTTPException:
        raise
    except Exception as e:
        logger.warning("vin_reports: supports() raised for make=%s: %s", make, e)
        raise HTTPException(400, f"{entry['label']} is not available for {make}.")

    order_id = str(uuid.uuid4())
    now = now_utc()
    dealer_id = current.get("dealership_id")

    # Create the order row immediately in `pending` so we can always
    # look it up later even if the vendor call blows up mid-way.
    base_row = {
        "id": order_id,
        "user_id": current["id"],
        "dealership_id": dealer_id,
        "make": make,
        "vin": vin,
        "report_type": entry["id"],
        "report_label": entry["label"],
        "status": "pending",
        "cost_zar": 0,          # only set to the tier price on success
        "billed": False,
        # Reports ordered by an admin are free to the dealership (client decision). Decided and stored now, so
        # the synchronous result and a later vendor callback charge the same way.
        "free_for_admin": current.get("role") == "admin",
        "list_price_zar": entry["cost_zar"],
        "ordered_at": now,
        "ordered_by_name": current.get("name") or current.get("email"),
        "result_data": None,
        "error": None,
        "completed_at": None,
    }
    # The pending order counts against the wallet until it completes or fails (#37 RR-4): checked and written as
    # one step, so simultaneous orders can't all pass a check made before any of them existed.
    from routes.billing import spend_guard
    async with spend_guard(dealer_id if current.get("role") == "dealer" else None, "VIN reports", current):
        await db.vin_report_orders.insert_one(base_row)

    # Dispatch to the appropriate vendor.
    result: Optional[dict[str, Any]] = None
    error: Optional[str] = None
    is_async_pending = False   # Set true for cartrust — bill on callback
    try:
        if entry["id"] == "vin_history":
            raw = await get_kredo_client().vin_history(vin)
            result = _normalise_vin_history(raw)
        elif entry["id"] == "kredo_service_history":
            # New endpoint added 2026-10-08. Fetches Service History
            # (+ optional OEM spec) in a single Kredo round-trip. We
            # store the full response as-is on `result_data` so the FE
            # (and any later normaliser) can walk it defensively — the
            # response shape has multiple sub-sections and the Postman
            # sample Dave shared doesn't lock it down enough for us to
            # normalise aggressively yet.
            result = await get_kredo_client().service_history(
                vin, include_pdf=True, report_type="history"
            )
        elif entry["id"] == "outvin":
            result = await fetch_outvin_spec(vin)
        elif entry["id"] == "kredo_cartrust":
            # CarTrust is an async webhook-based report. The dealer
            # must supply a license plate + mileage — VIN alone isn't
            # enough for Kredo's NaTIS lookup. We store the order as
            # `pending`, kick off Kredo, and let the existing
            # /api/kredo/cartrust/callback fill in the PDF once ready.
            reg = (payload.registration_number or "").strip().upper().replace(" ", "")
            if len(reg) < 4:
                raise HTTPException(400, "Registration number is required to order a CarTrust report.")
            mileage_val = int(payload.mileage or 0)
            if mileage_val <= 0:
                raise HTTPException(400, "A valid mileage (km) is required to order a CarTrust report.")
            condition = (payload.vehicle_condition or "Used").strip() or "Used"

            # Build a friendly requester profile from whatever the caller
            # has attached to their user row.
            dealer_info = current.get("dealer_info") or {}
            ack = await get_kredo_client().order_cartrust_pdf(
                requester_name=(dealer_info.get("first_name") or current.get("name") or current.get("email") or "Dealer"),
                requester_surname=(dealer_info.get("last_name") or "User"),
                requester_email=current.get("email") or "noreply@tradeapp.co.za",
                requester_phone=(dealer_info.get("phone") or "0000000000"),
                vin=vin,
                registration_number=reg,
                mileage=mileage_val,
                vehicle_condition=condition,
                manufacturer=make,
            )
            # We DON'T bill / complete here — Kredo will POST to
            # /api/kredo/cartrust/callback with the presigned PDF URL
            # (usually inside 60 seconds). The callback updates the
            # same order row.
            await db.vin_report_orders.update_one(
                {"id": order_id},
                {"$set": {
                    "status": "pending",
                    "kredo_ack": ack,
                    "kredo_client_guid": (ack or {}).get("client_guid"),
                    "registration_number": reg,
                    "mileage": mileage_val,
                    "vehicle_condition": condition,
                }},
            )
            is_async_pending = True
            result = None   # not ready yet
        elif entry["id"] == "porsche_vin":
            # Pure rule-based decode — no external call, no failure
            # mode beyond "malformed VIN" which we surface as a 400
            # via the catalog dispatch machinery below.
            decoded = decode_porsche_vin(vin)
            if decoded.get("status") != "ok":
                raise HTTPException(400, decoded.get("error") or "Could not decode VIN.")
            result = decoded
        elif entry["id"] == "ferrari_vin":
            decoded = decode_ferrari_vin(vin)
            if decoded.get("status") != "ok":
                raise HTTPException(400, decoded.get("error") or "Could not decode VIN.")
            result = decoded
        else:
            raise RuntimeError(f"Report dispatcher missing for {entry['id']}")
    except KredoAPIError as e:
        logger.warning("order_vin_report: handled failure, continuing with: error = f'Kredo error: {e}'", exc_info=True)
        logger.warning("VIN report vendor call failed", exc_info=True)
        error = "The report provider couldn't complete this lookup. You have not been charged."
    except HTTPException as e:
        # 4xx from client-side validation (missing plate, bad mileage,
        # decoder rejecting VIN etc) must propagate unchanged — those
        # tell the caller EXACTLY what to fix and are not vendor
        # failures. Only 5xx-shape HTTPExceptions get collapsed into
        # the generic 502 "report failed" envelope below.
        if getattr(e, "status_code", 500) < 500:
            # Mark the order as failed so it doesn't linger in `pending`
            # forever, then re-raise the original 4xx verbatim.
            await db.vin_report_orders.update_one(
                {"id": order_id},
                {"$set": {
                    "status": "failed",
                    "error": str(getattr(e, "detail", e)),
                    "completed_at": now_utc(),
                }},
            )
            raise
        error = str(getattr(e, "detail", e))
    except Exception as e:  # pragma: no cover — vendor edge cases
        logger.exception("vin_reports: vendor call failed for %s / %s", entry["id"], vin)
        error = f"{type(e).__name__}: {e}"

    if error is not None:
        await db.vin_report_orders.update_one(
            {"id": order_id},
            {"$set": {
                "status": "failed",
                "error": error,
                "completed_at": now_utc(),
            }},
        )
        # 502 so the client can distinguish "we couldn't deliver" from
        # "you're not allowed" (403) or "bad request" (400).
        raise HTTPException(502, f"Report failed: {error}")

    # Async report — return the pending row immediately. Kredo's callback
    # will flip it to `completed` (billing + PDF stamped there).
    if is_async_pending:
        row = await db.vin_report_orders.find_one({"id": order_id}, {"_id": 0})
        return {"order": row, "async_pending": True}

    # Some vendors return empty payloads for VINs they don't have —
    # treat those as failed so we don't bill for nothing. Bimmervin /
    # MBTools / Outvin also return `{"status": "error", "error": "..."}`
    # dicts (truthy but semantically failed) — recognise those too.
    # (2026-09-08) Extended to reject ANY non-success status: outvin was
    # observed returning `{"status": "not_found", "error": "..."}` for
    # VINs it couldn't decode, and the old `== "error"` check let those
    # through as successes — billing R20 for an empty payload. Now any
    # dict-with-`status` that isn't `"ok"` or `"success"` fails cleanly.
    _vendor_status = None
    if isinstance(result, dict):
        _vendor_status = str(result.get("status") or "").lower().strip()
    from core.report_catalog import vendor_result_has_data
    if (
        not result
        or (_vendor_status and _vendor_status not in {"ok", "success"})
        or not vendor_result_has_data(result)  # "succeeded" with nothing in it: not charged (RPT-13)
    ):
        err_msg = "The vendor has no data for this VIN."
        if isinstance(result, dict):
            vendor_err = result.get("error") or result.get("message")
            if vendor_err:
                err_msg = str(vendor_err)
        await db.vin_report_orders.update_one(
            {"id": order_id},
            {"$set": {
                "status": "failed",
                "error": err_msg,
                "completed_at": now_utc(),
                # Belt-and-braces (2026-09-08): explicitly clear any bill
                # stamp on failure. Without this, if a future code path
                # ever stamps `billing_charge_cents` before the empty-
                # payload check, `_recompute_wallet` would sum an orphan
                # debit. Idempotent — these fields are already 0/false
                # on the initial insert (see order-doc creation above).
                "billing_charge_cents": 0,
                "billed": False,
                "cost_zar": 0,
            }},
        )
        # 404 so the client can present a clear "no data — not billed"
        # message. Bill status is unchanged from the initial insert
        # (billed=false, cost_zar=0), so the caller is never charged.
        raise HTTPException(404, err_msg)

    # Success: record the result and the charge, and the billing mirror row, in one transaction.
    price_zar = 0 if base_row["free_for_admin"] else (entry["cost_zar"] or 0)
    billing_charge_cents = int(round(float(price_zar) * 100))
    billed = billing_charge_cents > 0
    completed_at = now_utc()
    async with docstore.transaction(db):
        done = await db.vin_report_orders.update_one(
            {"id": order_id, "status": "pending"},
            {"$set": {
                "status": "completed",
                "cost_zar": price_zar,
                "billing_charge_cents": billing_charge_cents,
                "billed": billed,
                "result_data": result,
                "completed_at": completed_at,
            }},
        )
        # Mirror into report_orders, read by the dealer and admin billing views. Idempotent on the order id.
        if dealer_id and done.matched_count:
            await db.report_orders.update_one(
                {"vin_report_order_id": order_id},
                {"$setOnInsert": {
                    "id": order_id,
                    "vin_report_order_id": order_id,   # link back for audit
                    "submission_id": None,
                    "dealer_id": current["id"],
                    "dealership_id": dealer_id,
                    "vin": vin,
                    "make": make,
                    "type": f"vin_reports.{entry['id']}",
                    "name": entry["label"],
                    "cost_zar": price_zar,
                    "status": "delivered",
                    "ordered_at": completed_at,
                    "ordered_by": current["id"],
                    "ordered_by_name": current.get("name") or current.get("email"),
                    "delivered_at": completed_at,
                    "note": "Standalone VIN Report — no submission attached." + (" Ordered by an admin: free." if not billed else ""),
                    "billed": billed,
                }},
                upsert=True,
            )
    if not done.matched_count:
        # Released uncharged while the vendor was answering (#37 RR-23): a stale completion never charges.
        raise HTTPException(409, "This report took too long and was cancelled. You have not been charged; please order it again.")
    if dealer_id and billing_charge_cents:  # after commit; the wallet is derived, so a failure is caught up later
        try:
            from routes.billing import _recompute_wallet as _bill_recompute
            await _bill_recompute(dealer_id)
        except Exception:
            logger.warning("VIN report: wallet recompute after charge failed; recomputed on next read", exc_info=True)

    logger.info(
        "vin_reports: order %s completed — %s / %s / %s (R%s, billed=%s)",
        order_id, entry["id"], make, vin, price_zar, billed,
    )

    row = await db.vin_report_orders.find_one({"id": order_id}, {"_id": 0})
    return {"order": row}


# ---------------------------------------------------------------------------
# GET /api/vin-reports/mine — list caller's orders
# ---------------------------------------------------------------------------
@router.get("/vin-reports/mine")
async def my_orders(
    current: dict = Depends(get_current_user),
    limit: int = 100,
):
    """List the caller's own VIN report orders (newest first).

    Admins see every order (they can audit). Regular users see only
    their own.
    """
    q: dict[str, Any] = {}
    if current.get("role") != "admin":
        q["user_id"] = current["id"]
    cursor = db.vin_report_orders.find(q, {"_id": 0}).sort("ordered_at", -1).limit(limit)
    from routes.late_reports import for_dealer
    rows = [for_dealer(r, current) async for r in cursor]
    return {"orders": rows}


# ---------------------------------------------------------------------------
# GET /api/vin-reports/{order_id} — fetch a single order (with payload)
# ---------------------------------------------------------------------------
@router.get("/vin-reports/{order_id}")
async def get_order(
    order_id: str,
    current: dict = Depends(get_current_user),
):
    row = await db.vin_report_orders.find_one({"id": order_id}, {"_id": 0})
    if not row:
        raise HTTPException(404, "Order not found")
    if current.get("role") != "admin" and row.get("user_id") != current["id"]:
        raise HTTPException(403, "You cannot access this order")
    from routes.late_reports import for_dealer
    return {"order": for_dealer(row, current)}


# ---------------------------------------------------------------------------
# GET /api/vin-reports/{order_id}/pdf — downloadable / previewable PDF
# ---------------------------------------------------------------------------
from pdf_safety import white_label  # noqa: E402  (vendor names never printed on our PDFs)
from pdf_documents.vin_report import _build_vin_report_pdf
from core.vin import clean_vin


@router.get("/vin-reports/{order_id}/pdf")
async def get_order_pdf(
    order_id: str,
    current: dict = Depends(get_user_flexible),
):
    row = await db.vin_report_orders.find_one({"id": order_id}, {"_id": 0})
    if not row:
        raise HTTPException(404, "Order not found")
    if current.get("role") != "admin" and row.get("user_id") != current["id"]:
        raise HTTPException(403, "You cannot access this order")
    if (row.get("status") or "") != "completed":
        raise HTTPException(400, "Report is not ready yet.")

    # CarTrust is a vendor-hosted PDF — Kredo delivers a fully-formatted
    # NaTIS report we cannot recreate. Serve those bytes directly rather
    # than the local ReportLab builder.
    if row.get("report_type") == "kredo_cartrust":
        rd = row.get("result_data") or {}
        pdf_b64 = rd.get("pdf_b64")
        if pdf_b64:
            import base64 as _b64
            try:
                pdf_bytes = _b64.b64decode(pdf_b64)
            except Exception as e:
                raise HTTPException(500, "Failed to decode the report PDF.") from None
            fn = f"cartrust_{row.get('vin') or order_id[:8]}.pdf"
            return Response(
                content=pdf_bytes,
                media_type="application/pdf",
                headers={"Content-Disposition": f'inline; filename="{fn}"'},
            )
        raise HTTPException(500, "CarTrust PDF is not available on this order.")

    try:
        pdf_bytes = await asyncio.to_thread(_build_vin_report_pdf, row)
    except Exception as e:  # pragma: no cover
        logger.exception("vin_reports: PDF build failed")
        raise HTTPException(500, "Failed to build PDF. Please try again; if it keeps failing, contact TradeAPP.") from None
    fn_report = (row.get("report_type") or "report").replace("_", "-")
    fn = f"vin-report_{fn_report}_{row.get('vin') or order_id[:8]}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{fn}"'},
    )


# ---------------------------------------------------------------------------
# Admin · platform-wide report-orders ledger (added 2026-10-20)
# ---------------------------------------------------------------------------
# Replaces the Phase 4b web workaround that flattened
# `/admin/billing.rows[].report_items` (current-month only). This
# endpoint reads directly from the source collections — `vin_report_orders`
# for standalone orders + `report_orders` for submission-attached ones —
# so the ledger finally covers HISTORICAL months as well.
#
# No existing collections, schemas or queries are touched.


