"""Public Valuation Portal — anonymous submissions from members of the
public via a mobile-web form. No login required.

Separate collection (`public_submissions`) so dealer analytics, cover
offers, deal tracking, etc. NEVER accidentally mix with public leads.

Endpoints
---------
POST /api/public/valuation             — anonymous, Turnstile-verified
POST /api/public/valuation/{ref}/photos — chunked photo upload (per-slot)

Admin (requires admin auth)
GET  /api/admin/public-submissions[?bucket=pending|priced|delivered]
GET  /api/admin/public-submissions/{id}
POST /api/admin/public-submissions/{id}/price
POST /api/admin/public-submissions/{id}/deliver

Tokenised PDF (used by the WhatsApp message body)
GET  /api/public/valuation/{ref}/pdf?t=<hmac-token>

Design notes
------------
- **Turnstile**: Cloudflare Turnstile server-side verification. When
  `TURNSTILE_SECRET` is unset (dev) verification is bypassed with a
  warning log — production MUST set it.
- **Rate limits** — enforced via a tiny per-IP + per-phone counter in
  Mongo (`public_valuation_ratelimit` collection with TTL index).
- **PDF token** — HMAC-SHA256 over `reference|priced_at`, keyed with
  `PUBLIC_PDF_SECRET` (auto-derived from `SECRET_KEY` in dev). Expires
  30 days after `priced_at`.
- **Photo upload** — mirrors the existing dealer chunked upload
  pattern; each slot is stored as a base64 data URL, same as dealer
  submissions.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request

from core.config import IS_PRODUCTION
from pydantic import BaseModel, EmailStr, Field

logger = logging.getLogger("public_valuation")

router = APIRouter()

# -----------------------------------------------------------------------------
# Config
# -----------------------------------------------------------------------------
TURNSTILE_SECRET = os.getenv("TURNSTILE_SECRET", "").strip()
TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
TURNSTILE_EXPECTED_HOSTNAMES = {
    h.strip().lower()
    for h in (os.getenv("TURNSTILE_HOSTNAMES") or "").split(",")
    if h.strip()
}
# Expected action registered on the widget (matches data-action on the frontend widget).
TURNSTILE_ACTION_PUBLIC_VALUATION = "public_valuation"

# Signs the public valuation PDF links. Production requires a real secret: with the well-known fallback anyone
# could forge a link to any lead's PDF (#37 RR-11). Setting or changing it invalidates every link issued before.
_DEV_PDF_SECRET = "dev-only-secret-change-me"
_pdf_secret = os.getenv("PUBLIC_PDF_SECRET") or os.getenv("SECRET_KEY") or ""
if IS_PRODUCTION and (len(_pdf_secret) < 32 or _pdf_secret == _DEV_PDF_SECRET):
    raise RuntimeError("PUBLIC_PDF_SECRET (or SECRET_KEY) must be a random value of at least 32 characters in "
                       "production: it signs the public valuation PDF links.")
PUBLIC_PDF_SECRET = (_pdf_secret or _DEV_PDF_SECRET).encode()

# Rate-limit windows (per user request: 3/day per IP).
RL_IP_PER_DAY = 3
RL_PHONE_PER_DAY = 3

# Ref counter starts at 1 for public leads — displayed as FB-P-000001.
REF_PREFIX = "FB-P-"


# -----------------------------------------------------------------------------
# Pydantic models
# -----------------------------------------------------------------------------
class PublicSellerIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    phone: str = Field(min_length=6, max_length=20)  # normalised to E.164 downstream
    email: EmailStr
    consent_accepted: bool


class PublicVehicleIn(BaseModel):
    # Old public form used a single free-text `year`. New form uses the
    # dealer-style split of "year of production" (when the variant was
    # built) and "year registered" (when this car was first plated).
    # BOTH old and new payloads are accepted for backwards compatibility.
    year: Optional[int] = Field(default=None, ge=1980, le=2035)
    year_of_production: Optional[int] = Field(default=None, ge=1980, le=2035)
    year_registered: Optional[int] = Field(default=None, ge=1980, le=2035)
    make: str = Field(min_length=1, max_length=60)
    model: str = Field(min_length=1, max_length=80)
    derivative: Optional[str] = Field(default=None, max_length=120)
    vin: Optional[str] = Field(default=None, max_length=17)
    mileage: int = Field(ge=0, le=2_000_000)
    colour: Optional[str] = Field(default=None, max_length=40)
    transmission: Optional[str] = Field(default=None, max_length=20)
    fuel_type: Optional[str] = Field(default=None, max_length=20)
    date_of_test: Optional[str] = Field(default=None)  # YYYY-MM-DD
    license_disk_data: Optional[str] = Field(default=None, max_length=1200)

    def model_post_init(self, __context) -> None:  # type: ignore[override]
        # Normalise: if only `year` was sent, treat it as year_registered.
        if self.year_registered is None and self.year is not None:
            object.__setattr__(self, "year_registered", self.year)
        if self.year is None and self.year_registered is not None:
            object.__setattr__(self, "year", self.year_registered)


class PublicConditionIn(BaseModel):
    overall: str  # Excellent | Good | Fair | Poor
    accident_damage: bool = False
    damage_notes: Optional[str] = Field(default=None, max_length=600)
    service_history: str  # Full | Partial | None | Not sure


class PublicSubmissionCreate(BaseModel):
    seller: PublicSellerIn
    vehicle: PublicVehicleIn
    condition: PublicConditionIn
    photos: dict  # {front,rear,left,right,interior,dash} — data URLs
    turnstile_token: Optional[str] = None
    utm_source: Optional[str] = None
    utm_medium: Optional[str] = None
    utm_campaign: Optional[str] = None


class PriceIn(BaseModel):
    price: int = Field(ge=1, le=100_000_000)
    price_notes: Optional[str] = Field(default=None, max_length=1500)


class DeliverIn(BaseModel):
    whatsapp_message: str = Field(min_length=10, max_length=2000)
    email_subject: Optional[str] = Field(default=None, max_length=200)
    email_body: Optional[str] = Field(default=None, max_length=5000)
    channels: list[str] = Field(default_factory=lambda: ["whatsapp", "email"])


# -----------------------------------------------------------------------------
# Helpers
# -----------------------------------------------------------------------------
_PHOTO_SLOTS = ("front", "rear", "left", "right", "interior", "dash")


def _normalise_phone(raw: str) -> str:
    """Best-effort E.164 for South African numbers.
    - "0821234567" -> "+27821234567"
    - "27821234567" -> "+27821234567"
    - "+27821234567" -> unchanged
    """
    p = re.sub(r"[^\d+]", "", raw or "")
    if not p:
        return ""
    if p.startswith("+"):
        return p
    if p.startswith("27") and len(p) >= 11:
        return "+" + p
    if p.startswith("0") and len(p) >= 10:
        return "+27" + p[1:]
    return p if p.startswith("+") else "+" + p


def _client_ip(request: Request) -> str:
    """The caller's address as our proxy saw it (a caller-supplied X-Forwarded-For can't dodge the limits)."""
    import governance
    return governance.request_ip(request) or "unknown"


async def _verify_turnstile(
    token: Optional[str],
    ip: str,
    expected_action: str = TURNSTILE_ACTION_PUBLIC_VALUATION,
) -> None:
    """Canonical Cloudflare siteverify.

    - Fail closed in production (secret set): requires success, matching
      action, and hostname on the allowlist.
    - Dev shortcut: if TURNSTILE_SECRET is unset, verification is skipped
      with a warning log so local dev is unblocked.
    """
    if not TURNSTILE_SECRET:
        if IS_PRODUCTION:  # fail closed: an unconfigured check must not wave everyone through
            logger.error("TURNSTILE_SECRET is not set in production: public form refused")
            raise HTTPException(503, "This form is temporarily unavailable. Please try again later.")
        logger.warning("Turnstile secret is not set — allowing (development only)")
        return
    # Test bypass — only takes effect when the operator explicitly sets
    # TURNSTILE_TEST_BYPASS_TOKEN. Lets CI/integration tests drive the
    # happy path without solving a real browser challenge.
    bypass = os.getenv("TURNSTILE_TEST_BYPASS_TOKEN", "").strip()
    if bypass and token and not IS_PRODUCTION and hmac.compare_digest(token, bypass):
        logger.info("Turnstile bypass token accepted (CI/test only)")
        return
    if not token or not isinstance(token, str) or len(token) == 0 or len(token) > 2048:
        raise HTTPException(400, "Turnstile challenge missing or invalid")
    if not TURNSTILE_EXPECTED_HOSTNAMES:
        # Refuse to run without an allowlist in production — prevents
        # tokens from arbitrary domains from being accepted.
        logger.error("TURNSTILE_HOSTNAMES is empty — refusing to verify")
        raise HTTPException(500, "Anti-abuse configuration missing")
    async with httpx.AsyncClient(timeout=10.0) as cli:
        try:
            r = await cli.post(
                TURNSTILE_VERIFY_URL,
                data={
                    "secret": TURNSTILE_SECRET,
                    "response": token,
                    "remoteip": ip,
                },
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
            if r.status_code != 200:
                raise RuntimeError(f"siteverify http {r.status_code}")
            data = r.json()
        except Exception as e:
            logger.warning("Turnstile verify network error: %s", e)
            raise HTTPException(502, "Anti-abuse verification unavailable")
    if not data.get("success"):
        logger.info("Turnstile rejected: %s", data)
        raise HTTPException(403, "Anti-abuse check failed. Please refresh and retry.")
    # Enforce action — a token minted for a different surface must not be
    # accepted here.
    if data.get("action") and data.get("action") != expected_action:
        logger.info("Turnstile action mismatch: got=%s want=%s", data.get("action"), expected_action)
        raise HTTPException(403, "Anti-abuse token action mismatch")
    # Enforce hostname allowlist.
    host = (data.get("hostname") or "").lower()
    if host and host not in TURNSTILE_EXPECTED_HOSTNAMES:
        logger.info("Turnstile hostname mismatch: %s not in allowlist", host)
        raise HTTPException(403, "Anti-abuse token from unexpected host")


async def _rate_limit(db, ip: str, phone: str) -> None:
    now = datetime.now(timezone.utc)
    # Per-IP: last 24 hours (3/day cap per client request).
    day_ago = now - timedelta(days=1)
    ip_count = await db.public_valuation_ratelimit.count_documents(
        {"ip": ip, "at": {"$gte": day_ago}}
    )
    if ip_count >= RL_IP_PER_DAY:
        raise HTTPException(429, "Too many submissions from this IP today. Please try again tomorrow.")
    # Per-phone: last 24 hours
    phone_count = await db.public_valuation_ratelimit.count_documents(
        {"phone": phone, "at": {"$gte": day_ago}}
    )
    if phone_count >= RL_PHONE_PER_DAY:
        raise HTTPException(429, "Too many submissions for this phone number today.")
    await db.public_valuation_ratelimit.insert_one(
        {"ip": ip, "phone": phone, "at": now}
    )


def _validate_photos(photos: dict) -> None:
    if not isinstance(photos, dict):
        raise HTTPException(400, "photos must be an object with all 6 slots")
    missing = [s for s in _PHOTO_SLOTS if not photos.get(s)]
    if missing:
        raise HTTPException(
            400, f"Missing required photo(s): {', '.join(missing)}"
        )
    for slot in _PHOTO_SLOTS:
        val = photos[slot]
        if not isinstance(val, str) or not val.startswith("data:image"):
            raise HTTPException(400, f"Photo `{slot}` must be a data URL")
        # Backend safety net — client-side compression already targets
        # a max long edge of 1600px + JPEG q=0.6, which comfortably fits
        # inside 3 MB. Anything larger than 6 MB after that has to be an
        # abuse case, so we hard-fail.
        if len(val) > 6 * 1024 * 1024:
            raise HTTPException(400, f"Photo `{slot}` is too large; please retake or pick a smaller image.")


async def _next_public_reference(db) -> str:
    """Atomic counter for FB-P-###### references."""
    result = await db.counters.find_one_and_update(
        {"_id": "public_submissions"},
        {"$inc": {"seq": 1}},
        upsert=True,
        return_document=True,
    )
    seq = (result or {}).get("seq", 1)
    return f"{REF_PREFIX}{seq:06d}"


def _sign_pdf_token(reference: str, priced_at: str) -> str:
    msg = f"{reference}|{priced_at}".encode()
    return hmac.new(PUBLIC_PDF_SECRET, msg, hashlib.sha256).hexdigest()[:32]


def _verify_pdf_token(reference: str, priced_at: str, token: str) -> bool:
    return hmac.compare_digest(_sign_pdf_token(reference, priced_at), token or "")


# -----------------------------------------------------------------------------
# Public endpoints (no auth)
# -----------------------------------------------------------------------------
@router.post("/public/license-disk/decode")
async def public_decode_disk(payload: dict, request: Request):
    """Public shim around the private license-disc decoder.

    Same behaviour as `/api/vehicles/license-disk/decode` but with no auth
    and a light per-IP rate limit (20/day) so bots can't burn through the
    LLM OCR budget.
    """
    from core.db import db
    from core.licence_disc_parser import LicenseDiskDecodeRequest
    from routes.licence_disc import decode_license_disk

    ip = _client_ip(request)
    # Standalone rate-limit bucket for OCR calls (separate from submissions).
    now = datetime.now(timezone.utc)
    day_ago = now - timedelta(days=1)
    hit_count = await db.public_valuation_ocr_ratelimit.count_documents(
        {"ip": ip, "at": {"$gte": day_ago}}
    )
    if hit_count >= 20:
        raise HTTPException(429, "Too many license disk scans from this IP today.")
    await db.public_valuation_ocr_ratelimit.insert_one({"ip": ip, "at": now})

    try:
        req = LicenseDiskDecodeRequest(**payload)
    except Exception as e:
        raise HTTPException(400, f"Invalid payload: {e}")
    # decode_license_disk does not use `current` — pass a stub.
    return await decode_license_disk(req, current={"id": "public", "role": "public"})


@router.post("/public/valuation")
async def submit_public_valuation(
    payload: PublicSubmissionCreate,
    request: Request,
):
    from core.db import db

    ip = _client_ip(request)
    ua = (request.headers.get("user-agent", "") or "")[:120]
    logger.info(
        "public_valuation POST ip=%s ua=%s photos_keys=%s consent=%s phone=%s vehicle=%s/%s/%s",
        ip, ua, list((payload.photos or {}).keys()) if isinstance(payload.photos, dict) else "n/a",
        payload.seller.consent_accepted, (payload.seller.phone or "")[-4:],
        payload.vehicle.year, payload.vehicle.make, payload.vehicle.model,
    )

    if not payload.seller.consent_accepted:
        logger.warning("public_valuation REJECT no-consent ip=%s", ip)
        raise HTTPException(400, "You must accept the POPIA privacy notice to continue.")

    try:
        _validate_photos(payload.photos)
    except HTTPException as e:
        logger.warning("public_valuation REJECT photos ip=%s reason=%s", ip, e.detail)
        raise

    phone = _normalise_phone(payload.seller.phone)
    if not phone or len(phone) < 8:
        logger.warning("public_valuation REJECT bad-phone ip=%s length=%d", ip, len(payload.seller.phone or ""))
        raise HTTPException(400, "A valid mobile number is required.")

    try:
        await _verify_turnstile(payload.turnstile_token, ip, TURNSTILE_ACTION_PUBLIC_VALUATION)
    except HTTPException as e:
        logger.warning("public_valuation REJECT turnstile ip=%s reason=%s", ip, e.detail)
        raise
    await _rate_limit(db, ip, phone)

    now = datetime.now(timezone.utc).isoformat()
    reference = await _next_public_reference(db)
    doc = {
        "id": secrets.token_hex(12),
        "reference": reference,
        "status": "pending",
        "seller": {
            "full_name": payload.seller.full_name.strip(),
            "phone": phone,
            "email": payload.seller.email.lower().strip(),
            "consent_accepted_at": now,
            "consent_ip": ip,
        },
        "vehicle": payload.vehicle.model_dump(),
        "condition": payload.condition.model_dump(),
        "photos": payload.photos,
        "price": None,
        "price_notes": None,
        "priced_at": None,
        "priced_by_user_id": None,
        "delivered_email_at": None,
        "delivered_whatsapp_at": None,
        "delivered_by_user_id": None,
        "created_at": now,
        "ip_address": ip,
        "user_agent": request.headers.get("user-agent", "")[:400],
        "utm_source": payload.utm_source,
        "utm_medium": payload.utm_medium,
        "utm_campaign": payload.utm_campaign,
    }
    await db.public_submissions.insert_one(doc)
    logger.info("public_valuation created ref=%s phone=%s", reference, phone[-4:])

    return {
        "reference": reference,
        "status": "pending",
        "message": "We'll WhatsApp and email your valuation within 24 hours.",
    }


@router.get("/public/valuation/{reference}/pdf")
async def public_valuation_pdf(reference: str, t: str = ""):
    """Tokenised, expiring PDF download used inside WhatsApp messages."""
    from core.db import db
    from pdf_valuation import _build_valuation_pdf

    sub = await db.public_submissions.find_one({"reference": reference}, {"_id": 0})
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if sub.get("status") != "priced" or not sub.get("priced_at"):
        raise HTTPException(400, "Valuation not yet finalised")

    if not _verify_pdf_token(reference, sub["priced_at"], t):
        raise HTTPException(403, "Invalid or expired link")

    # Expiry: 30 days after pricing.
    try:
        priced_at_dt = datetime.fromisoformat(sub["priced_at"])
        if datetime.now(timezone.utc) - priced_at_dt > timedelta(days=30):
            raise HTTPException(410, "This valuation link has expired")
    except ValueError:
        raise HTTPException(500, "Malformed valuation timestamp")

    # Shape a submission-like dict for the valuation PDF builder.
    shim = {
        "reference": sub["reference"],
        "year": sub["vehicle"].get("year"),
        "make_name": sub["vehicle"].get("make"),
        "model_name": sub["vehicle"].get("model"),
        "derivative_name": sub["vehicle"].get("derivative"),
        "mileage": sub["vehicle"].get("mileage"),
        "vin": sub["vehicle"].get("vin"),
        "colour": sub["vehicle"].get("colour"),
        "price": sub["price"],
        "price_notes": sub["price_notes"],
        "priced_at": sub["priced_at"],
        "status": "priced",
        "photos": sub["photos"],
        "submitted_by_name": sub["seller"]["full_name"],
        "dealer_name": sub["seller"]["full_name"],
        "company_name": "Private Seller",
    }
    # The same admission as every other PDF build (#492 review): the build signs the report and lays it out in a
    # worker thread, so at most MAX_BUILDS run at once across the public link and the dealer routes together, a
    # bounded number wait, and the rest get 503. The signed, expiring link is the access check.
    from core.pdf_seal import SealError
    from core.stored_documents import _build as admitted_build
    try:
        pdf_bytes = await admitted_build(lambda: _build_valuation_pdf(shim, reports=[], expired=False))
    except SealError:
        logger.exception("public valuation PDF could not be sealed")
        raise HTTPException(500, "This report could not be prepared. Please try again later.") from None

    from fastapi import Response
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'inline; filename="TradeAPP_Trust_Report_{reference}.pdf"',
            # The link is the credential (?t=): no shared cache may keep the seller's PDF (DS-06)
            "Cache-Control": "private, no-store",
        },
    )


# -----------------------------------------------------------------------------
# Admin endpoints
# -----------------------------------------------------------------------------
async def _require_admin(request: Request) -> dict:
    """Late-resolving admin dependency — avoids the circular import
    between this module and server.py by only pulling the JWT helper at
    call time. Returns the current admin user dict or raises 401/403."""
    # Fake FastAPI dependency injection: extract bearer manually.
    auth = request.headers.get("authorization", "")
    token = auth.replace("Bearer ", "").strip() if auth.lower().startswith("bearer ") else ""
    from core.auth import _user_from_token
    if token:
        user = await _user_from_token(token)
    elif request.query_params.get("access_token"):  # inline PDF views: a download grant for this path only
        user = await _user_from_token(request.query_params["access_token"], url_path=request.url.path)
    else:
        raise HTTPException(401, "Not authenticated")
    if not user or user.get("role") != "admin":
        raise HTTPException(403, "Admin only")
    return user


@router.get("/admin/public-submissions")
async def admin_list_public(admin_user: dict = Depends(_require_admin), bucket: str = "pending"):
    from core.db import db
    filt: dict = {}
    # Every silo except "deleted" hides soft-deleted rows so admins don't
    # see the same lead twice. We use `deleted_at` as the soft-delete
    # marker — leaving the document in-place preserves audit history
    # (created_at, seller consent IP, license disk data, prior
    # deliveries) if we ever need to restore or investigate a lead.
    exclude_deleted = {"$or": [{"deleted_at": None}, {"deleted_at": {"$exists": False}}]}
    if bucket == "pending":
        filt["status"] = "pending"
        filt.update(exclude_deleted)
    elif bucket == "priced":
        # PRICED silo = priced AND NOT YET delivered on any channel. Once
        # delivered, the lead moves to the "delivered" silo (per product
        # spec). Re-pricing clears the delivery timestamps and drops the
        # lead back here for a fresh delivery.
        filt["status"] = "priced"
        filt["delivered_email_at"] = None
        filt["delivered_whatsapp_at"] = None
        filt.update(exclude_deleted)
    elif bucket == "delivered":
        # Match submissions delivered via ANY channel (email OR whatsapp).
        # Delivered leads are protected from deletion so this silo always
        # reflects the actual delivery ledger. We still filter out any
        # soft-deleted rows defensively in case a future migration ever
        # allows deleting a delivered lead.
        filt["$and"] = [
            exclude_deleted,
            {"$or": [
                {"delivered_email_at": {"$ne": None}},
                {"delivered_whatsapp_at": {"$ne": None}},
            ]},
        ]
    elif bucket == "deleted":
        # Soft-deleted archive. Sort by deletion time (most-recently
        # deleted first) so admins can quickly restore a mistake.
        filt["deleted_at"] = {"$ne": None}
        cursor = db.public_submissions.find(filt, {"_id": 0}).sort("deleted_at", -1)
        subs = await cursor.to_list(500)
        return {"submissions": subs, "count": len(subs)}
    elif bucket == "all":
        pass
    else:
        raise HTTPException(400, f"Unknown bucket: {bucket}")
    cursor = db.public_submissions.find(filt, {"_id": 0}).sort("created_at", -1)
    subs = await cursor.to_list(500)
    return {"submissions": subs, "count": len(subs)}


@router.get("/admin/public-submissions/{sub_id}")
async def admin_get_public(sub_id: str, admin_user: dict = Depends(_require_admin)):
    from core.db import db
    sub = await db.public_submissions.find_one(
        {"$or": [{"id": sub_id}, {"reference": sub_id}]}, {"_id": 0}
    )
    if not sub:
        raise HTTPException(404, "Not found")
    return {"submission": sub}


@router.post("/admin/public-submissions/{sub_id}/price")
async def admin_price_public(sub_id: str, payload: PriceIn, admin_user: dict = Depends(_require_admin)):
    from core.db import db
    now = datetime.now(timezone.utc).isoformat()
    # RE-pricing an already-delivered lead resets it back to a fresh
    # "priced" state so the admin can deliver again. This is what moves
    # the lead OUT of the delivered silo back into priced.
    updates = {
        "price": payload.price,
        "price_notes": payload.price_notes,
        "priced_at": now,
        "status": "priced",
        # Wipe prior delivery state so the row goes back to the priced
        # silo and any prior canned message doesn't stick around with a
        # stale price inside it.
        "delivered_email_at": None,
        "delivered_whatsapp_at": None,
        "last_whatsapp_message": None,
        "last_email_subject": None,
        "last_email_body": None,
    }
    result = await db.public_submissions.update_one(
        {"$or": [{"id": sub_id}, {"reference": sub_id}]},
        {"$set": updates},
    )
    if result.matched_count == 0:
        raise HTTPException(404, "Not found")
    return {"status": "priced", "priced_at": now}


@router.delete("/admin/public-submissions/{sub_id}")
async def admin_delete_public(sub_id: str, admin_user: dict = Depends(_require_admin)):
    """Soft-delete a Pending or Priced public lead into the Deleted silo.

    Business rules:
      • Only Pending (`status="pending"`) and Priced-not-yet-delivered
        leads can be deleted. Delivered leads are LOCKED because the
        `delivered_*_at` timestamps are the source of truth for our
        seller-facing delivery ledger — silently deleting them would
        break audit / compliance.
      • Soft delete only — we set `deleted_at` + `deleted_by` on the
        existing document instead of `delete_one()`. This preserves
        seller consent info, license disk data, photos, and the whole
        state timeline for a future restore or investigation.

    Response mirrors the price/deliver endpoints for consistency.
    """
    from core.db import db
    sub = await db.public_submissions.find_one(
        {"$or": [{"id": sub_id}, {"reference": sub_id}]}, {"_id": 0}
    )
    if not sub:
        raise HTTPException(404, "Not found")
    if sub.get("deleted_at"):
        # Idempotent — already deleted.
        return {"status": "deleted", "deleted_at": sub["deleted_at"]}
    # Delivered leads are protected.
    if sub.get("delivered_email_at") or sub.get("delivered_whatsapp_at"):
        raise HTTPException(
            409,
            "Delivered leads cannot be deleted. If this was sent in error, "
            "reach out to support so the delivery ledger stays consistent.",
        )
    now = datetime.now(timezone.utc).isoformat()
    await db.public_submissions.update_one(
        {"$or": [{"id": sub_id}, {"reference": sub_id}]},
        {"$set": {
            "deleted_at": now,
            "deleted_by": admin_user.get("id"),
            "deleted_by_email": admin_user.get("email"),
        }},
    )
    return {"status": "deleted", "deleted_at": now}


@router.post("/admin/public-submissions/{sub_id}/restore")
async def admin_restore_public(sub_id: str, admin_user: dict = Depends(_require_admin)):
    """Restore a soft-deleted lead back to its previous silo (Pending or
    Priced). Clears the `deleted_*` markers. If the lead was priced
    before deletion its price + priced_at are preserved so it lands
    back in the Priced silo automatically."""
    from core.db import db
    sub = await db.public_submissions.find_one(
        {"$or": [{"id": sub_id}, {"reference": sub_id}]}, {"_id": 0}
    )
    if not sub:
        raise HTTPException(404, "Not found")
    if not sub.get("deleted_at"):
        return {"status": "not_deleted"}
    await db.public_submissions.update_one(
        {"$or": [{"id": sub_id}, {"reference": sub_id}]},
        {"$unset": {"deleted_at": "", "deleted_by": "", "deleted_by_email": ""}},
    )
    return {"status": "restored"}


@router.post("/admin/public-submissions/{sub_id}/market-values")
async def admin_public_market_values(sub_id: str, admin_user: dict = Depends(_require_admin)):
    """Fetch Kredo Trade + Retail values for a public submission.

    Reuses the dealer flow's `_resolve_kredo_identifiers` helper so we
    speak Kredo's ALL-CAPS + year-ranged vocabulary (e.g. `3 SERIES
    2019 ON` rather than the user's `3 Series`). Always returns 200
    with a status envelope — ingress rewrites 5xx responses to HTML so
    we can't rely on the client seeing the raw detail."""
    from core.db import db
    from services.kredo_client import get_kredo_client, KredoAPIError
    from routes.kredo import _resolve_kredo_identifiers, _parse_kredo_value

    sub = await db.public_submissions.find_one(
        {"$or": [{"id": sub_id}, {"reference": sub_id}]}, {"_id": 0}
    )
    if not sub:
        raise HTTPException(404, "Not found")

    v = sub.get("vehicle") or {}
    make = (v.get("make") or "").strip()
    model = (v.get("model") or "").strip()
    year = v.get("year_of_production") or v.get("year")
    mileage = int(v.get("mileage") or 0)

    if not (make and model and year):
        return {
            "market_values": {
                "status": "error",
                "error": "Missing make/model/year on the submission.",
                "fetched_at": datetime.now(timezone.utc).isoformat(),
            }
        }

    # Reshape the public submission into the flat shape the dealer
    # resolver expects.
    resolver_input = {
        "make_name": make,
        "model_name": model,
        "derivative_name": v.get("derivative") or "",
        "year_of_production": int(year),
    }

    now_iso = datetime.now(timezone.utc).isoformat()
    try:
        k_make, k_model, k_year, k_derivative = await _resolve_kredo_identifiers(resolver_input)
        raw = await get_kredo_client().value(
            make=k_make,
            model=k_model,
            year=k_year,
            derivative=k_derivative,
            mileage=mileage,
            condition="clean",
        )
        parsed = _parse_kredo_value(raw)
        market_values = {
            "status": "ok",
            "fetched_at": now_iso,
            "source": "kredo_vehicle_values",
            "input_mileage": mileage,
            "input_condition": "clean",
            "new_price_zar": parsed.get("new_price_zar"),
            "retail_price_zar": parsed.get("retail_price_zar"),
            "trade_price_zar": parsed.get("adjusted_trade_zar"),
            "adjusted_retail_zar": parsed.get("adjusted_retail_zar"),
            "adjusted_trade_zar": parsed.get("adjusted_trade_zar"),
            "market_price_zar": parsed.get("market_price_zar"),
            "mm_code": parsed.get("mm_code"),
            "resolved_make": k_make,
            "resolved_model": k_model,
            "resolved_year": k_year,
            "resolved_derivative": k_derivative,
        }
    except ValueError as e:
        # Vocabulary resolver couldn't map the vehicle → surface as a
        # friendly error the admin can read.
        market_values = {
            "status": "error",
            "error": f"Vehicle not in Kredo catalogue: {e}",
            "fetched_at": now_iso,
        }
    except KredoAPIError as e:
        logger.warning("admin_public_market_values: handled failure, continuing with: market_values = {'status': 'error', 'error': f'Kredo says: {", exc_info=True)
        market_values = {
            "status": "error",
            "error": f"Market guide error: {e}",
            "fetched_at": now_iso,
        }
    except Exception as e:  # pragma: no cover
        logger.warning("public market-values unexpected: %s", e)
        market_values = {
            "status": "error",
            "error": "Unexpected error contacting Kredo. Try again in a moment.",
            "fetched_at": now_iso,
        }

    await db.public_submissions.update_one(
        {"id": sub["id"]},
        {"$set": {"market_values": market_values}},
    )
    return {"market_values": market_values}


@router.post("/admin/public-submissions/{sub_id}/deliver")
async def admin_deliver_public(sub_id: str, payload: DeliverIn, admin_user: dict = Depends(_require_admin)):
    from core.db import db
    sub = await db.public_submissions.find_one(
        {"$or": [{"id": sub_id}, {"reference": sub_id}]}, {"_id": 0}
    )
    if not sub:
        raise HTTPException(404, "Not found")
    if sub.get("status") != "priced" or not sub.get("priced_at"):
        raise HTTPException(400, "Price the valuation before sending it.")

    now = datetime.now(timezone.utc).isoformat()
    updates: dict = {}

    # Build tokenised PDF URL used inside the WhatsApp text.
    token = _sign_pdf_token(sub["reference"], sub["priced_at"])
    backend = os.getenv("PUBLIC_BASE_URL", "").rstrip("/")
    pdf_url = f"{backend}/api/public/valuation/{sub['reference']}/pdf?t={token}"

    if "whatsapp" in payload.channels:
        # We only produce the wa.me link here — the admin's browser opens
        # it in a new tab so the admin's own WhatsApp session sends the
        # message. That keeps compliance simple and avoids a paid WA API
        # dependency (see Option A discussion).
        wa_body = payload.whatsapp_message.replace("{{pdf_url}}", pdf_url)
        updates["delivered_whatsapp_at"] = now
        updates["last_whatsapp_message"] = wa_body

    email_sent = None
    if "email" in payload.channels:
        # Actually send it (RTE-13: this used to record the email as delivered without sending anything).
        # Only a successful send is recorded as delivered; a failure is logged and reported to the admin.
        from html import escape as _html_escape
        from core.util import send_email
        subject = payload.email_subject or f"Your TradeAPP valuation for {sub['reference']}"
        body_text = (payload.email_body or "").replace("{{pdf_url}}", pdf_url)
        if pdf_url not in body_text:
            body_text += f"\n\nYour valuation: {pdf_url}"
        html_body = "<div style=\"font-family:Arial,Helvetica,sans-serif;font-size:14px\">" + \
            _html_escape(body_text).replace("\n", "<br/>") + "</div>"
        to_addr = (sub.get("seller") or {}).get("email")
        email_sent = bool(to_addr) and await send_email(to=to_addr, subject=subject, html=html_body)
        updates["last_email_subject"] = subject
        updates["last_email_body"] = payload.email_body
        if email_sent:
            updates["delivered_email_at"] = now
            updates["last_email_error"] = None
        else:
            updates["last_email_error"] = "No email address on the lead" if not to_addr else "Email could not be sent (see System Log)"
            logger.error("Public valuation %s: valuation email not sent (%s)", sub["reference"], updates["last_email_error"])

    if updates:
        await db.public_submissions.update_one(
            {"id": sub["id"]}, {"$set": updates}
        )

    return {
        "email_sent": email_sent,
        "email_error": updates.get("last_email_error"),
        "delivered": bool(updates.get("delivered_whatsapp_at") or updates.get("delivered_email_at")),
        "pdf_url": pdf_url,
        "wa_number": sub["seller"]["phone"].lstrip("+"),
        "email": sub["seller"]["email"],
        "whatsapp_message": (payload.whatsapp_message.replace("{{pdf_url}}", pdf_url)
                              if "whatsapp" in payload.channels else None),
    }


# -----------------------------------------------------------------------------
# TTL index bootstrap — runs once at import
# -----------------------------------------------------------------------------
_INDEX_READY = False


async def _ensure_indexes(db):
    global _INDEX_READY
    if _INDEX_READY:
        return
    try:
        await db.public_valuation_ratelimit.create_index(
            "at", expireAfterSeconds=60 * 60 * 25
        )
        await db.public_valuation_ocr_ratelimit.create_index(
            "at", expireAfterSeconds=60 * 60 * 25
        )
        await db.public_submissions.create_index("reference", unique=True)
        await db.public_submissions.create_index("status")
        await db.public_submissions.create_index("created_at")
        _INDEX_READY = True
    except Exception as e:
        logger.warning("public_valuation index setup failed: %s", e)
