"""VIN Reports — standalone (non-submission) vendor report ordering.

The dealer picks a make + enters a VIN, then chooses one of the
available reports for that make and orders it. Each order is stored
on the dealer's profile in the `vin_report_orders` collection so it can be retrieved / reviewed
later without having to redo the vendor call.

Currently supported reports (Phase 1 — Nov 2026):

    * ``vin_history`` — Kredo VIN Accident / Claim History
    * ``outvin``      — Outvin multi-make OEM spec decode (supported makes only)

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
from core.media_execution import reports as report_pool

import uuid
from datetime import timedelta
from typing import Any, Optional

import docstore
from billing import capture as billing_capture
from core import business_events
from core.tenancy import dealership_scope, in_scope, write_guard
from fastapi import APIRouter, Depends, Header, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

# Vendor clients — reused verbatim from the full-valuation flow.
from services.kredo_client import get_kredo_client, KredoAPIError
# Note: bimmervin_client / mbtools_client imports removed on 2026-10-08
# when those two report types were delisted from the catalog. The
# service modules remain on disk so the integration can be re-enabled
# by restoring both the imports and the matching catalog entries.
from services.outvin_client import (
    NOT_SET_UP as OUTVIN_NOT_SET_UP,
    configured as outvin_configured,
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
from core.cover_view import failed_message, service_history_view, vin_order_view
from core.db import db
from core.report_catalog import NOT_SAVED, call_cutoff
from core.util import now_utc, parse_iso
from services.ownership_calendar import read_calendar
from services.vin_ownership import active_order_start, progress, start_of_wait

# Reuse the same normalisation helper the /kredo/vin-history route uses
# so the shape stored on the order matches what the app already knows
# how to render.
from routes.kredo_vin_history import _normalise_vin_history
from routes.vehicle_reports import keep_answer


router = APIRouter()


# ---------------------------------------------------------------------------
# Report catalogue
# ---------------------------------------------------------------------------
# Each report is described by:
#   * `id`        — machine name stored on the order row
#   * `label`     — human-readable title shown in the app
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
        # Blurbs are shown to dealers: what the report holds, never who supplies it (owner, 5 December 2026).
        "blurb": "VIN-based accident and insurance claim history.",
        "supports": lambda make: True,
    },
    {
        "id": "kredo_service_history",
        "label": "Service History",
        "blurb": "Ownership, maintenance and factory specification records.",
        # Kredo's Service History is OutVIN's (POST /vehicle/outvin): only makes OutVIN covers. A Suzuki failed with a
        # 502 on 7 December 2026 (#496).
        "supports": is_outvin_supported_make,
    },
    {
        "id": "outvin",
        "label": "OEM Spec Decode",
        "blurb": "Factory specification and options decoded from the VIN, for 30+ makes.",
        "supports": is_outvin_supported_make,
    },
    {
        "id": "kredo_cartrust",
        "label": "NaTIS Ownership History",
        "blurb": "NaTIS-linked ownership history, colour, engine/chassis alignment and mileage timeline.",
        # CarTrust works for any registered SA vehicle regardless of make.
        "supports": lambda make: True,
    },
    {
        "id": "porsche_vin",
        "label": "Porsche VIN Decode",
        "blurb": "Rule-based Porsche VIN decode — model, generation, model year, factory and production sequence.",
        "supports": is_porsche_supported_make,
    },
    {
        "id": "ferrari_vin",
        "label": "Ferrari VIN Decode",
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
                "blurb": r["blurb"],
            })
    return out


# ---------------------------------------------------------------------------
# GET /api/vin-reports/available?make=X
# ---------------------------------------------------------------------------
@router.get("/vin-reports/makes")
async def list_supported_makes(current: dict = Depends(get_current_user)):
    """Return a de-duplicated list of makes the platform knows about.

    Union of THREE sources so no dealer ever gets stuck without a make:
      1. The vehicle catalogue, exactly as Submit's make picker lists it (``vehicle_options``: cached, and without
         the makes an admin has switched off). The legacy ``makes`` table it replaces is empty, which left every
         make OutVIN doesn't cover (Suzuki among them) off this list (#494).
      2. Outvin's supported-marque list — even if a make isn't in the
         admin catalog yet, if Outvin covers it we should still let
         users pull an OEM decode.
      3. ``Porsche`` and ``Ferrari`` — served by our own rule-based
         VIN decoders (no vendor dependency).

    All three are merged case-insensitively (the first spelling seen is kept), then sorted alphabetically. A make an
    admin switched off in the catalogue is never offered to a dealer, even when a vendor covers it (#495 review);
    admins see every make.
    """
    from routes.vehicles import _load_catalogue_settings, vehicle_options
    key = lambda m: " ".join(str(m).split()).upper()  # noqa: E731
    off = set() if current.get("role") == "admin" else \
        {key(m) for m in (await _load_catalogue_settings()).get("disabled_makes") or []}
    names: dict[str, str] = {}
    for make in [*(await vehicle_options(current=current)).get("makes", []), *OUTVIN_SUPPORTED_MAKES, "Porsche", "Ferrari"]:
        if make and str(make).strip() and key(make) not in off:
            names.setdefault(key(make), " ".join(str(make).split()))
    return {"makes": sorted(names.values(), key=lambda s: s.upper())}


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
    # The app's key for one press of Order (review #229, #244): a retry of the same press sends the same key and gets
    # the order already made for it, never a second vendor call.
    request_id: Optional[str] = Field(None, min_length=8, max_length=64, pattern=r"^[A-Za-z0-9-]+$")


_ROW = {"_id": 0, "answer": 0}  # an order as it is read: an answer kept for the next order is never part of it
_SUMMARY_ACCEPT = "application/json; view=summary"
_SUMMARY_FIELDS = {"_id": 0, "id": 1, "make": 1, "vin": 1, "report_type": 1, "report_label": 1,
                   "ordered_at": 1, "status": 1, "failure": 1, "result_data.ownership_status": 1,
                   "ownership_starts_at": 1, "reconcile.at": 1}


def _summary(current: dict, row: dict) -> dict:
    item = _for(current, row)
    return {k: item[k] for k in ("id", "make", "vin", "report_type", "report_label",
                                 "ordered_at", "status", "error", "ownership_stage",
                                 "ownership_resumes_at", "ownership_next_check_at", "ownership_unconfirmed") if k in item}


async def _own(user: dict) -> dict:
    """The caller's own orders, only those for a dealership they act for now: a person moved to another dealership
    leaves the reports the old one paid for behind (#1612). An order from before dealerships is theirs alone."""
    scope = await dealership_scope(user)
    return {"user_id": user["id"], **({} if scope is None else {"dealership_id": {"$in": [*sorted(scope), None, ""]}})}


async def _reads(user: dict, row: dict) -> bool:
    """_own, for one order already read."""
    return row.get("user_id") == user.get("id") and (not row.get("dealership_id") or await in_scope(user, row))


async def _by_request(user: dict, request_id: str) -> dict:
    """The caller's order for one press: the order made for it, or the recent one it was answered with."""
    return {**await _own(user), "$or": [{"request_id": request_id}, {"repeat_request_ids": request_id}]}


@router.post("/vin-reports/order")
async def order_vin_report(
    payload: VinReportOrderRequest,
    current: dict = Depends(get_current_user),
    accept: Optional[str] = Header(None),
):
    """Order a VIN-linked report. Failed vendor calls are stored as `status=failed`."""
    # The order form only needs confirmation. Keep the full result for audited detail reads.
    compact = accept == _SUMMARY_ACCEPT
    projection = {**_SUMMARY_FIELDS, "dealership_id": 1} if compact else _ROW
    present = _summary if compact else _for
    make = payload.make.strip()
    vin = typed_vin(payload.vin)
    if not VIN_RE.match(vin):  # #456
        raise HTTPException(400, VIN_RULE)
    entry = _catalog_entry(payload.report_type)
    if not entry:
        raise HTTPException(400, f"Unknown report_type '{payload.report_type}'.")
    try:
        if not entry["supports"](make):
            raise HTTPException(400, f"{entry['label']} isn't available for {make} vehicles. Nothing was ordered or charged.")
    except HTTPException:
        raise
    except Exception:  # the check itself failed: say so, rather than claim the make isn't covered
        logger.exception("vin_reports: could not check whether %s covers make=%s", payload.report_type, make)
        raise HTTPException(500, f"TradeApp couldn't check whether {entry['label']} is available for {make} vehicles. "
                                 "Nothing was ordered or charged. Try again.")
    if entry["id"] == "outvin" and not outvin_configured():  # no account on this server: say so, order nothing (#368)
        raise HTTPException(503, OUTVIN_NOT_SET_UP)

    now = now_utc()
    dealer_id = current.get("dealership_id")
    ownership = entry["id"] == "kredo_cartrust"
    # Create the order row immediately in `pending` so we can always
    # look it up later even if the vendor call blows up mid-way.
    base_row = {
        "id": str(uuid.uuid4()),
        "user_id": current["id"],
        "user_role": current.get("role"),
        "dealership_id": dealer_id,
        "make": make,
        "vin": vin,
        "report_type": entry["id"],
        "report_label": entry["label"],
        "status": "pending",
        "ordered_at": now,
        "ordered_by_name": current.get("name") or current.get("email"),
        "result_data": None,
        "error": None,
        "completed_at": None,
        "request_id": payload.request_id,
    }
    if ownership:
        # Our reference is stored before the call: an order whose answer is lost is still found by its report (#1499).
        base_row["kredo_client_guid"] = str(uuid.uuid4())
        await docstore.prepare(db, ("operations_settings",))
    # Every table the stored answer, its charge and its event touch, opened before the order is written and the supplier
    # paid (#326 review 3, #1499).
    await business_events.prepare("vin_report_orders", *billing_capture.tables())
    # The right to act for the dealership, checked again under lock as the order is written. With a request_id, the
    # order for that request is looked for under its own lock first: a repeat returns it as it stands now.
    replay = repeat = left = None
    async with write_guard(dealer_id if current.get("role") == "dealer" else None, current):
        if payload.request_id:
            await docstore.lock(f"vin-order:{current['id']}:{payload.request_id}")
            replay = await db.vin_report_orders.find_one(await _by_request(current, payload.request_id), projection)
            if replay and (replay.get("vin") != vin or replay.get("report_type") != entry["id"]):
                raise HTTPException(409, "This request was already used for a different report.")
        if ownership and not replay:
            # Different presses (including from a second device) must not buy another report during the same wait.
            await docstore.lock(f"vin-ownership:{current['id']}:{vin}")
            previous = await db.vin_report_orders.find_one(
                {"user_id": current["id"], "dealership_id": dealer_id, "vin": vin, "report_type": entry["id"],
                 "status": {"$in": ["pending", "completed"]}}, _SUMMARY_FIELDS, sort=[("ordered_at", -1)])
            if previous and (active_order_start(previous) or progress(previous).get("ownership_unconfirmed")):
                raise HTTPException(409, "An ownership report for this VIN was already ordered. Open My reports to check it.")
            # Serialize with Operations edits so their refresh sees every order on the old revision.
            await docstore.lock("operations.ownership")
            calendar, revision = await read_calendar(db)
            base_row["ownership_starts_at"] = start_of_wait(calendar, parse_iso(now)).isoformat()
            base_row["ownership_calendar_revision"] = revision
        if not ownership and (not replay or _ended(replay) is not replay):
            # Different presses, or the same one again after its report never came: one at a time for this report.
            await docstore.lock(f"vin-repeat:{current['id']}:{entry['id']}:{vin}")
            same = {"user_id": current["id"], "dealership_id": dealer_id, "vin": vin, "report_type": entry["id"]}
            # Asked for again within a day, under any key: the stored answer, "no records" included. The supplier is
            # paid once (#1510). An order a supplier couldn't answer is tried again.
            repeat = await db.vin_report_orders.find_one(
                {**same, "ordered_at": {"$gte": (parse_iso(now) - timedelta(days=1)).isoformat()},
                 "$or": [{"status": "completed"}, {"status": "pending", "ordered_at": {"$gte": call_cutoff()}},
                         {"failure": "no_records"}]},
                projection, sort=[("ordered_at", -1)])
            if repeat:
                if payload.request_id and not replay:
                    # This press is that order from now on. If its answer is lost, the app asks again with the same key,
                    # perhaps after the day is over, and must get this order, never a second one (#1513 review).
                    await db.vin_report_orders.update_one(
                        {"id": repeat["id"]}, {"$addToSet": {"repeat_request_ids": payload.request_id}})
                replay = repeat
            else:
                # The caller's own order for this report that ended without it (_ended) is finished by this one, with
                # the answer it has or a new call (#1499). One with an answer comes first.
                left = await db.vin_report_orders.find_one(
                    {**same, **({"id": replay["id"]} if replay else {}),
                     "$or": [{"status": "interrupted"}, {"status": "pending", "ordered_at": {"$lt": call_cutoff()}}]},
                    {"_id": 0, "id": 1, "status": 1, "ordered_at": 1, "answer": 1, "request_id": 1},
                    sort=[("status", 1), ("ordered_at", -1)])
        if left:
            # It keeps its id, which its charge is keyed by, and every press it was made for or answered.
            replay, first_press = None, left.get("request_id")
            base_row.update(id=left["id"], request_id=first_press or payload.request_id)
            again = {"$addToSet": {"repeat_request_ids": payload.request_id}} \
                if first_press and payload.request_id and payload.request_id != first_press else {}
            if not (await db.vin_report_orders.update_one({k: left.get(k) for k in ("id", "status", "ordered_at")},
                                                          {"$set": base_row, **again})).matched_count:
                raise HTTPException(409, "This report was already ordered again. Open My reports to check it.")
        elif not replay:
            await db.vin_report_orders.insert_one(base_row)
    if repeat and repeat.get("failure") == "no_records":  # after the key is stored, not inside its transaction
        raise HTTPException(404, failed_message(repeat))
    if replay:
        order = present(current, replay)
        return {"order": order, "async_pending": order.get("status") == "pending", "replayed": True}

    order_id = base_row["id"]
    mine = {"id": order_id, "status": "pending", "ordered_at": now}  # this order, not one that took it over

    # Dispatch to the appropriate vendor.
    result: Optional[dict[str, Any]] = None
    error: Optional[str] = None
    is_async_pending = False   # Set true for cartrust — completed on callback
    try:
        if left and left.get("answer"):  # paid for already: only its delivery failed
            result = left["answer"]["result_data"]
        elif entry["id"] == "vin_history":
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
                raise HTTPException(400, "Registration number is required to order an ownership report.")
            mileage_val = int(payload.mileage or 0)
            if mileage_val <= 0:
                raise HTTPException(400, "A valid mileage (km) is required to order an ownership report.")
            condition = (payload.vehicle_condition or "Used").strip() or "Used"

            # Build a friendly requester profile from whatever the caller
            # has attached to their user row.
            dealer_info = current.get("dealer_info") or {}
            guid = base_row["kredo_client_guid"]
            try:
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
                    client_guid=guid,
                )
                # We DON'T bill / complete here — Kredo will POST to
                # /api/kredo/cartrust/callback with the presigned PDF URL
                # (usually inside 60 seconds). The callback updates the
                # same order row, and may already have: the status stays as it is.
                await db.vin_report_orders.update_one(
                    {"id": order_id},
                    {"$set": {
                        "kredo_ack": ack,
                        "kredo_client_guid": (ack or {}).get("client_guid") or guid,
                        "registration_number": reg,
                        "mileage": mileage_val,
                        "vehicle_condition": condition,
                    }},
                )
            except BaseException as exc:  # silent-ok: raised, or logged and kept for staff by _keep_unconfirmed
                from routes.cartrust import never_accepted
                if never_accepted(exc):
                    raise
                await _keep_unconfirmed(order_id, vin, guid, exc)
                if not isinstance(exc, Exception):  # the request was dropped
                    raise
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
        logger.warning("vin_reports: order %s: supplier call failed", order_id, exc_info=True)
        # Admins diagnose from the order itself (#510 review): a fixed line, the report, the supplier's HTTP status and
        # the order id for the server log; never exception or upstream text. Dealers never see it (failed_message).
        us = getattr(e, "upstream_status", 0)
        error = _supplier_failed(entry["id"], order_id, us)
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
                mine,
                {"$set": {
                    "status": "failed",
                    "error": str(getattr(e, "detail", e)),
                    "failure": "invalid",
                    "completed_at": now_utc(),
                }},
            )
            raise
        error = str(getattr(e, "detail", e))
    except Exception:  # pragma: no cover — vendor edge cases
        logger.exception("vin_reports: order %s: vendor call failed for %s / %s", order_id, entry["id"], vin)
        error = _supplier_failed(entry["id"], order_id, None)

    if error is not None:
        failed = {"status": "failed", "error": error, "failure": "unavailable", "completed_at": now_utc()}
        await db.vin_report_orders.update_one(mine, {"$set": failed})
        # 502 so the client can distinguish "we couldn't deliver" from
        # "you're not allowed" (403) or "bad request" (400). The dealer reads the plain message, never the
        # supplier's words (#509); admins find the stored error on the order.
        raise HTTPException(502, failed_message({**base_row, **failed}))

    # Async report — return the pending row immediately. Kredo's callback
    # will flip it to `completed` (PDF stamped there).
    if is_async_pending:
        row = await db.vin_report_orders.find_one({"id": order_id}, projection)
        return {"order": present(current, row), "async_pending": (row or {}).get("status") == "pending"}

    # Some vendors return empty payloads for VINs they don't have —
    # treat those as failed. Bimmervin /
    # MBTools / Outvin also return `{"status": "error", "error": "..."}`
    # dicts (truthy but semantically failed) — recognise those too.
    # (2026-09-08) Extended to reject ANY non-success status: outvin was
    # observed returning `{"status": "not_found", "error": "..."}` for
    # VINs it couldn't decode, and the old `== "error"` check let those
    # through as successes. Now any
    # dict-with-`status` that isn't `"ok"` or `"success"` fails cleanly.
    _vendor_status = None
    if isinstance(result, dict):
        _vendor_status = str(result.get("status") or "").lower().strip()
    from core.report_catalog import vendor_result_has_data
    if (
        not result
        or (_vendor_status and _vendor_status not in {"ok", "success"})
        or not vendor_result_has_data(result)  # "succeeded" with nothing in it (RPT-13)
    ):
        err_msg = "The vendor has no data for this VIN."
        if isinstance(result, dict):
            vendor_err = result.get("error") or result.get("message")
            if vendor_err:
                err_msg = str(vendor_err)
        # An adapter's "error", or a "not found" it marks transient (timeouts, 5xx after retries), means the supplier
        # couldn't answer: that is "unavailable" (502, try again), not "no records" (404) (#510 review).
        transient = isinstance(result, dict) and (_vendor_status == "error" or bool(result.get("transient")))
        reason = "unavailable" if transient else "no_records"
        failed = {"status": "failed", "error": err_msg, "failure": reason, "completed_at": now_utc()}
        await db.vin_report_orders.update_one(mine, {"$set": failed})
        # In our words (#509): 404 for no records, 502 for a supplier that couldn't answer.
        raise HTTPException(502 if transient else 404, failed_message({**base_row, **failed}))

    # Success: record the result.
    # The delivery, its charge (billing, #863) and its named event (#326) commit together.
    try:
        async with business_events.change("vin_report_orders", *billing_capture.tables()), billing_capture.atomic():
            done = await db.vin_report_orders.update_one(
                mine, {"$set": {"status": "completed", "result_data": result, "completed_at": now_utc()}, "$unset": {"answer": ""}})
            if not done.matched_count:
                # Cancelled or taken over while the vendor was answering: a stale completion is dropped.
                raise HTTPException(409, "This report took too long and was cancelled. Please order it again.")
            await billing_capture.report(entry["id"], order_id, dealer_id, current)
            row = await db.vin_report_orders.find_one({"id": order_id}, projection)
            await business_events.emit_paid("report.ordered", f"VIN report ordered for a {make}", "vin_report_orders", order_id,
                                            dealership_id=(row or {}).get("dealership_id"), kind="vin_report", make=make,
                                            status=(row or {}).get("status"))
    except HTTPException:
        raise
    except Exception:
        logger.exception("vin_reports: order %s (%s) was answered but could not be delivered; its answer is kept", order_id, entry["id"])
        await keep_answer(order_id, lambda: db.vin_report_orders.update_one(
            mine, {"$set": {"status": "interrupted", "answer": {"result_data": result}}}))
        raise HTTPException(503, NOT_SAVED) from None
    logger.info("vin_reports: order %s completed — %s / %s / %s", order_id, entry["id"], make, vin)
    return {"order": present(current, row)}


async def _keep_unconfirmed(order_id: str, vin: str, guid: str, exc: BaseException) -> None:
    """An ownership order that was sent without a known outcome (a timeout, a dropped connection, a failed write after
    it was accepted): it stays pending, so its report still completes it, and staff check with the supplier before that
    VIN is ordered again (Operations, Ownership History), as for a car's order (cartrust._keep_unknown, #1499)."""
    from routes.cartrust import STAFF_TABLES, tell_staff
    logger.error("vin_reports: ownership order %s was sent but its outcome is unknown (%s); kept for staff to "
                 "reconcile, never ordered again on its own", order_id, type(exc).__name__)
    try:
        await docstore.prepare(db, ("vin_report_orders", *STAFF_TABLES))
        async with docstore.transaction(db):
            marked = await db.vin_report_orders.update_one({"id": order_id, "status": "pending"}, {"$set": {"reconcile": {
                "reason": "sent, outcome unknown", "at": now_utc(), "error": type(exc).__name__}}})
            if marked.matched_count:  # not when its report has arrived already
                await tell_staff("ownership_order_unknown", guid, f"Ownership order not confirmed: VIN {vin}",
                                 "An ownership order from the VIN reports page was sent, but the supplier's answer never "
                                 "came. It may have been accepted. Ask the supplier for an order with this reference, then "
                                 "release or keep it in Operations, Ownership History. Nothing is ordered again until then.",
                                 VIN=vin, **{"Order reference": guid})
    except Exception:  # noqa: BLE001  the order stays pending with its reference, so its report still finds it
        logger.exception("vin_reports: could not mark ownership order %s to reconcile", order_id)


def _supplier_failed(report_id: str, order_id: str, status: Optional[int]) -> str:
    """The admin diagnostic stored on an order whose supplier call failed: fixed text only (#510 review)."""
    return (f"Supplier call failed: {report_id} ({f'HTTP {status}' if status else 'no answer'}); "
            f"see the server log for order {order_id}")


def _ended(row: Any) -> Any:
    """An order that ended without its report, as anyone reads it (#1499): failed, with why, so it is ordered again and
    never "Processing" for good. Its answer couldn't be saved ("interrupted"), or its call was cut off (the server
    stopped) longer ago than any call takes. An ownership order waits for its report instead (services/vin_ownership)."""
    if not isinstance(row, dict):
        return row
    if row.get("status") == "interrupted":
        why = "not_saved"
    elif row.get("status") == "pending" and row.get("report_type") != "kredo_cartrust" \
            and (row.get("ordered_at") or "") < call_cutoff():
        why = "cut_off"
    else:
        return row
    row = {**row, "status": "failed", "failure": why}
    return {**row, "error": failed_message(row)}


def _for(current: dict, row: Any) -> Any:
    """An order as the caller may see it: a dealer's ownership report order without the vendor's PDF, callback,
    links or acknowledgement (core.cover_view.vin_order_view, #390 review); admins see the row as stored.
    A failed order from before #509 has no stored reason: one for a make its report doesn't cover (the Suzuki
    Service History orders of 7 December 2026, #496) is shown as not covered."""
    row = _ended(row)
    if current.get("role") == "admin":
        return row
    if isinstance(row, dict) and row.get("status") == "failed" and not row.get("failure"):
        entry = _catalog_entry(row.get("report_type") or "")
        try:
            if entry and not entry["supports"](row.get("make") or ""):
                row = {**row, "failure": "not_covered"}
        except Exception:  # silent-ok: the check failed, the general message shows instead (logged)
            logger.warning("vin_reports: could not check make cover for a failed order", exc_info=True)
    return vin_order_view(row)


# ---------------------------------------------------------------------------
# GET /api/vin-reports/mine — list caller's orders
# ---------------------------------------------------------------------------
@router.get("/vin-reports/mine")
async def my_orders(
    current: dict = Depends(get_current_user),
    limit: int = Query(100, ge=1, le=200),
    accept: Optional[str] = Header(None),
):
    """List the caller's own VIN report orders (newest first).

    Admins see every order (they can audit). Regular users see only
    their own.
    """
    q: dict[str, Any] = {}
    if current.get("role") != "admin":
        q = await _own(current)
    # The list needs the ownership state to honour an in-progress report,
    # but never needs the actual report, callback, PDF or supplier response.
    if accept == _SUMMARY_ACCEPT:
        cursor = db.vin_report_orders.find(q, _SUMMARY_FIELDS).sort("ordered_at", -1).limit(limit)
        return {"orders": [_summary(current, r) async for r in cursor]}
    cursor = db.vin_report_orders.find(q, _ROW).sort("ordered_at", -1).limit(limit)
    return {"orders": [_for(current, r) async for r in cursor]}


@router.get("/vin-reports/request/{request_id}")
async def order_by_request(request_id: str, current: dict = Depends(get_current_user), accept: Optional[str] = Header(None)):
    """The caller's order for one press of Order (its request_id), made for it or answering it; 404 when the caller has none for it (yet), the
    same for another user's key. How the app settles an order whose answer was lost (review #229, #244)."""
    # The recovery path needs the same confirmation as placing the order. Keep the caller filter
    # even for admins and include only the status needed to honour the ownership hold.
    compact = accept == _SUMMARY_ACCEPT
    fields = _SUMMARY_FIELDS if compact else {**_SUMMARY_FIELDS, "request_id": 1, "completed_at": 1}
    if not compact and current.get("role") == "admin":
        fields = {**_ROW, "result_data": 0}
    row = await db.vin_report_orders.find_one(await _by_request(current, request_id), fields)
    if not row:
        raise HTTPException(404, "No order for this request")
    order = _summary(current, row) if compact else _for(current, row)
    if not compact and current.get("role") != "admin":
        order["result_data"] = None
    return {"order": order}


# ---------------------------------------------------------------------------
# GET /api/vin-reports/{order_id} — fetch a single order (with payload)
# ---------------------------------------------------------------------------
@router.get("/vin-reports/{order_id}")
async def get_order(
    order_id: str,
    current: dict = Depends(get_current_user),
):
    row = await db.vin_report_orders.find_one({"id": order_id}, _ROW)
    if not row:
        raise HTTPException(404, "Order not found")
    if current.get("role") != "admin" and not await _reads(current, row):
        raise HTTPException(403, "You cannot access this order")
    if (row.get("status") or "") == "completed":  # the order carries the report's contents (#283)
        await _order_viewed(row, "order")
    return {"order": _for(current, row)}


async def _order_viewed(row: dict, shown: str) -> None:
    """A completed VIN report order opened (#283): as the order with its contents, or as a document. The order id is
    the report's identity; `shown` keeps the order, the PDF, the original and the certificate apart (#372 review)."""
    kind = row.get("report_type") or "report"
    what = "" if shown == "order" else f" as a PDF ({shown})"
    await business_events.viewed("viewed.paid_report", f"Opened a paid VIN report{what}: {kind}", "vin_report_orders",
                                 row.get("id"), view={"as": shown}, reports=[f"{kind}:{row.get('id') or ''}"],
                                 dealership_id=row.get("dealership_id"))


# ---------------------------------------------------------------------------
# GET /api/vin-reports/{order_id}/pdf — downloadable / previewable PDF
# ---------------------------------------------------------------------------
from pdf_documents.vin_report import _build_vin_report_pdf
from routes.cartrust_reports import NO_STORE, REPORT_KEY, certificate_pdf, ownership_report_pdf, recheck_after_render
from core.vin import VIN_RE, VIN_RULE, typed_vin


@router.get("/vin-reports/{order_id}/pdf")
async def get_order_pdf(
    order_id: str,
    original: bool = False,
    certificate: bool = False,
    current: dict = Depends(get_user_flexible),
):
    row = await db.vin_report_orders.find_one({"id": order_id}, {"_id": 0})
    if not row:
        raise HTTPException(404, "Order not found")
    if current.get("role") != "admin" and not await _reads(current, row):
        raise HTTPException(403, "You cannot access this order")
    if (row.get("status") or "") != "completed":
        raise HTTPException(400, "Report is not ready yet.")

    # The ownership report: always TradeAPP's own render of the stored vendor PDF and JSON, never the vendor's
    # branded PDF (#390). An admin may open the original with ?original=1. No submission, so no tyre estimate or
    # recalls.
    if row.get("report_type") == "kredo_cartrust":
        admin = current.get("role") == "admin"
        if certificate and not admin:  # the supplier's certificate is for admins (#471)
            raise HTTPException(403, "You cannot access this document", headers=NO_STORE)
        # Delivery unlocks the document. The separate ownership clock still guards duplicate orders.
        if certificate:
            pdf_bytes = await certificate_pdf(row.get("result_data") or {})
        else:
            pdf_bytes = await ownership_report_pdf(
                row.get("result_data") or {}, {"vin": row.get("vin"), "make_name": row.get("make")},
                original=original and admin)
        # The render can take a while: the caller, the order and its report are read again (admins too).
        again = await db.vin_report_orders.find_one({"id": order_id}, {
            "_id": 0, "user_id": 1, "dealership_id": 1, **{f"result_data.{k}": 1 for k in REPORT_KEY}})

        async def may(fresh: dict) -> bool:
            return bool(again) and await _reads(fresh, again)
        await recheck_after_render(current, admin, may, row.get("result_data"), (again or {}).get("result_data"))
        # Recorded once the document is built and the caller checked again: a failed build is not a view.
        await _order_viewed(row, "certificate" if certificate else "original" if original and admin else "pdf")
        fn = f"ownership-report_{row.get('vin') or order_id[:8]}.pdf"
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={"Content-Disposition": f'inline; filename="{fn}"', **NO_STORE},
        )

    build_row = row
    if row.get("report_type") == "kredo_service_history":  # built from the same cleaned view the dealer's app shows (#434)
        build_row = {**row, "result_data": service_history_view(row.get("result_data"))}
    # Bounded like every other PDF build (core.stored_documents._build: a few at once, a bounded queue, a shielded
    # build that keeps its slot until it ends, 503 when busy), review of #437.
    from core.stored_documents import _build
    try:
        pdf_bytes = await _build(lambda: report_pool.run(_build_vin_report_pdf, build_row))
    except HTTPException:
        raise
    except Exception:  # pragma: no cover
        logger.exception("vin_reports: PDF build failed")
        raise HTTPException(500, "Failed to build PDF. Please try again; if it keeps failing, contact TradeApp.",
                            headers=NO_STORE) from None
    # The build can take a while: the caller (read again through every session check, admins too) and the order are
    # checked again, and the order must be the one that was built (its status and dates).
    again = await db.vin_report_orders.find_one({"id": order_id}, {"_id": 0, "user_id": 1, "dealership_id": 1, **{k: 1 for k in REPORT_KEY}})

    async def may(fresh: dict) -> bool:
        return bool(again) and await _reads(fresh, again)
    await recheck_after_render(current, current.get("role") == "admin", may, row, again)
    await _order_viewed(row, "pdf")  # once the PDF is built and the caller checked again
    fn_report = (row.get("report_type") or "report").replace("_", "-")
    fn = f"vin-report_{fn_report}_{row.get('vin') or order_id[:8]}.pdf"
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{fn}"', **NO_STORE},
    )

