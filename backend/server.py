from fastapi import FastAPI, APIRouter, HTTPException
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from docstore import AsyncIOMotorClient  # PostgreSQL behind the Motor API (was MongoDB)
import governance
import pdf_safety  # noqa: F401  (every PDF paragraph tolerates stray markup characters)
import trash
import os
import asyncio
import json
import logging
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

ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

# Phase 4.4 (2026-10-06): mirror the mobile `.web-build-env` sidecar
# pattern for CORS. If `CORS_ALLOWED_ORIGINS` is missing from the env
# (e.g. a pod init clobbered `/app/backend/.env`), fall back to the
# comma-separated list stored in `/app/backend/.cors-origins`. The
# CORSMiddleware (added at the bottom of this file) still reads from
# `os.environ["CORS_ALLOWED_ORIGINS"]`, so we only need to re-populate
# that variable here.
if not os.environ.get("CORS_ALLOWED_ORIGINS"):
    _cors_sidecar = ROOT_DIR / ".cors-origins"
    if _cors_sidecar.exists():
        _sidecar_value = _cors_sidecar.read_text().strip()
        if _sidecar_value:
            os.environ["CORS_ALLOWED_ORIGINS"] = _sidecar_value

DATABASE_URL = os.environ['DATABASE_URL']  # postgresql://...
DB_NAME = os.environ['DB_NAME']
# JWT signing secret MUST come from the environment — no fallback,
# because a predictable "dev_secret" default in production would
# undermine every session token. Local dev provides this via backend/.env.
JWT_SECRET = os.environ.get('JWT_SECRET')
if not JWT_SECRET:
    raise RuntimeError(
        "JWT_SECRET environment variable is required. Set a long random "
        "string in backend/.env (dev) or the deployment env panel (prod)."
    )
JWT_EXPIRES_IN = int(os.environ.get('JWT_EXPIRES_IN', '604800'))
ADMIN_EMAIL = os.environ.get('ADMIN_EMAIL', 'admin@tradeapp.co.za')
# The initial admin password MUST be provided via the environment. We do
# NOT fall back to a hardcoded default so production boots fail-fast if
# the operator forgets to set it (vs silently seeding a well-known
# admin credential). Local dev provides this via backend/.env.
ADMIN_PASSWORD = os.environ.get('ADMIN_PASSWORD')
if not ADMIN_PASSWORD:
    raise RuntimeError(
        "ADMIN_PASSWORD environment variable is required. Set it in "
        "backend/.env (dev) or the deployment env panel (prod) before starting the API."
    )


# ============ Cloudinary (image hosting) ============
# Photos are uploaded to Cloudinary server-side; MongoDB stores only the
# returned secure HTTPS URL. Legacy base64 photos from prior submissions are
# left untouched (Option B) — the helper is a no-op for anything that is
# already an https URL.
import cloudinary
import cloudinary.uploader

CLOUDINARY_CLOUD_NAME = os.environ.get("CLOUDINARY_CLOUD_NAME", "")
CLOUDINARY_API_KEY = os.environ.get("CLOUDINARY_API_KEY", "")
CLOUDINARY_API_SECRET = os.environ.get("CLOUDINARY_API_SECRET", "")
CLOUDINARY_ENABLED = bool(
    CLOUDINARY_CLOUD_NAME and CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET
)
if CLOUDINARY_ENABLED:
    cloudinary.config(
        cloud_name=CLOUDINARY_CLOUD_NAME,
        api_key=CLOUDINARY_API_KEY,
        api_secret=CLOUDINARY_API_SECRET,
        secure=True,
    )


async def send_email(
    *,
    to: str,
    subject: str,
    html: str,
    from_name: Optional[str] = None,
) -> bool:
    """Fire-and-forget email dispatch via Resend (your own account; see
    email_direct.py). Attachments are not supported — pass a PDF link in the
    HTML body instead. Returns True on 2xx, False otherwise.
    """
    # Name kept for its call sites; it now sends through your own Resend account (email_direct.py).
    from email_direct import resend_configured, send_via_resend
    if not resend_configured():
        logging.getLogger(__name__).warning("RESEND_API_KEY / EMAIL_FROM_ADDRESS not set — skipping email to %s", to)
        return False
    return await send_via_resend(
        to=to, subject=subject, html=html,
        from_name=(from_name or os.environ.get("EMAIL_FROM_NAME") or "TradeAPP").strip(),
    )


client = AsyncIOMotorClient(DATABASE_URL)
db = client[DB_NAME]

app = FastAPI(
    openapi_url="/api/openapi.json",
    docs_url="/api/docs",
    redoc_url="/api/redoc",
)
api_router = APIRouter(prefix="/api")

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(name)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)


# ============ Helpers ============
# How many days after a submission is CREATED before it archives (moves
# to read-only history + PDF gets a red "SUBMISSION EXPIRED" banner).
# The clock runs from `created_at` (raw submission date) not `priced_at`,
# so a dealer always has the same predictable window to record an
# outcome regardless of how quickly TradeAPP priced the car.
ARCHIVE_AFTER_DAYS = 30
BILLING_FEE_ZAR = 50.0
# The fee terms changed on this date (R50 incl. VAT on every submission, no 24-hour waiver). An acceptance
# recorded before it was of the old terms, so the dealer is asked to accept the current ones again.
AGREEMENT_TERMS_FROM = "2026-11-30T00:00:00+00:00"


def agreement_is_current(accepted_at) -> bool:
    return bool(accepted_at) and str(accepted_at) >= AGREEMENT_TERMS_FROM

# ============ TradeAPP Rewards ============
# 1 point per submission that becomes billable. 50 points redeems for a
# R500 Takealot voucher. Points are per USER (not per dealership).
REWARD_POINT_LABEL = "TradeAPP Rewards"
REWARD_POINTS_PER_VOUCHER = 50
REWARD_VOUCHER_VALUE_ZAR = 500
REWARD_VOUCHER_PROVIDER = "Takealot"


def now_utc() -> str:
    return datetime.now(timezone.utc).isoformat()


def parse_iso(ts: Optional[str]) -> Optional[datetime]:
    if not ts:
        return None
    try:
        dt = datetime.fromisoformat(ts)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except (TypeError, ValueError):  # not an ISO timestamp
        return None


def is_billable(sub: dict) -> bool:
    """Every submission is billable at the flat R50 fee.

    Aug 2026: dropped the 24h SLA waiver — dealers pay R50 as soon as
    they submit a vehicle, whether TradeAPP prices it inside the SLA
    window, outside it, or not at all. Retracted submissions are the
    only carve-out (usage debits are excluded from wallet recompute
    via the `retracted` filter in `routes/billing.py`).
    """
    if not sub:
        return False
    if sub.get("retracted"):
        return False
    return True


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


# The Kredo vehicle catalogue shipped with the backend, gzip-compressed (ARCH-12: 8.5 MB as plain JSON; the raw
# 22 MB vendor workbook it is generated from now lives in data/, outside the deployed backend).
KREDO_SPECS_PATH = ROOT_DIR / "vehicle_specs_kredo.json.gz"


def _read_kredo_specs() -> list:
    import gzip
    with gzip.open(KREDO_SPECS_PATH, "rt", encoding="utf-8") as f:
        return json.load(f)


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

class TickerEntry(BaseModel):
    id: str
    first_name: str
    dealership_name: str
    year: int
    make: str
    model: str
    derivative: str = ""
    action: Literal["cover", "trade", "evaluation"]
    created_at: str  # ISO 8601


# ============ Deal Tracking & Profit Analysis ============
# The submitting dealer records the outcome of the deal on the vehicle in
# TWO stages once they've received TradeAPP's Cover + any Pricing Agent
# covers:
#   Stage 1 (purchase)  — Did they do the deal? If yes, at what price?
#   Stage 2 (sale)      — Have they sold the car? If yes, recon spend +
#                          sale price. From these we compute a live P&L
#                          which can be downloaded as a PDF.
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
# `COVER_OFFER_COST_ZAR`, `_sanitise_sub_for_pricing_agent` and
# `require_pricing_agent` are re-imported at the bottom of this
# file (see `include_router` block) because `_sanitise_sub_for_pricing_agent`
# is still called from the submission-view code above.


# ============ Extracted route modules ============
# Late-imported so `server.py` has finished defining `db`, auth deps,
# `parse_iso` and other shared runtime state before each route module
# reaches for them. See `/app/backend/routes/` for the split modules.
from core.storage import (  # noqa: E402,F401  (re-exported for `from server import`)
    _looks_like_base64_image, _valid_front_photo, upload_image_to_cloudinary,
    upload_pdf_bytes_to_cloudinary, upload_photos_dict_to_cloudinary,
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
    _compute_deal_profit, _enrich_submissions_with_covers, _sanitise_deal_int,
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
from routes.admin_dealers import router as admin_dealers_router
from routes.licence_disc import router as licence_disc_router, decode_license_disk  # noqa: F401  (used above)
from routes.vehicles import router as vehicles_router
from routes.admin_submissions import router as admin_submissions_router
from routes.billing_overview import router as billing_overview_router
from routes.market_values import router as market_values_router
from routes.vehicle_reports import router as vehicle_reports_router
from routes.submission_pdfs import router as submission_pdfs_router
from routes.submission_ai import router as submission_ai_router
from routes.submission_edits import router as submission_edits_router
from routes.drafts import router as drafts_router
from routes.submissions import router as submissions_router
from routes.account import router as account_router
from routes.app_info import router as app_info_router
from routes.ads import router as ads_router
from routes.rewards import router as rewards_router
from routes.cartrust_reports import router as cartrust_reports_router
from routes.cartrust import router as cartrust_router
from routes.kredo_vin_history import router as kredo_vin_history_router
from routes.kredo import router as kredo_router, _ensure_market_values  # noqa: F401 — used by submissions code above
from routes.cover import (  # noqa: F401 — _sanitise_sub_for_pricing_agent used by submissions code above
    router as cover_router,
    COVER_OFFER_COST_ZAR,
    _sanitise_sub_for_pricing_agent,
    require_pricing_agent,
)
from routes.auth import router as auth_router
from routes.public_valuation import router as public_valuation_router
from routes.suppliers import router as suppliers_router
from routes.stock import router as stock_router
from routes.admin_report_orders import router as admin_report_orders_router
from routes.vin_reports import router as vin_reports_router
from routes.partner_api import router as partner_api_router
api_router.include_router(stats_router)
api_router.include_router(admin_dealers_router)
api_router.include_router(licence_disc_router)
api_router.include_router(vehicles_router)
api_router.include_router(admin_submissions_router)
api_router.include_router(billing_overview_router)
api_router.include_router(market_values_router)
api_router.include_router(vehicle_reports_router)
api_router.include_router(submission_pdfs_router)
api_router.include_router(submission_ai_router)
api_router.include_router(submission_edits_router)
api_router.include_router(drafts_router)
api_router.include_router(submissions_router)
api_router.include_router(account_router)
api_router.include_router(app_info_router)
api_router.include_router(ads_router)
api_router.include_router(rewards_router)
api_router.include_router(kredo_router)
api_router.include_router(kredo_vin_history_router)
api_router.include_router(cartrust_router)
api_router.include_router(cartrust_reports_router)
api_router.include_router(cover_router)
api_router.include_router(auth_router)
api_router.include_router(public_valuation_router)
api_router.include_router(suppliers_router)
api_router.include_router(stock_router)
api_router.include_router(vin_reports_router)
api_router.include_router(admin_report_orders_router)
api_router.include_router(partner_api_router)

# Billing / deposits / invoices / payments (Aug 2026 — see backend/routes/billing.py)
from routes.billing import (
    router as billing_router,
    init_billing_module as _init_billing,
    start_monthly_invoice_scheduler as _start_billing_scheduler,
)
_init_billing(
    db=db,
    require_admin=require_admin,
    get_current_user=get_current_user,
    upload_pdf_to_cloudinary=upload_pdf_bytes_to_cloudinary,
    send_email=lambda to, subject, html, from_name=None: send_email(
        to=to, subject=subject, html=html, from_name=from_name,
    ),
    now_utc=now_utc,
)
# Billing router has its OWN /api prefix baked in (so it can be mounted
# from anywhere). Include it on the app directly instead of via api_router
# to avoid a double-prefix.
app.include_router(billing_router)


app.include_router(api_router)
from routes.governance import router as governance_router  # noqa: E402
app.include_router(governance_router)

# Request ids, actor attribution, request audit and logged 500s. Added before CORS so CORS stays outermost
# and even an error response carries the CORS headers the browser needs to read it.
app.add_middleware(governance.GovernanceMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_credentials=True,
    # Phase 4.3 (2026-10-06): comma-separated allowlist from env.
    # Default = the current working preview URL only. Dave will append
    # custom-domain origins (`https://www.tradeapp.co.za`,
    # `https://tradeapp.co.za`) via `CORS_ALLOWED_ORIGINS` env after
    # Cloudflare DNS cutover — no code change required.
    allow_origins=[
        o.strip()
        for o in os.environ.get(
            "CORS_ALLOWED_ORIGINS",
            "https://www.tradeapp.co.za,https://tradeapp.co.za",
        ).split(",")
        if o.strip()
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)


# Phase 4c preflight (2026-10-20): block downstream caches from storing
# authenticated API responses. Backstop for the Cloudflare Cache-Control
# rule Dave is applying at the edge — if a bypass rule is misconfigured
# or missing, the origin now stamps `Cache-Control: private, no-store,
# max-age=0` on every authenticated `/api/*` response so a dealer's
# private payload (e.g. stock CSV, submissions list) is never served
# cross-tenant from a CDN cache. Unauthenticated endpoints (openapi
# docs, public valuation, etc.) are intentionally untouched so their
# existing caching behaviour is preserved.
@app.middleware("http")
async def _no_cache_for_authed_api(request, call_next):
    response = await call_next(request)
    path = request.url.path
    has_auth = any(k.lower() == "authorization" for k in request.headers.keys())
    if path.startswith("/api/") and has_auth:
        response.headers["Cache-Control"] = "private, no-store, max-age=0"
    return response


# ============ Startup seed ============
# Background tasks started at boot. Held here so they aren't garbage-collected mid-run, and cancelled on shutdown.
_BACKGROUND_TASKS: set = set()


@app.on_event("startup")
async def seed_data():
    # Audit trail and system log first, so everything startup does is recorded.
    governance._system_actor.set("startup")
    _BACKGROUND_TASKS.update(await governance.start(db))
    _BACKGROUND_TASKS.add(asyncio.create_task(trash.retention_loop(db), name="trash-retention"))
    # Ensure Playwright chromium browser is installed for the JLR OSH scraper.
    # This runs as a background task so it never blocks startup — if the
    # browser is already present the check is instant, otherwise the
    # download completes before the first dealer orders a Land Rover report.
    try:
        from services.playwright_bootstrap import ensure_playwright_chromium
        _BACKGROUND_TASKS.add(asyncio.create_task(ensure_playwright_chromium()))
    except Exception:
        logger.exception("Could not schedule Playwright chromium bootstrap")

    # One invoice per dealership per period, enforced by the database (must exist before the scheduler runs).
    try:
        from routes.billing import ensure_billing_indexes
        await ensure_billing_indexes()
    except Exception:
        logger.exception("Could not create the billing indexes")
    # Uniqueness the code assumes (ids, emails, references). Failures are logged, not fatal.
    from unique_indexes import ensure_unique_indexes
    await ensure_unique_indexes(db)

    # Monthly invoice scheduler: invoices the prior month, catching up if the server was down on the 1st.
    try:
        _BACKGROUND_TASKS.add(_start_billing_scheduler())
    except Exception:
        logger.exception("Could not start monthly invoice scheduler")

    _report_configuration()

    # Seeding and migrations run under a database lock: when several servers start together only one runs
    # them at a time, and the others then find the work already done (every step below is idempotent).
    pool = await client._pool.get()
    async with pool.acquire() as lock_conn:
        await lock_conn.execute("SELECT pg_advisory_lock(hashtext('tradeapp-startup'))")
        try:
            await _seed_and_migrate()
        finally:
            await lock_conn.execute("SELECT pg_advisory_unlock(hashtext('tradeapp-startup'))")


@app.on_event("shutdown")
async def shutdown_db_client():
    await governance.flush()
    for task in _BACKGROUND_TASKS:
        task.cancel()
    await asyncio.gather(*_BACKGROUND_TASKS, return_exceptions=True)
    await client._pool.close()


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
