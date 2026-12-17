from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi import FastAPI, APIRouter, HTTPException
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, GZipMiddleware
import asyncpg
import docstore
from docstore import AsyncIOMotorClient  # PostgreSQL behind the Motor API (was MongoDB)
import governance
import pdf_safety  # noqa: F401  (every PDF paragraph tolerates stray markup characters)
import trash
import os
import asyncio
import json
import logging
import re
from pathlib import Path
from pydantic import BaseModel
from typing import Optional, Literal
from datetime import datetime, timezone

from llm_compat import UserMessage  # OpenAI / Google Gemini, your own keys

# ---- Service-layer imports ----
# These live in the top-of-file imports (rather than mid-file, near the
# route groups that use them) because `allocate_unique_code` and
# `validate_sa_id` are also called from auth/registration flows that
# run BEFORE the extracted Kredo route module is loaded.
from services.kredo_client import get_kredo_client, KredoAPIError  # noqa: E402
from services.sa_id import validate_sa_id  # noqa: E402
from services.referral import allocate_unique_code  # noqa: E402
from core.config import (ROOT_DIR, DATABASE_URL, DB_NAME, JWT_SECRET, JWT_EXPIRES_IN, ADMIN_EMAIL, ADMIN_PASSWORD, logger, ARCHIVE_AFTER_DAYS, REWARD_POINT_LABEL, REWARD_POINTS_PER_VOUCHER, REWARD_VOUCHER_VALUE_ZAR, REWARD_VOUCHER_PROVIDER, KREDO_SPECS_PATH)  # noqa: F401  (re-exported)
from core.db import client, db  # noqa: F401
from core.util import (send_email, now_utc, parse_iso, _read_kredo_specs, TickerEntry)  # noqa: F401


# The API's own documentation maps every endpoint and field, so production doesn't publish it (SEC-07).
from core.config import IS_PRODUCTION  # noqa: E402
_API_DOCS = {"openapi_url": "/api/openapi.json", "docs_url": "/api/docs", "redoc_url": "/api/redoc"}
app = FastAPI(**({name: None for name in _API_DOCS} if IS_PRODUCTION else _API_DOCS))
api_router = APIRouter(prefix="/api")


def _busy(request, exc):
    """The database is busy (#105): no connection came free, a lock wait or a statement ran past its limit. A 503 the
    app can retry, never a hang or a 500. The statement and lock limits roll their transaction back."""
    logger.warning("database busy on %s %s: %s", request.method, request.url.path, type(exc).__name__)
    return JSONResponse(status_code=503, headers={"Retry-After": "5"},
                        content={"detail": "The system is busy right now. Please try again in a moment."})


for _exc in (docstore.PoolTimeout, asyncpg.exceptions.QueryCanceledError, asyncpg.exceptions.LockNotAvailableError):
    app.add_exception_handler(_exc, _busy)


@app.exception_handler(RequestValidationError)
async def _invalid_request(request, exc):
    """422 with what was wrong and where, without the submitted values: they may be secrets, and NaN or Infinity
    can't be written as JSON (the default handler then failed with a 500)."""
    return JSONResponse(status_code=422, content={"detail": [{k: e[k] for k in ("type", "loc", "msg") if k in e}
                                                             for e in exc.errors()]})


# ============ TradeAPP Rewards helpers ============
# Ledger-based points system. Every point delta (award or spend) is an event
# in `reward_ledger` so we always have a full audit trail. The balance is the
# net sum, computed on read (cheap for typical dealer volumes).


# ============ Models ============
# The registration/dealership request schemas were extracted 2026-08-09
# to `backend/models/registration.py`. Re-imported here so every downstream
# reference in `server.py` (route handlers, docstrings, etc.) keeps working
# without touching a single call-site. All other Pydantic models still live
# inline further down in this file — they'll migrate as their surrounding
# route groups are peeled off in later phases.
from models.registration import (
    DealerInfo,
    CompanyInfo,
    RegisterRequest,
    AdminInviteUserRequest,
    DealershipUpdate,
    DealershipCreate,
)


# ============ Auth routes ============
# Route handlers extracted 2026-08-09 → /app/backend/routes/auth.py.
# Includes: register, login, forgot-password, reset-password,
# /auth/me (GET + PATCH), and /referral/lookup.


# ---------------------------------------------------------------------------
# Live Submissions Ticker (dealer-home, web-only)
# ---------------------------------------------------------------------------
# Cross-dealer "just now" feed for the scrolling strip on the dealer home
# screen. Merges newest entries from `db.submissions` (dealer-authored
# trade / cover submissions) and `db.public_submissions` (public
# valuation requests) into a single privacy-safe stream.
#
# Privacy audit: first name + dealership name + year/make/model only.
# No VIN, no plate, no prices, no contact details. Public submissions
# are anonymised to "Someone" / "" so the private seller's identity
# never leaks.


# ============ Deal Tracking ============
# The submitting dealer records the outcome of the deal on the vehicle in
# TWO stages once they've received TradeAPP's Cover + any Pricing Agent
# covers:
#   Stage 1 (purchase)  — Did they do the deal? If yes, at what price?
#   Stage 2 (sale)      — Have they sold the car? If yes, recon spend +
#                          sale price. There is no profit figure or profit
#                          PDF: dealers no longer record a buy-in (#819, #833).
#
# Visibility rules:
#   • Dealer users in the SAME dealership as the submission can edit.
#   • Admin can read (for internal reporting) but never edits.
#   • Pricing agents in the Give Cover network MUST NEVER see any of
#     this data — enforced in `_sanitise_sub_for_pricing_agent`.


# ============ Home advertising slots ============
# Routes extracted 2026-08-09 → /app/backend/routes/ads.py.
# The router is included into `api_router` at the bottom of this
# file (search for `include_router(ads_router)`).


# ============ TradeAPP Rewards ============
# Route handlers extracted 2026-08-09 → /app/backend/routes/rewards.py.
# The ledger helpers (get_user_reward_balance, spend_points,
# refund_points, award_reward_point_for_submission) and REWARD_*
# constants remain here because they are still called by other
# non-rewards code paths in this module.


# ============ Health ============
# ============ Kredo (Vehicle Values) ============
# Route handlers extracted 2026-08-09 → /app/backend/routes/kredo.py.
# The service-layer imports (`get_kredo_client`, `KredoAPIError`,
# `validate_sa_id`, `allocate_unique_code`) moved to the top of this
# file because they are also used by the auth/register flows above.


# ============ Cover Offers (Pricing Agents) ============
# Route handlers extracted 2026-08-09 → /app/backend/routes/cover.py.
# `_sanitise_sub_for_pricing_agent` and
# `require_pricing_agent` are re-imported at the bottom of this
# file (see `include_router` block) because `_sanitise_sub_for_pricing_agent`
# is still called from the submission-view code above.


# ============ Extracted route modules ============
# Late-imported so `server.py` has finished defining `db`, auth deps,
# `parse_iso` and other shared runtime state before each route module
# reaches for them. See `/app/backend/routes/` for the split modules.
from core.storage import (  # noqa: E402,F401  (re-exported for `from server import`)
    _looks_like_base64_image, _valid_front_photo, store_image,
    store_photos,
)
from core.auth import (  # noqa: E402,F401  (re-exported for `from server import`)
    _resolve_user_from_token, get_current_user, get_user_flexible, hash_password, is_cover_agent,
    is_manager, require_admin, sign_token, verify_password,
)
from core.notifications import (  # noqa: E402,F401  (re-exported for `from server import`)
    filter_recipients_by_pref, send_push, send_push_gated,
)
from core.report_catalog import (  # noqa: E402,F401  (re-exported for `from server import`)
    _mock_report_data, _RESULT_META_KEYS, REPORT_CATALOG, vendor_result_has_data,
)
from core.deals import (  # noqa: E402,F401  (re-exported for `from server import`)
    _enrich_submissions_with_covers, _sanitise_deal_int,
    auto_expire_pending_deal_outcomes, compute_bucket,
)
from core.rewards import (  # noqa: E402,F401  (re-exported for `from server import`)
    get_user_reward_balance, refund_points, spend_points,
)
from core.licence_disc_parser import (  # noqa: E402,F401  (re-exported for `from server import`)
    _parse_license_disk_string, LicenseDiskDecodeRequest,
)
from core.dealerships import (  # noqa: E402,F401  (re-exported for `from server import`)
    _can_access_submission, _ensure_dealership_for_user, _get_user_dealership_id, next_reference_number,
)
from core.pdf_support import (  # noqa: E402,F401  (re-exported for `from server import`)
    _compute_service_gap, _compute_valuation_pdf_etag, _fmt_zar, _MAKE_ICON_DIR, _normalise_make_key,
    _pdf_http, _PDF_HTTP_CLIENT, _prefetch_pdf_images, _resolve_make_icon_path, MAKE_ICON_WHITELIST,
    VALUATION_PDF_VERSION,
)
from core.startup import (  # noqa: E402,F401  (re-exported for `from server import`)
    _merge_legacy_password_hash, _report_configuration, _seed_and_migrate,
)
from pdf_valuation import _build_valuation_pdf  # noqa: E402  (ARCH-5: the valuation PDF package, one module per section)
from routes.stats import router as stats_router
from routes.changes import router as changes_router
from routes.admin_dealers import router as admin_dealers_router
from routes.licence_disc import router as licence_disc_router, decode_license_disk  # noqa: F401  (used above)
from routes.vehicles import router as vehicles_router
from routes.admin_submissions import router as admin_submissions_router
from routes.market_values import router as market_values_router
from routes.live_listings import router as live_listings_router
from routes.vehicle_reports import router as vehicle_reports_router
from routes.submission_pdfs import router as submission_pdfs_router
from routes.submission_ai import router as submission_ai_router
from routes.submission_edits import router as submission_edits_router
from routes.deal_log import router as deal_log_router
from routes.submission_condition import router as submission_condition_router
from routes.drafts import router as drafts_router
from routes.submissions import PHOTO_CACHE_CONTROL, router as submissions_router
from routes.account import router as account_router
from routes.app_info import router as app_info_router
from routes.trading_desk import router as trading_desk_router
from routes.ads import AD_CACHE_CONTROL, AD_IMAGE_PATH, router as ads_router
from routes.rewards import router as rewards_router
from routes.cartrust_reports import router as cartrust_reports_router
from routes.cartrust import router as cartrust_router
from routes.kredo_vin_history import router as kredo_vin_history_router
from routes.kredo import router as kredo_router, _ensure_market_values  # noqa: F401 — used by submissions code above
from routes.cover import (  # noqa: F401 — _sanitise_sub_for_pricing_agent used by submissions code above
    router as cover_router,
    _sanitise_sub_for_pricing_agent,
    require_pricing_agent,
)
from routes.auth import router as auth_router
from routes.mfa import router as mfa_router
from routes.passkeys import router as passkeys_router
from routes.public_valuation import router as public_valuation_router
from routes.suppliers import router as suppliers_router
from routes.stock import router as stock_router
from routes.admin_report_orders import router as admin_report_orders_router
from routes.vin_reports import router as vin_reports_router
from routes.partner_api import router as partner_api_router
from routes.admin_ai import router as admin_ai_router
api_router.include_router(stats_router)
api_router.include_router(changes_router)
api_router.include_router(admin_dealers_router)
from routes.dealer_groups import router as dealer_groups_router  # noqa: E402
api_router.include_router(dealer_groups_router)
from routes.regional_managers import router as regional_managers_router  # noqa: E402
api_router.include_router(regional_managers_router)
from routes.regional_cars import router as regional_cars_router  # noqa: E402
api_router.include_router(regional_cars_router)
api_router.include_router(licence_disc_router)
api_router.include_router(vehicles_router)
api_router.include_router(admin_submissions_router)
api_router.include_router(market_values_router)
api_router.include_router(live_listings_router)
api_router.include_router(vehicle_reports_router)
api_router.include_router(submission_pdfs_router)
api_router.include_router(submission_ai_router)
from routes.outside_dealers import router as outside_dealers_router  # noqa: E402
from routes.outside_guest import router as outside_guest_router  # noqa: E402
api_router.include_router(outside_dealers_router)
api_router.include_router(outside_guest_router)
api_router.include_router(submission_edits_router)
api_router.include_router(deal_log_router)
api_router.include_router(submission_condition_router)
api_router.include_router(drafts_router)
api_router.include_router(submissions_router)
api_router.include_router(account_router)
api_router.include_router(app_info_router)
api_router.include_router(trading_desk_router)
api_router.include_router(ads_router)
api_router.include_router(rewards_router)
api_router.include_router(kredo_router)
api_router.include_router(kredo_vin_history_router)
api_router.include_router(cartrust_router)
api_router.include_router(cartrust_reports_router)
api_router.include_router(cover_router)
from routes.saved_searches import router as saved_searches_router  # noqa: E402  (#211 step 4c)
api_router.include_router(saved_searches_router)
from routes.saved_cars import router as saved_cars_router  # noqa: E402  (#687)
api_router.include_router(saved_cars_router)
from routes.scan_links import router as scan_links_router  # noqa: E402  (#211 step 7)
api_router.include_router(scan_links_router)
from routes.share_links import router as share_links_router  # noqa: E402  (#1092)
api_router.include_router(share_links_router)
from routes.access_requests import router as access_requests_router  # noqa: E402  (#211 step 8)
api_router.include_router(access_requests_router)
from routes.onboarding import router as onboarding_router  # noqa: E402
api_router.include_router(onboarding_router)
from routes.support import router as support_router  # noqa: E402  (#211 step 8)
api_router.include_router(support_router)
from routes.client_errors import router as client_errors_router  # noqa: E402  (#290)
api_router.include_router(client_errors_router)
from routes.scan_events import router as scan_events_router  # noqa: E402  (#261)
api_router.include_router(scan_events_router)
api_router.include_router(auth_router)
api_router.include_router(mfa_router)
api_router.include_router(passkeys_router)
api_router.include_router(public_valuation_router)
api_router.include_router(suppliers_router)
api_router.include_router(stock_router)
api_router.include_router(vin_reports_router)
api_router.include_router(admin_report_orders_router)
api_router.include_router(partner_api_router)
api_router.include_router(admin_ai_router)
from routes.admin_rating import router as admin_rating_router  # noqa: E402  (#584: admin-only shadow trial)
api_router.include_router(admin_rating_router)


from routes.operations import router as operations_router, collector_loop, register_job
from core import ops_readiness  # noqa: E402
api_router.include_router(operations_router)
from routes import running_costs  # noqa: E402
api_router.include_router(running_costs.router)
from core.ops_inbound import inbound  # noqa: E402
from core import ops_telemetry  # noqa: E402
from routes.operations_insights import router as operations_insights_router  # noqa: E402
api_router.include_router(operations_insights_router)
from routes.operations_thresholds import router as operations_thresholds_router  # noqa: E402
api_router.include_router(operations_thresholds_router)
from routes.operations_remediation import router as operations_remediation_router  # noqa: E402
api_router.include_router(operations_remediation_router)
from routes.operations_status import router as operations_status_router  # noqa: E402
api_router.include_router(operations_status_router)
from core import backup_monitor  # noqa: E402
from routes.backup_noc import router as backup_router  # noqa: E402
api_router.include_router(backup_router)
ops_telemetry.install_outbound()  # the data flows view: every outbound call, by provider
app.include_router(api_router)
from routes.governance import router as governance_router  # noqa: E402
app.include_router(governance_router)
from routes.security_ops import router as security_ops_router  # noqa: E402
app.include_router(security_ops_router)
from routes.security_operators import router as security_operators_router  # noqa: E402
app.include_router(security_operators_router)
from routes.admin_staff import router as admin_staff_router  # noqa: E402
app.include_router(admin_staff_router)
from notifications.admin import router as notifications_admin_router  # noqa: E402  (#866; importing it registers the "notify.v1" sender)
app.include_router(notifications_admin_router)
from routes.admin_secrets import router as admin_secrets_router  # noqa: E402  (#1163: the secrets register, never a value)
app.include_router(admin_secrets_router)

# Request ids, actor attribution, request audit and logged 500s. Added before CORS so CORS stays outermost
# and even an error response carries the CORS headers the browser needs to read it.
# Threat detection runs inside the governance middleware (added first = inner), so it sees the request context.
from core.threat import ThreatMiddleware  # noqa: E402
# Build the exact method/path pairs once from the mounted console, without exempting an entire prefix.
app.add_middleware(
    ThreatMiddleware,
    db_getter=lambda: __import__("core.db", fromlist=["db"]).db,
    backup_routes=frozenset((method, api_router.prefix + route.path)
                            for route in backup_router.routes for method in route.methods),
)
app.add_middleware(governance.GovernanceMiddleware)
# Comma-separated allowlist from env (custom domains are added there, no code change). CORS and the web session
# cookie's CSRF check (SEC-11) use this one list.
CORS_ORIGINS = [o.strip() for o in os.environ.get(
    "CORS_ALLOWED_ORIGINS", "https://www.tradeapp.co.za,https://tradeapp.co.za").split(",") if o.strip()]
# SEC-11: the web app's session cookie becomes the Authorization header inside CORS, so governance and every route
# see an ordinary session (off unless WEB_SESSION_COOKIE is on; core/session_cookie.py).
from core.session_cookie import SessionCookieMiddleware  # noqa: E402
app.add_middleware(SessionCookieMiddleware, origins=CORS_ORIGINS)
app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    allow_origins=CORS_ORIGINS,
    # Only what the apps send (SEC-13). Accept and Content-Language are always allowed by browsers.
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
    # X-Dealership-Id: dealer groups. X-Session-Transport: the web app's cookie session (SEC-11). X-Turnstile-Token:
    # the anti-bot token the web app's sign-in forms send (#895).
    # X-Draft-Token: a dealer application draft's capability on a document upload (#728), kept out of the URL.
    # X-Reply-Token: a reply link's secret on a document added to an applicant's answer (#724), likewise.
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Dealership-Id", "X-Session-Transport",
                   "X-Session-Family", "X-Session-Reference", "X-Turnstile-Token", "X-TradeApp-Platform",
                   "X-Draft-Token", "X-Reply-Token"],
)
# Gzip at the origin (#558): Railway bills egress on what it sends the Cloudflare Worker. Placed here on purpose:
# - outside CORS and the session cookie, which reads the /api/auth/* JSON body, so both see plain bytes;
# - inside the @app.middleware layers below (no-store and security headers, admission, metrics): they re-send every
#   body as a stream, which would skip GZip's minimum size and drop Content-Length; their headers are kept as set;
# - inside the origin gate, so a refused request costs no compression.
# Level 5 keeps the single worker's CPU low; bodies of 128 KiB and over are compressed off the event loop. Starlette
# already skips images, zips, gzip, audio, video, event streams and anything carrying a Content-Encoding; PDFs
# (mostly compressed streams already) are skipped too.
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5,
                   exclude_content_types=DEFAULT_EXCLUDED_CONTENT_TYPES + ("application/pdf",))


# No cache may keep an API response: every `/api/*` response is stamped `private, no-store, max-age=0`, whoever
# asked and however they signed in. Deciding by the Authorization header missed the web session cookie (it becomes
# the header on an inner copy of the request, core/session_cookie.py), download-grant links (?token=) and public
# PDF links (?t=), whose responses are just as private (DS-06, 5 December 2026 audit). No API route is meant to be
# cached; a public exception would need its own reviewed rule here. The web app's static files are not under /api.
# A car's photo, or a person's shown with the car (#585).
_PHOTO_PATH = re.compile(r"/api/submissions/[^/]+/(people/[^/]+/)?photos/[0-9a-f]{16,64}")


@app.middleware("http")
async def _no_cache_for_authed_api(request, call_next):
    response = await call_next(request)
    path = request.url.path
    # The reviewed exceptions: a car photo (#546, #561 review) or an advertising image (#592) at its content-hashed path
    # may be kept by the viewer's own browser (`private`, never a shared cache) and is revalidated on every view
    # (`no-cache`: the server checks access, and for an ad that it still runs, each time and answers 304 without the
    # bytes). The licence disc photo is not excepted (the route sets none).
    kept = response.status_code in (200, 304) and (
        (_PHOTO_PATH.fullmatch(path) and response.headers.get("Cache-Control") == PHOTO_CACHE_CONTROL)
        or (AD_IMAGE_PATH.fullmatch(path) and response.headers.get("Cache-Control") == AD_CACHE_CONTROL))
    if path.startswith("/api/") and not kept:
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
    # Security headers on every response (SEC-06). The API serves JSON and PDFs, never pages, so JSON gets a
    # policy that allows nothing; PDFs keep the browser's viewer working.
    h = response.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("X-Frame-Options", "DENY")
    h.setdefault("Referrer-Policy", "no-referrer")
    h.setdefault("X-Robots-Tag", "noindex, nofollow, noarchive")  # nothing the API sends is for search engines (#436)
    if h.get("content-type", "").startswith("application/json"):
        h.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
    if IS_PRODUCTION:
        h.setdefault("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload")
    return response


MAX_REQUEST_BYTES = int(os.environ.get("MAX_REQUEST_BYTES", str(48 * 1024 * 1024)))  # a submission's photos fit well inside


class _BodyLimit:
    """Refuse a request body over MAX_REQUEST_BYTES before any of it is read (#162). The declared length decides:
    the HTTP server holds a sender to it, and a body sent without one (chunked) is refused, since nothing would
    bound it. Outside everything but the origin gate (which reads no body), so nothing inside ever buffers an
    oversized body. A 413 the app shows as it is."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            headers = dict(scope.get("headers") or [])
            declared = headers.get(b"content-length", b"")
            if declared.isdigit() and int(declared) > MAX_REQUEST_BYTES:
                return await self._refuse(send, 413, b"That request is too large. Please use smaller photos.")
            if not declared.isdigit() and b"chunked" in headers.get(b"transfer-encoding", b"").lower():
                return await self._refuse(send, 411, b"Send the request with a Content-Length.")
        await self.app(scope, receive, send)

    @staticmethod
    async def _refuse(send, status: int, detail: bytes):
        from core import edge_refusals
        edge_refusals.note("size_limit", status)  # outside the audit layer: counted, so it isn't silent (#280)
        body = b'{"detail":"' + detail + b'"}'
        await send({"type": "http.response.start", "status": status,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                                (b"connection", b"close")]})
        await send({"type": "http.response.body", "body": body})


_ADMISSION: dict = {}  # per event loop: the semaphore below
MAX_CONCURRENT_REQUESTS = int(os.environ.get("MAX_CONCURRENT_REQUESTS", "200"))
ADMISSION_WAIT = 5  # seconds


@app.middleware("http")
async def _admission(request, call_next):
    """At most MAX_CONCURRENT_REQUESTS API requests at once per server (#105): a burst beyond that waits up to 5 s,
    then gets a 503 to retry, instead of queueing without limit. Liveness and readiness are never held back."""
    path = request.url.path
    if not path.startswith("/api/") or path in ("/api/operations/live", "/api/operations/ready"):
        return await call_next(request)
    loop = asyncio.get_running_loop()
    sem = _ADMISSION.get(loop) or _ADMISSION.setdefault(loop, asyncio.Semaphore(MAX_CONCURRENT_REQUESTS))
    try:
        await asyncio.wait_for(sem.acquire(), ADMISSION_WAIT)
    except asyncio.TimeoutError:
        # NOT_ADMITTED: turned away before any handler ran, so nothing was stored (the app may send it again, #1023)
        return JSONResponse(status_code=503, headers={"Retry-After": "5"},
                            content={"detail": "The system is busy right now. Please try again in a moment.",
                                     "code": "NOT_ADMITTED"})
    try:
        return await call_next(request)
    finally:
        sem.release()


@app.middleware("http")
async def _operations_metrics(request, call_next):
    from time import monotonic, time
    start = monotonic()
    status = 500
    path = request.url.path
    workload = "readiness" if path == "/api/operations/ready" else "operations" if path.startswith("/api/operations/") else "api"
    token = ops_telemetry.db_workload.set(workload)
    from core.recovery_status import media_request
    media_token = media_request.set(request.method == "GET" and workload == "api")
    try:
        response = await call_next(request)
        status = response.status_code
        return response
    finally:
        ops_telemetry.db_workload.reset(token)
        media_request.reset(media_token)
        if path.startswith("/api/") and not path.startswith("/api/operations/"):
            route = request.scope.get("route")
            template = getattr(route, "path", "")
            if template and not template.startswith("/api/"):
                template = "/api" + template  # the api router's routes carry their path without the mount prefix
            # Only registered route templates, never user-supplied URLs or identifiers.
            module = template.split("/")[2] if template.startswith("/api/") else "other"
            elapsed = (monotonic() - start) * 1000
            now = time()
            ops_telemetry.modules.add(module, status, elapsed, now)
            ops_telemetry.endpoints.add(f"{request.method} {template or '(unmatched)'}", status, elapsed, now)
            inbound.record(request, template, CORS_ORIGINS, status, elapsed, now)


# ============ Startup seed ============
# Background tasks started at boot. Held here so they aren't garbage-collected mid-run, and cancelled on shutdown.
_BACKGROUND_TASKS: set = set()


app.add_middleware(_BodyLimit)  # before body-consuming middleware; inside the origin gate

# Origin credentials are checked before CORS, admission, body reads and logging.
# Parse at import time so invalid enforce configuration fails before serving.
from core.origin_guard import OriginGuardMiddleware, OriginGuardSettings  # noqa: E402
from core import standby  # noqa: E402
READ_STANDBY = standby.enabled()
if READ_STANDBY:
    app.add_middleware(standby.ReadGate)
app.add_middleware(OriginGuardMiddleware, settings=OriginGuardSettings.from_env())


@app.on_event("startup")
async def seed_data():
    from core.keyrings import validate_keys
    validate_keys()  # fail before any background work, database access or traffic
    from core import scale_store
    from core.capacity import validate_capacity
    capacity = validate_capacity()
    if not await scale_store.available():
        raise RuntimeError("Shared coordination unavailable at startup")
    if READ_STANDBY:
        from core.config import MFA_TEST_OFF
        if not IS_PRODUCTION or not db._runtime_only or MFA_TEST_OFF or os.getenv("AUDIT_GUARD_REQUIRED") != "true":
            raise RuntimeError("Read standby needs restricted runtime mode, strong authentication and audit guards")
    # Audit trail and system log first, so everything startup does is recorded.
    governance._system_actor.set("startup")
    _BACKGROUND_TASKS.update(await governance.start(db))
    from core import kill_switches
    await kill_switches.load(db)  # an operator's kill switches before any traffic (#96)
    if READ_STANDBY:
        # Keep authentication, access logging and the audit writer. Never take ownership
        # of primary migrations, scheduled jobs, sweeps, deliveries or the collector.
        ops_readiness.STATE["started"] = True
        return
    for _task in governance._tasks:  # the trail's own workers are jobs like any other: a stopped one shows (#288)
        register_job(_task.get_name().replace("-", "_"), _task)
    if capacity["api_processes"] > 1:
        _BACKGROUND_TASKS.add(asyncio.create_task(kill_switches.refresh(db), name="refresh-switches"))
    if capacity["schedules"] == "replica":
        # Start replicas only after the owner has finished seeding. Serve the same guarded API,
        # without duplicating commercial jobs, report purchases, sweeps or the operations collector.
        from unique_indexes import ensure_unique_indexes
        if await ensure_unique_indexes(db):
            raise RuntimeError("Missing required unique indexes on API replica")
        _report_configuration()
        ops_readiness.STATE["started"] = True
        return
    if scale_store.enabled():
        _BACKGROUND_TASKS.add(asyncio.create_task(scale_store.heartbeat("schedules"), name="schedules-heartbeat"))
    from core import audit_integrity
    audit_integrity.start(db, _BACKGROUND_TASKS)  # seals every minute, verifies daily (#284)
    from core import log_scans
    log_scans.start(db, _BACKGROUND_TASKS)  # scans the trail and the system log every five minutes (#293)
    from core import audit_reports
    audit_reports.start(db, _BACKGROUND_TASKS)  # Monday's summary of the week to the admins (#292)
    trash_task = asyncio.create_task(trash.retention_loop(db), name="trash-retention")
    _BACKGROUND_TASKS.add(trash_task)
    register_job("trash_retention", trash_task)
    try:  # the AI configuration a production deployment must have (services/ai_settings.check_deployment)
        from services import ai_settings as _ai_settings
        if (problem := await _ai_settings.check_deployment()):
            logger.error("AI configuration: %s", problem)
    except Exception:
        logger.warning("AI configuration could not be checked at startup")
    # Ensure Playwright chromium browser is installed for the JLR OSH scraper.
    # This runs as a background task so it never blocks startup — if the
    # browser is already present the check is instant, otherwise the
    # download completes before the first dealer orders a Land Rover report.
    try:
        from services.playwright_bootstrap import ensure_playwright_chromium
        _BACKGROUND_TASKS.add(asyncio.create_task(ensure_playwright_chromium()))
    except Exception:
        logger.exception("Could not schedule Playwright chromium bootstrap")

    # Every uniqueness rule records and points depend on (one cover per agent per car, one order per id, ...).
    # Required: without them duplicates become possible, so the server does not start serving (R32-7).
    from unique_indexes import ensure_unique_indexes
    failed = await ensure_unique_indexes(db)
    if failed:
        raise RuntimeError(
            "Refusing to start: required unique indexes could not be built: " + ", ".join(failed)
            + ". Remove the duplicates (scripts/find_duplicates.py, scripts/fix_duplicate_references.py) and restart."
        )
    # Sort and date-range indexes (query_indexes.py): built in the background without blocking writes, only when
    # missing, by one instance at a time. Speed only, so start-up doesn't wait for them.
    from query_indexes import ensure_query_indexes

    async def _query_indexes():
        try:
            await ensure_query_indexes(db)
        except Exception:
            logger.exception("Query indexes not built this start-up (results unchanged, only slower); retried next start")
    _BACKGROUND_TASKS.add(asyncio.create_task(_query_indexes(), name="query-indexes"))

    async def _raw_only_backfill():  # #549: once per table, rows written before raw_only existed; speed only
        try:
            from docstore import backfill_raw_only
            n = await backfill_raw_only(db)
            if n:
                logger.info("raw_only set on %d existing rows", n)
        except Exception:
            logger.exception("raw_only backfill stopped (reads unchanged, only slower); resumed next start")
    _BACKGROUND_TASKS.add(asyncio.create_task(_raw_only_backfill(), name="raw-only-backfill"))

    async def _list_until_backfill():  # #556: cars written before list_until existed, in small batches; speed only
        try:
            from core.deals import backfill_list_until
            n = await backfill_list_until()
            if n:
                logger.info("list_until set on %d existing cars", n)
        except Exception:
            logger.exception("list_until backfill stopped (My submissions unchanged, only reads more); resumed next start")
    _BACKGROUND_TASKS.add(asyncio.create_task(_list_until_backfill(), name="list-until-backfill"))
    # Durable notices to dealers (core/notify_outbox.py, #231): delivered here, written with the change they report.
    from core import notify_outbox
    if notify_outbox.embedded():
        outbox_task = asyncio.create_task(notify_outbox.run_forever(), name="notify-outbox")
        _BACKGROUND_TASKS.add(outbox_task)
        register_job("notify_outbox", outbox_task)
    from routes.access_requests import purge_loop as _access_request_purge  # stored requests' retention (#241)
    purge_task = asyncio.create_task(_access_request_purge(), name="access-request-retention")
    _BACKGROUND_TASKS.add(purge_task)
    register_job("access_request_retention", purge_task)
    from routes.vehicles import preview_purge_loop  # staged catalogue files past their 30 minutes (#542)
    preview_task = asyncio.create_task(preview_purge_loop(), name="catalogue-preview-retention")
    _BACKGROUND_TASKS.add(preview_task)
    register_job("catalogue_preview_retention", preview_task)
    from services import market_listings  # the vehicle market database: fresh reads stored, open cars re-checked (#345)
    register_job(market_listings.JOB, market_listings.start(_BACKGROUND_TASKS))
    from routes import cartrust_reports as _cartrust_reports  # the weekly check of stored ownership reports (#572)
    _cartrust_reports.start_report_check(_BACKGROUND_TASKS)  # registered by job_loop.start
    from routes import report_ai as _report_ai  # an ownership report's tyre estimate and recall check (#633)
    _report_ai.start(_BACKGROUND_TASKS)  # registered by job_loop.start
    from routes import cartrust_reorder as _cartrust_reorder  # the checks of reports held without owners (#1114)
    _cartrust_reorder.start(_BACKGROUND_TASKS)  # registered by job_loop.start

    _report_configuration()

    # Seeding and migrations run under a database lock: when several servers start together only one runs
    # them at a time, and the others then find the work already done (every step below is idempotent).
    pool = await client._pool.get()
    async with pool.acquire() as lock_conn:
        await lock_conn.execute("SET lock_timeout = 0")  # waits for another server's start-up, however long (#105)
        await lock_conn.execute("SELECT pg_advisory_lock(hashtext('tradeapp-startup'))")
        try:
            await _seed_and_migrate()
        finally:
            await lock_conn.execute("SELECT pg_advisory_unlock(hashtext('tradeapp-startup'))")
    _BACKGROUND_TASKS.add(asyncio.create_task(collector_loop(), name="operations-collector"))
    if backup_monitor.enabled():
        _BACKGROUND_TASKS.add(asyncio.create_task(backup_monitor.loop(), name="backup-collector"))
    running_costs.store.start(_BACKGROUND_TASKS)
    ops_readiness.STATE["started"] = True  # last: /api/operations/ready reports ready from here on


@app.on_event("shutdown")
async def shutdown_db_client():
    ops_readiness.STATE["draining"] = True  # first: the load balancer stops sending traffic here
    await running_costs.tokens.flush()
    await governance.flush()
    from routes import scan_events
    await scan_events.stop_writer()  # #261: queued decode events written (briefly), then the writer stopped
    for task in _BACKGROUND_TASKS:
        task.cancel()
    await asyncio.gather(*_BACKGROUND_TASKS, return_exceptions=True)
    from core import media_execution, scale_store
    from services import home_rollups, live_listings_net, market_listings
    await home_rollups.close()
    await market_listings.shutdown()  # stores under way cancelled and joined: each advert rolls back whole (#345)
    await live_listings_net.aclose()
    await media_execution.shutdown()
    await scale_store.close()
    await client._pool.close()


if os.environ.get("BILLING_ENABLED", "").strip().lower() == "true":  # billing on Lago (#862): routes and the sync loop
    from billing import install as _billing  # noqa: E402
    _billing(app, _BACKGROUND_TASKS)


# ============ Web app ============
# Serves the Expo web export (mobile/dist, built by `npm run build:web`) on the same origin as
# /api, so the site and its API share one domain. Registered last, so every
# API route wins; unknown non-API paths fall back to index.html (client-side routing).
_WEB_DIST = Path(os.environ.get("WEB_DIST_DIR") or (ROOT_DIR.parent / "mobile" / "dist")).resolve()
if (_WEB_DIST / "index.html").is_file():
    from pathlib import PurePosixPath
    from fastapi.responses import FileResponse

    @app.get("/{full_path:path}", include_in_schema=False)
    async def _serve_web_app(full_path: str):
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(404, "Not Found")
        # Refuse anything that could become an absolute, drive or UNC path BEFORE touching the
        # filesystem: on Windows `dist / "//host/share"` is the remote share itself, and resolve()
        # would open an SMB connection (leaking the service account's NTLM hash).
        if "\\" in full_path or ":" in full_path or full_path.startswith("/") or PurePosixPath(full_path).is_absolute():
            raise HTTPException(404, "Not Found")
        target = (_WEB_DIST / full_path).resolve()
        if full_path and target.is_file() and _WEB_DIST in target.parents:  # no ../ escapes
            return FileResponse(target)
        return FileResponse(_WEB_DIST / "index.html", headers={"Cache-Control": "no-cache"})

