"""Partner API — TradeAPP as reseller for Outvin VIN decodes.

Public-facing REST endpoints under ``/api/partner/v1/`` that let external
partners (currently Kredo) query VIN factory-options data through us.

Design:

* **Auth** — API key in ``Authorization: Bearer <key>`` header. Keys are
  stored hashed (SHA-256) so a DB leak can't be replayed. Optional
  ``ip_allowlist`` per client for defence-in-depth.
* **Caching** — every successful Outvin response is stored perpetually
  in ``outvin_vin_cache`` keyed by VIN. Repeat lookups don't burn Outvin
  credits but still get billed at the client's per-lookup rate (that's
  the whole point of the reseller model). A definite "no data" is
  remembered for NO_DATA_DAYS, and two requests for one VIN at the same
  moment share one paid call (#1459).
* **Billing** — post-paid. Every call (successful or cache-served) that
  actually returns data is written into ``partner_api_calls`` with the
  client's contracted ``cost_billed_zar``. Failures are logged as
  ``status=failed`` and NOT billed, a request that was dropped before its
  answer was ready included (499, #1459). Admin can generate a monthly
  invoice-ready summary via ``GET /api/admin/partner-clients/{id}/usage``.
* **Whitelabel** — the response never mentions Outvin, an error's own
  text included. Only TradeAPP-branded fields are exposed to the partner.
"""

from __future__ import annotations
import asyncio

import hashlib
import secrets
import uuid

import governance
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Header, Request, Query
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field

from services.outvin_client import fetch_outvin_spec

import docstore
from core import business_events
from core.auth import require_admin
from core.config import logger
from core.db import db
from core.util import SAST, month_bounds, now_utc
from core.vin import clean_vin
from routes.security_operators import step_up


router = APIRouter()

NO_DATA_DAYS = 7  # a definite "no data for this VIN" is not asked (and paid) for again until then
CLAIM_S = 90  # one request holds a VIN's paid call at most this long: two tries of 25 s, a pause and the writes
WAIT_S = 60  # how long another request for the same VIN waits for that answer
SUPPLIER_DOWN = "The VIN data service couldn't answer just now. Nothing was billed. Try again in a few minutes."
NO_DATA = "No factory data available for this VIN."


# =============================================================================
# Client auth
# =============================================================================
def _hash_key(raw_key: str) -> str:
    """SHA-256 the raw key so we never store it in plaintext.
    We use SHA-256 (not bcrypt) because the key is high-entropy (32+
    bytes of urandom) so key-stretching is unnecessary and lookups need
    to be fast — every partner API call performs one."""
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()


async def _resolve_partner_client(
    authorization: Optional[str] = Header(None),
    request: Request = None,  # type: ignore[assignment]
) -> dict:
    """Auth dependency for every partner endpoint.

    Rejects with 401 if the ``Authorization`` header is missing/malformed,
    the key doesn't match any active client, or (if the client has an
    ``ip_allowlist`` set) the caller's IP isn't in it.
    """
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            401,
            "Missing or malformed Authorization header. Use `Authorization: Bearer <API_KEY>`.",
        )
    raw = authorization.split(" ", 1)[1].strip()
    if not raw:
        raise HTTPException(401, "Empty API key.")
    hashed = _hash_key(raw)
    client = await db.partner_api_clients.find_one({"api_key_hash": hashed, "active": True})
    if not client:
        raise HTTPException(401, "Invalid or revoked API key.")
    # Optional IP allowlist — reject if set and caller isn't listed.
    allow = client.get("ip_allowlist") or []
    if allow and request is not None:
        # The address our proxy saw: a caller-supplied X-Forwarded-For must not satisfy the allowlist.
        client_ip = governance.request_ip(request)
        if client_ip not in allow:  # an unknown address fails closed
            logger.warning("partner_api: IP %s not on allowlist for client %s", client_ip or "unknown", client.get("name"))
            raise HTTPException(403, "IP address not on this API key's allowlist.")
    governance.set_actor({"id": client.get("id"), "name": client.get("name"), "role": "partner"}, actor_type="partner")
    return client


# =============================================================================
# Whitelabel response mapping
# =============================================================================
# Vendor-identifying keys, our own account's balance with it, and its untouched answer (`raw`, kept for admins).
_PRIVATE_KEYS = {
    "__outvin_status__", "vendor", "provider", "source", "outvin", "raw",
    "credits_used", "credits_remaining", "available_requests",
}


def _whitelabel_outvin(value: Any) -> Any:
    """Strip Outvin-specific field names / branding out of a response before returning it to the partner, at any
    depth, lists included. TradeAPP is the vendor as far as the caller is concerned.
    """
    if isinstance(value, dict):
        return {k: _whitelabel_outvin(v) for k, v in value.items() if k not in _PRIVATE_KEYS}
    if isinstance(value, list):
        return [_whitelabel_outvin(v) for v in value]
    return value


async def _stored(vin: str) -> Optional[dict]:
    """The stored row for this VIN while it still answers: its `payload`, or a `no_data_at` of the last NO_DATA_DAYS."""
    row = await db.outvin_vin_cache.find_one({"vin": vin}, {"_id": 0, "payload": 1, "no_data_at": 1}) or {}
    fresh = (datetime.now(timezone.utc) - timedelta(days=NO_DATA_DAYS)).isoformat()
    return row if row.get("payload") or (row.get("no_data_at") or "") > fresh else None


async def _stored_or_claimed(vin: str, holder: str) -> Optional[dict]:
    """What is already known about this VIN: its stored row (`payload`, or a recent `no_data_at`), or None once this
    request holds the one paid call for it. While another request holds it, wait for its answer instead of paying
    again. The claim is a short-lived row of partner_api_rate, which expires by itself if the server stops."""
    if row := await _stored(vin):  # the usual case: one read, no lock
        return row
    claim = {"id": "vin:" + vin}
    await docstore.prepare(db, ("outvin_vin_cache", "partner_api_rate"))
    for _ in range(WAIT_S):
        async with docstore.transaction(db, lock="partner-vin:" + vin):
            if row := await _stored(vin):
                return row
            now = datetime.now(timezone.utc)
            if not await db.partner_api_rate.find_one({**claim, "at": {"$gte": now - timedelta(seconds=CLAIM_S)}}, {"_id": 0, "id": 1}):
                await db.partner_api_rate.delete_many(claim)
                await db.partner_api_rate.insert_one({**claim, "holder": holder, "at": now})
                return None
        await asyncio.sleep(1)
    raise HTTPException(503, "This VIN is still being looked up. Nothing was billed. Try again in a minute.")


_closing: set = set()  # calls being closed: the event loop alone would not keep these tasks


async def _close_call(call: dict, claimed: bool) -> None:
    """Release this request's own claim on the VIN, if it may hold one, then write its line for the invoice and the
    admin's call list. The claim goes after the answer is stored, so whoever waited for it finds it."""
    if claimed:
        try:
            await db.partner_api_rate.delete_many({"id": "vin:" + call["vin"], "holder": call["id"]})
        except Exception:  # the claim runs out by itself
            logger.warning("partner_api: claim not released for VIN %s", call["vin"], exc_info=True)
    try:
        await db.partner_api_calls.insert_one({**call, "completed_at": now_utc()})
    except Exception:  # pragma: no cover
        logger.exception("partner_api: audit log write failed")


# =============================================================================
# GET /partner/v1/health — cheap unauthenticated ping
# =============================================================================
@router.get("/partner/v1/health")
async def partner_health():
    return {"ok": True, "service": "TradeApp VIN Data API", "version": "1.0"}


# =============================================================================
# GET /partner/v1/vin-lookup/{vin} — the main proxy endpoint
# =============================================================================
@router.get("/partner/v1/vin-lookup/{vin}")
async def partner_vin_lookup(
    vin: str,
    request: Request,
    client: dict = Depends(_resolve_partner_client),
):
    """Return factory-options data for the given VIN.

    Response codes:
      200 — data returned, call was billed
      400 — malformed VIN
      404 — no data available for this VIN (NOT billed)
      429 — over this client's requests per minute (NOT billed)
      500 — internal error (NOT billed)
      502 — the data couldn't be fetched just now (NOT billed)
      503 — not available on this server, or this VIN is still being looked up (NOT billed)
    """
    vin = clean_vin(vin)
    if len(vin) < 11 or len(vin) > 25:
        raise HTTPException(400, "Please provide a valid VIN (11–25 chars).")

    call_id = str(uuid.uuid4())
    started_at = now_utc()
    cost = int(client.get("cost_zar_per_lookup") or 0)

    # -----------------------------------------------------------------
    # Rate limit — sliding 60-second window keyed by client. Default 30
    # req/min (matches the published docs); configurable per client via
    # `rate_limit_per_min`, where 0 is no limit (#1499). Rejected requests return 429 and are NOT
    # billed. Bots hitting the limit hard don't burn Outvin credits.
    # -----------------------------------------------------------------
    limit = client.get("rate_limit_per_min")
    limit_per_min = 30 if limit is None else int(limit)
    if limit_per_min > 0:
        # Reserve a slot first, then count (RTE-17): counting before recording let a burst of simultaneous
        # requests all see room under the limit. A rejected request gives its slot back, so throttled calls
        # don't extend the lock-out. Slots expire on their own (TTL index on `at`).
        now_dt = datetime.now(timezone.utc)
        await db.partner_api_rate.create_index("at", expireAfterSeconds=120)
        await db.partner_api_rate.insert_one({"id": call_id, "client_id": client["id"], "at": now_dt})
        recent = await db.partner_api_rate.count_documents({
            "client_id": client["id"],
            "at": {"$gte": now_dt - timedelta(seconds=60)},
        })
        if recent > limit_per_min:
            await db.partner_api_rate.delete_one({"id": call_id})
            # Log the throttle so the admin can see them in the usage
            # audit trail. cost_billed_zar stays 0 — rejected calls are
            # never billed.
            try:
                await db.partner_api_calls.insert_one({
                    "id": call_id,
                    "client_id": client["id"],
                    "client_name": client.get("name"),
                    "vin": vin,
                    "endpoint": "vin-lookup",
                    "status_code": 429,
                    "served_from_cache": False,
                    "outvin_hit": False,
                    "cost_billed_zar": 0,
                    "error": f"Rate limit exceeded ({limit_per_min}/min)",
                    "ip": governance.request_ip(request),
                    "started_at": started_at,
                    "completed_at": now_utc(),
                })
            except Exception:  # pragma: no cover
                logger.warning("partner_vin_lookup: handled failure, continuing with: pass", exc_info=True)
                pass
            raise HTTPException(
                429,
                f"Rate limit exceeded — {limit_per_min} requests per minute. Try again shortly.",
            )

    served_from_cache = False
    payload: Optional[dict] = None
    error: Optional[str] = None
    outvin_hit = False       # true when we called Outvin (regardless of outcome)
    claimed = False          # true while this request may hold the VIN's one paid call
    status_code = 500        # billed only once the answer is ready to send: every other way out costs nothing

    try:
        # -----------------------------------------------------------------
        # 1) Cache-first — perpetual cache; factory data never changes for
        #    a given VIN so we can serve forever from the first fetch.
        # -----------------------------------------------------------------
        cached = await db.outvin_vin_cache.find_one({"vin": vin}, {"_id": 0, "payload": 1})
        if not (cached and cached.get("payload")):
            claimed = True  # until we know: the request can be dropped just after its claim was stored
            cached = await _stored_or_claimed(vin, call_id)
            claimed = cached is None
        if cached:
            served_from_cache = True
            payload = cached.get("payload")
            if not payload:  # asked not long ago: the answer was "no data"
                raise HTTPException(404, NO_DATA)
        else:
            # -----------------------------------------------------------
            # 2) Cache miss — call Outvin. This burns 1 credit on their side.
            # -----------------------------------------------------------
            outvin_hit = True
            try:
                raw = await fetch_outvin_spec(vin, hold=False)
            except Exception as e:
                # The partner gets plain words; the detail stays in our log and the admin's call list (#1459).
                logger.exception("partner_api: supplier call failed for VIN %s", vin)
                error = f"Supplier call failed: {type(e).__name__}"
                raise HTTPException(502, SUPPLIER_DOWN) from None

            raw = raw if isinstance(raw, dict) else {}
            if raw.get("not_set_up"):  # no OutVIN account on this server (#368)
                outvin_hit = False
                raise HTTPException(503, "Factory options aren't available on this server.")
            status = str(raw.get("status") or "").lower()
            if status == "error" or raw.get("transient"):  # it couldn't answer, which says nothing about the VIN
                error = "Supplier couldn't answer"
                raise HTTPException(502, SUPPLIER_DOWN)
            if not raw or status == "not_found" or raw.get("__outvin_status__") == "not_found":
                # Vendor has no data for this VIN — NOT billed, and remembered for a while.
                await db.outvin_vin_cache.update_one({"vin": vin}, {"$set": {"vin": vin, "no_data_at": now_utc()}}, upsert=True)
                raise HTTPException(404, NO_DATA)

            # Persist to the cache — first_billed_at is set to the time
            # the cache is populated so we always know when the underlying
            # Outvin credit was spent.
            now = now_utc()
            await db.outvin_vin_cache.update_one(
                {"vin": vin},
                {"$set": {"vin": vin, "payload": raw, "fetched_at": now, "first_billed_at": now},
                 "$unset": {"no_data_at": ""}},
                upsert=True,
            )
            payload = raw

        # Whitelabel + wrap.
        response = {
            "vin": vin,
            "data": _whitelabel_outvin(payload or {}),
            "source": "TradeApp VIN Data API",
            "cached": served_from_cache,
            "call_id": call_id,
        }
        status_code = 200
        return response

    except HTTPException as e:
        # Rebubble but record for audit.
        status_code = e.status_code
        if not error:
            error = str(getattr(e, "detail", e))
        raise
    except Exception as e:  # pragma: no cover
        status_code = 500
        error = f"Unexpected error: {type(e).__name__}"
        logger.exception("partner_api: unexpected error on VIN %s", vin)
        raise HTTPException(500, "Something went wrong on our side. Nothing was billed.") from None
    except asyncio.CancelledError:  # dropped while it waited for another request's answer, or for the supplier's
        status_code = 499
        error = "The request was dropped before its answer was ready"
        raise
    finally:
        # -----------------------------------------------------------------
        # Audit log — ALWAYS written (success OR failure) so the admin can
        # see every attempt. `cost_billed_zar` is 0 on failure so failures
        # never end up on the monthly invoice. In a task of its own: a
        # dropped request is cancelled again at every await, which would
        # lose the line and leave the claim standing.
        # -----------------------------------------------------------------
        billed = status_code == 200
        closing = asyncio.create_task(_close_call({
            "id": call_id,
            "client_id": client["id"],
            "client_name": client.get("name"),
            "vin": vin,
            "endpoint": "vin-lookup",
            "status_code": status_code,
            "served_from_cache": served_from_cache,
            "outvin_hit": outvin_hit,
            "cost_billed_zar": cost if billed else 0,
            "error": error,
            "ip": governance.request_ip(request),
            "started_at": started_at,
        }, claimed))
        _closing.add(closing)
        closing.add_done_callback(_closing.discard)
        await asyncio.shield(closing)


# =============================================================================
# GET /partner/v1/usage/current-month — partner-facing usage summary
# =============================================================================
@router.get("/partner/v1/usage/current-month")
async def partner_usage_current_month(
    client: dict = Depends(_resolve_partner_client),
):
    now = datetime.now(SAST)  # the calendar month in South Africa, as TradeAPP invoices it (#1499)
    start, _ = month_bounds(now.year, now.month)
    pipeline = [
        {"$match": {"client_id": client["id"], "started_at": {"$gte": start.astimezone(timezone.utc).isoformat()}}},
        {"$group": {
            "_id": None,
            "successful_lookups": {"$sum": {"$cond": [{"$eq": ["$status_code", 200]}, 1, 0]}},
            "failed_lookups": {"$sum": {"$cond": [{"$ne": ["$status_code", 200]}, 1, 0]}},
            "amount_zar": {"$sum": "$cost_billed_zar"},
        }},
    ]
    agg = [d async for d in db.partner_api_calls.aggregate(pipeline)]
    row = agg[0] if agg else {"successful_lookups": 0, "failed_lookups": 0, "amount_zar": 0}
    return {
        "client": client.get("name"),
        "month": start.strftime("%Y-%m"),
        "cost_zar_per_lookup": client.get("cost_zar_per_lookup"),
        "successful_lookups": row.get("successful_lookups", 0),
        "failed_lookups": row.get("failed_lookups", 0),
        "amount_zar": row.get("amount_zar", 0),
    }


# =============================================================================
# ---------- Admin-only endpoints for managing partner clients -----------------
# =============================================================================
class PartnerClientCreate(BaseModel):
    name: str = Field(..., min_length=1)
    cost_zar_per_lookup: int = Field(10, ge=0)
    rate_limit_per_min: int = Field(30, ge=0, description="0 disables the limit; default 30")
    ip_allowlist: list[str] = Field(default_factory=list)
    contact_email: Optional[str] = None
    notes: Optional[str] = None


@router.post("/admin/partner-clients")
async def admin_create_partner_client(
    payload: PartnerClientCreate,
    request: Request,
    current: dict = Depends(require_admin),
):
    if (ask := step_up(request)) is not None:
        return ask
    raw_key = "fbp_" + secrets.token_urlsafe(32)
    client_id = str(uuid.uuid4())
    doc = {
        "id": client_id,
        "name": payload.name,
        "api_key_hash": _hash_key(raw_key),
        "api_key_prefix": raw_key[:8] + "…" + raw_key[-4:],
        "cost_zar_per_lookup": payload.cost_zar_per_lookup,
        "rate_limit_per_min": payload.rate_limit_per_min,
        "ip_allowlist": payload.ip_allowlist,
        "contact_email": payload.contact_email,
        "notes": payload.notes,
        "active": True,
        "created_at": now_utc(),
        "created_by": current["id"],
    }
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        await db.partner_api_clients.insert_one(doc)
        await business_events.emit("partner.client_created", f"Partner API client {payload.name} created", "partner_api_clients",
                                   client_id, rate_limit_per_min=payload.rate_limit_per_min)
    return {
        "client_id": client_id,
        "name": payload.name,
        "api_key": raw_key,
        "api_key_prefix": doc["api_key_prefix"],
        "cost_zar_per_lookup": payload.cost_zar_per_lookup,
        "rate_limit_per_min": payload.rate_limit_per_min,
        "warning": "This is the ONLY time the raw API key is shown. Save it now — it cannot be retrieved later.",
    }


@router.get("/admin/partner-clients")
async def admin_list_partner_clients(current: dict = Depends(require_admin)):
    rows = [
        r async for r in db.partner_api_clients.find(
            {}, {"_id": 0, "api_key_hash": 0}
        ).sort("created_at", -1)
    ]
    return {"clients": rows}


class PartnerKeyRotate(BaseModel):
    restore: bool = False  # for a revoked partner: switch it on again, with this new key only


@router.post("/admin/partner-clients/{client_id}/rotate-key")
async def admin_rotate_partner_key(
    client_id: str,
    request: Request,
    payload: Optional[PartnerKeyRotate] = None,
    current: dict = Depends(require_admin),
):
    """A new key, shown once; the old one stops working. With `restore`, a revoked partner is switched on again by the
    same write that replaces its key, so the revoked key never works again, not even for a moment (#1499)."""
    if (ask := step_up(request)) is not None:
        return ask
    restore = bool(payload and payload.restore)
    if not await db.partner_api_clients.find_one({"id": client_id}, {"_id": 0, "id": 1}):
        raise HTTPException(404, "Client not found")
    raw_key = "fbp_" + secrets.token_urlsafe(32)
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        r = await db.partner_api_clients.update_one(
            {"id": client_id, "active": False if restore else {"$ne": False}},
            {"$set": {
                "api_key_hash": _hash_key(raw_key),
                "api_key_prefix": raw_key[:8] + "…" + raw_key[-4:],
                "key_rotated_at": now_utc(),
                **({"active": True} if restore else {}),
            }},
        )
        if not r.matched_count:
            raise HTTPException(409, "This partner is already switched on. If its new key was lost, rotate the key." if restore else
                                "This partner is revoked, so a new key wouldn't work. Switch it on again, which gives it a new key.")
        await business_events.emit("partner.key_rotated", "Partner API client switched on again with a new key" if restore else
                                   "Partner API key replaced; the old key stopped working", "partner_api_clients", client_id)
        if restore:
            await business_events.emit("partner.client_changed", "Partner API client changed: active", "partner_api_clients",
                                       client_id, fields=["active"])
    return {
        "client_id": client_id,
        "api_key": raw_key,
        "warning": "Old key is invalidated immediately. Save the new key now.",
    }


@router.post("/admin/partner-clients/{client_id}/revoke")
async def admin_revoke_partner_client(
    client_id: str,
    current: dict = Depends(require_admin),
):
    client = await db.partner_api_clients.find_one({"id": client_id}, {"_id": 0, "active": 1})
    if not client:
        raise HTTPException(404, "Client not found")
    if client.get("active") is False:  # already off: nothing changes, so there is no second "switched off" event
        return {"ok": True}
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        r = await db.partner_api_clients.update_one(
            {"id": client_id, "active": {"$ne": False}},
            {"$set": {"active": False, "revoked_at": now_utc()}},
        )
        if r.matched_count:  # not switched off by another request a moment ago
            await business_events.emit("partner.client_revoked", "Partner API client switched off", "partner_api_clients", client_id)
    return {"ok": True}


class PartnerClientUpdate(BaseModel):
    """Fields the admin can adjust on an existing client without rotating
    the key. All fields optional — only supplied ones are updated."""
    model_config = ConfigDict(str_strip_whitespace=True)
    name: Optional[str] = Field(None, min_length=1, max_length=120)
    cost_zar_per_lookup: Optional[int] = Field(None, ge=0)
    rate_limit_per_min: Optional[int] = Field(None, ge=0)
    ip_allowlist: Optional[list[str]] = None
    contact_email: Optional[str] = None
    notes: Optional[str] = None
    active: Optional[bool] = None


@router.patch("/admin/partner-clients/{client_id}")
async def admin_update_partner_client(
    client_id: str,
    payload: PartnerClientUpdate,
    current: dict = Depends(require_admin),
):
    if payload.active:  # the revoked key would work again (#1499): a partner comes back with a new one, in one step
        raise HTTPException(409, "Switching a partner on again gives it a new key. Use Switch on again on the Partner API page.")
    updates = {k: v for k, v in payload.dict(exclude_none=True).items()}
    if not updates:
        raise HTTPException(400, "No fields to update.")
    updates["updated_at"] = now_utc()
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        r = await db.partner_api_clients.update_one({"id": client_id}, {"$set": updates})
        if r.matched_count == 0:
            raise HTTPException(404, "Client not found")
        changed = sorted(k for k in updates if k != "updated_at")
        await business_events.emit("partner.client_changed", "Partner API client changed: " + ", ".join(changed),
                                   "partner_api_clients", client_id, fields=changed)
    row = await db.partner_api_clients.find_one({"id": client_id}, {"_id": 0, "api_key_hash": 0})
    return {"client": row}


@router.get("/admin/partner-clients/{client_id}/usage")
async def admin_partner_usage(
    client_id: str,
    month: Optional[str] = Query(None, description="YYYY-MM. Defaults to current month."),
    current: dict = Depends(require_admin),
):
    """Monthly usage summary for a specific partner client — feeds the
    admin's invoicing workflow."""
    client = await db.partner_api_clients.find_one({"id": client_id})
    if not client:
        raise HTTPException(404, "Client not found")
    if month:
        try:
            y, m = month.split("-")
            first, end = month_bounds(int(y), int(m))
        except Exception:
            raise HTTPException(400, "month must be YYYY-MM")
    else:
        local = datetime.now(SAST)
        first, end = month_bounds(local.year, local.month)
    # The month runs 00:00 SAST on the 1st to the next 1st (RTE-18).
    start, end = first.astimezone(timezone.utc), end.astimezone(timezone.utc)

    q = {"client_id": client_id, "started_at": {"$gte": start.isoformat(), "$lt": end.isoformat()}}
    pipeline = [
        {"$match": q},
        {"$group": {
            "_id": None,
            "successful_lookups":       {"$sum": {"$cond": [{"$eq": ["$status_code", 200]}, 1, 0]}},
            "failed_lookups":           {"$sum": {"$cond": [{"$ne": ["$status_code", 200]}, 1, 0]}},
            "served_from_cache":        {"$sum": {"$cond": [{"$eq": ["$served_from_cache", True]}, 1, 0]}},
            "outvin_credits_burned":    {"$sum": {"$cond": [{"$eq": ["$outvin_hit", True]}, 1, 0]}},
            "amount_zar":               {"$sum": "$cost_billed_zar"},
        }},
    ]
    agg = [d async for d in db.partner_api_calls.aggregate(pipeline)]
    stats = agg[0] if agg else {
        "successful_lookups": 0, "failed_lookups": 0,
        "served_from_cache": 0, "outvin_credits_burned": 0, "amount_zar": 0,
    }
    # Recent calls for the admin to eyeball.
    recent = [
        r async for r in db.partner_api_calls.find(q, {"_id": 0}).sort("started_at", -1).limit(50)
    ]
    return {
        "client": {
            "id": client.get("id"),
            "name": client.get("name"),
            "cost_zar_per_lookup": client.get("cost_zar_per_lookup"),
        },
        "month": first.strftime("%Y-%m"),
        "stats": stats,
        "recent_calls": recent,
    }


# =============================================================================
# GET /partner-api/docs.pdf — downloadable API spec (public, no auth)
# =============================================================================
def _build_partner_api_docs_pdf() -> bytes:
    """Render the TradeAPP VIN Data API spec as a printable PDF.

    Public — no auth. Same content as `/kredo-api/docs`, formatted for
    A4. Kept in sync with the docs page manually (both are short and
    change rarely).
    """
    from io import BytesIO
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.lib import colors as rl_colors
    from reportlab.platypus import (
        SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, Preformatted,
    )

    styles = getSampleStyleSheet()
    body   = ParagraphStyle("body", parent=styles["Normal"], fontSize=10, leading=14)
    small  = ParagraphStyle("small", parent=styles["Normal"], fontSize=8, leading=11, textColor=rl_colors.grey)
    h2     = ParagraphStyle("h2", parent=styles["Heading2"], fontSize=13, leading=16,
                            textColor=rl_colors.HexColor("#0F172A"), spaceBefore=12, spaceAfter=6)
    h3     = ParagraphStyle("h3", parent=styles["Heading3"], fontSize=10, leading=13,
                            textColor=rl_colors.HexColor("#334155"), spaceBefore=6, spaceAfter=4,
                            textTransform="uppercase")
    mono   = ParagraphStyle("mono", parent=styles["Code"], fontSize=9, leading=12,
                            textColor=rl_colors.HexColor("#0F172A"))

    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=A4,
        leftMargin=18 * mm, rightMargin=18 * mm,
        topMargin=15 * mm, bottomMargin=18 * mm,
        title="TradeApp VIN Data API — Integration Guide",
        author="TradeApp",
    )
    story: list = []

    # ---- Brand header ----
    hdr = Table([[
        Paragraph("<font color='white' size='18'><b>TRADEAPP VIN DATA API</b></font><br/>"
                  "<font color='white' size='10'>Integration Guide — v1.0 (November 2026)</font>", body),
    ]], colWidths=[174 * mm])
    hdr.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), rl_colors.HexColor("#0F172A")),
        ("LEFTPADDING", (0, 0), (-1, -1), 14),
        ("RIGHTPADDING", (0, 0), (-1, -1), 14),
        ("TOPPADDING", (0, 0), (-1, -1), 14),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 14),
    ]))
    story.append(hdr)
    strip = Table([[""]], colWidths=[174 * mm], rowHeights=[3])
    strip.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), rl_colors.HexColor("#22C55E"))]))
    story.append(strip)
    story.append(Spacer(1, 4 * mm))

    story.append(Paragraph(
        "Whitelabel VIN factory-options decode service. "
        "Production example (not the development API): <font color='#2563EB'><b>https://api.tradeapp.co.za/api/partner/v1</b></font>",
        body,
    ))

    # ---- Authentication ----
    story.append(Paragraph("Authentication", h2))
    story.append(Paragraph(
        "Every request must include your API key in an <b>Authorization</b> header using the Bearer scheme:",
        body,
    ))
    story.append(Preformatted("Authorization: Bearer fbp_XXXXXXXXXXXX", mono))
    story.append(Paragraph(
        "Keys are provisioned per client. Contact your TradeApp account manager to receive one. "
        "Keep it server-side — never embed in a browser or mobile app.",
        body,
    ))

    # ---- Health ----
    story.append(Paragraph("Health check", h2))
    story.append(Preformatted("GET /api/partner/v1/health", mono))
    story.append(Paragraph("Returns 200 OK if the service is available. No auth required.", body))
    story.append(Preformatted(
        '{\n  "ok": true,\n  "service": "TradeApp VIN Data API",\n  "version": "1.0"\n}',
        mono,
    ))

    # ---- VIN lookup ----
    story.append(Paragraph("VIN Lookup", h2))
    story.append(Preformatted("GET /api/partner/v1/vin-lookup/{vin}", mono))
    story.append(Paragraph(
        "Returns factory-options data (OEM datacard) for the supplied VIN. "
        "Successful calls are billed to your account at your contracted per-lookup rate. "
        "Failed calls (404 / 500 / 502 / 503) are NOT billed.",
        body,
    ))

    story.append(Paragraph("Production request example", h3))
    story.append(Preformatted(
        "curl -H 'Authorization: Bearer $TRADEAPP_API_KEY' \\\n"
        "  https://api.tradeapp.co.za/api/partner/v1/vin-lookup/WVGZZZ5NZJW402485",
        mono,
    ))

    story.append(Paragraph("Response 200 OK", h3))
    story.append(Preformatted(
        '{\n'
        '  "vin": "WVGZZZ5NZJW402485",\n'
        '  "data": {\n'
        '    "model": "Touareg III",\n'
        '    "series": "CR7",\n'
        '    "build_date": "2018-04-11",\n'
        '    "colour_code": "LB7W",\n'
        '    "options": [\n'
        '      { "code": "0YR", "description": "Panoramic sunroof" },\n'
        '      { "code": "8IU", "description": "LED Matrix headlights" }\n'
        '    ]\n'
        '  },\n'
        '  "source": "TradeApp VIN Data API",\n'
        '  "cached": false,\n'
        '  "call_id": "6a30..."\n'
        '}',
        mono,
    ))

    story.append(Paragraph("Response codes", h3))
    codes = [
        ["200 OK",                "Data returned. Call is billed."],
        ["400 Bad Request",       "VIN missing or malformed (11–25 chars)."],
        ["401 Unauthorized",      "Missing / invalid / revoked API key."],
        ["403 Forbidden",         "IP address not on the client's allowlist."],
        ["404 Not Found",         "No factory data available for this VIN. Not billed."],
        ["429 Too Many Requests", "Over your requests per minute. Not billed."],
        ["500 Internal Error",    "TradeApp-side error. Not billed."],
        ["502 Bad Gateway",       "The data couldn't be fetched just now. Not billed. Try again in a few minutes."],
        ["503 Unavailable",       "The service is not available, or this VIN is still being looked up. Not billed."],
    ]
    tbl = Table(
        [[Paragraph(f"<b>{c}</b>", body), Paragraph(d, body)] for c, d in codes],
        colWidths=[40 * mm, 134 * mm],
    )
    tbl.setStyle(TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.25, rl_colors.HexColor("#E2E8F0")),
        ("BACKGROUND", (0, 0), (0, -1), rl_colors.HexColor("#F1F5F9")),
    ]))
    story.append(tbl)

    # ---- Usage ----
    story.append(Paragraph("Usage summary", h2))
    story.append(Preformatted("GET /api/partner/v1/usage/current-month", mono))
    story.append(Paragraph(
        "Returns your calling account's usage in the current calendar month so you can reconcile against your invoice.",
        body,
    ))
    story.append(Preformatted(
        '{\n'
        '  "client": "Kredo",\n'
        '  "month": "2026-11",\n'
        '  "cost_zar_per_lookup": 10,\n'
        '  "successful_lookups": 1240,\n'
        '  "failed_lookups": 17,\n'
        '  "amount_zar": 12400\n'
        '}',
        mono,
    ))

    # ---- Caching / limits / billing ----
    story.append(Paragraph("Caching", h2))
    story.append(Paragraph(
        "Every VIN lookup is cached forever on our side (factory build data does not change for a given VIN). "
        "Repeat lookups for the same VIN return the same payload with <b>\"cached\": true</b> and are still billed — "
        "this is the value of the reseller service. When there is no data for a VIN (404), we ask again only after "
        f"{NO_DATA_DAYS} days.",
        body,
    ))

    story.append(Paragraph("Rate limits", h2))
    story.append(Paragraph(
        "Currently: 30 requests / minute per API key. Contact your account manager if you need higher throughput. "
        "Bursts above the limit receive HTTP 429 and are not billed.",
        body,
    ))

    story.append(Paragraph("Billing", h2))
    story.append(Paragraph(
        "Post-paid, invoiced monthly. Only successful lookups (HTTP 200) are counted; "
        "all failure responses are free of charge.",
        body,
    ))

    # ---- Support ----
    story.append(Paragraph("Support", h2))
    story.append(Paragraph(
        "<b>David Reid</b> — WhatsApp only: <font color='#2563EB'><b>+27 84 881 9073</b></font>",
        body,
    ))
    story.append(Paragraph(
        "Contact for API keys, IP allowlist changes, rate-limit increases, and monthly reconciliation.",
        body,
    ))

    story.append(Spacer(1, 8 * mm))
    story.append(Paragraph(
        "<font color='#64748B'>&#169; TradeApp — TradeApp VIN Data API v1.0</font>",
        small,
    ))

    doc.build(story)
    buf.seek(0)
    return buf.read()


@router.get("/partner-api/docs.pdf")
async def partner_api_docs_pdf():
    """Public — anyone with the URL can download the integration guide."""
    try:
        pdf_bytes = await asyncio.to_thread(_build_partner_api_docs_pdf)
    except Exception:  # pragma: no cover
        logger.exception("partner_api docs PDF build failed")
        raise HTTPException(500, "Failed to build PDF. Please try again; if it keeps failing, contact TradeApp.") from None
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": 'inline; filename="tradeapp-vin-data-api-guide.pdf"'},
    )

