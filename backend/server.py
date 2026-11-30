from fastapi import FastAPI, APIRouter, HTTPException, Depends, Header, Query
from dotenv import load_dotenv
from starlette.middleware.cors import CORSMiddleware
from docstore import AsyncIOMotorClient  # PostgreSQL behind the Motor API (was MongoDB)
import governance
import pdf_safety  # noqa: F401  (every PDF paragraph tolerates stray markup characters)
import trash
import os
import re
import asyncio
import hashlib
import json
import logging
import uuid
import bcrypt
import jwt as pyjwt
import httpx
from pathlib import Path
from pydantic import BaseModel
from typing import List, Optional, Literal
from datetime import datetime, timezone, timedelta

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


def _looks_like_base64_image(value) -> bool:
    """True if value is a base64 data URL (data:image/...;base64,....) that
    should be uploaded to Cloudinary. Ignores http(s) URLs and empty values."""
    if not value or not isinstance(value, str):
        return False
    if value.startswith("http://") or value.startswith("https://"):
        return False
    return value.startswith("data:image") or len(value) > 500


def _valid_front_photo(value):
    """Return `value` if it looks like a renderable photo (Cloudinary/https
    URL, or a base64 data URL big enough to be a real image), else None."""
    if not value or not isinstance(value, str):
        return None
    if value.startswith("http://") or value.startswith("https://"):
        return value
    # base64 payload — must be big enough to not be a 1x1 placeholder pixel
    return value if len(value) > 500 else None


def upload_image_to_cloudinary(
    value: Optional[str],
    folder: str,
    public_id: Optional[str] = None,
) -> Optional[str]:
    """Upload a base64 data-URL to Cloudinary and return the secure_url.

    - Returns the value unchanged if it is empty, already an https URL, or
      too small to be a real photo.
    - Returns None on upload failure (logs the error) so callers can decide
      to fall back to the original base64 payload if desired.
    """
    if not CLOUDINARY_ENABLED:
        return value
    if not _looks_like_base64_image(value):
        return value
    payload = value if value.startswith("data:") else f"data:image/jpeg;base64,{value}"
    try:
        params = {
            "folder": folder,
            "resource_type": "image",
            "overwrite": True,
            "unique_filename": public_id is None,
        }
        if public_id:
            params["public_id"] = public_id
        res = cloudinary.uploader.upload(payload, **params)
        return res.get("secure_url") or value
    except Exception as e:
        logging.getLogger(__name__).error(
            "Cloudinary upload failed (folder=%s, public_id=%s): %s",
            folder, public_id, e,
        )
        # Fall back to keeping the base64 payload so nothing is lost.
        return value


def upload_photos_dict_to_cloudinary(
    photos: Optional[dict],
    sub_id: str,
    folder: Optional[str] = None,
) -> Optional[dict]:
    """Upload every base64 photo in a submission's photos dict to Cloudinary
    and return a new dict with the same keys mapped to secure URLs."""
    if not photos or not isinstance(photos, dict):
        return photos
    if not CLOUDINARY_ENABLED:
        return photos
    out: dict = {}
    folder = folder or f"fourbuy/submissions/{sub_id}"
    for key, val in photos.items():
        if _looks_like_base64_image(val):
            out[key] = upload_image_to_cloudinary(val, folder, public_id=str(key))
        else:
            out[key] = val
    return out


def upload_pdf_bytes_to_cloudinary(
    pdf_bytes: bytes,
    folder: str,
    public_id: Optional[str] = None,
) -> Optional[str]:
    """Upload a PDF (raw bytes) to Cloudinary and return the secure_url.

    Used by the billing module (deposit request PDFs, invoice PDFs,
    statement PDFs). Returns None if Cloudinary isn't configured or the
    upload fails — the caller keeps a copy of the bytes so nothing is
    lost.
    """
    if not CLOUDINARY_ENABLED or not pdf_bytes:
        return None
    import base64
    data_url = "data:application/pdf;base64," + base64.b64encode(pdf_bytes).decode("ascii")
    try:
        params = {
            "folder": folder,
            "resource_type": "raw",
            "overwrite": True,
            "unique_filename": public_id is None,
        }
        if public_id:
            params["public_id"] = f"{public_id}.pdf"
        res = cloudinary.uploader.upload(data_url, **params)
        return res.get("secure_url")
    except Exception as e:
        logging.getLogger(__name__).error(
            "Cloudinary PDF upload failed (folder=%s, public_id=%s): %s",
            folder, public_id, e,
        )
        return None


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

# ---------------------------------------------------------------------------
# Vehicle make → brand-emblem icon lookup (Feb 2026 — valuation PDF)
# ---------------------------------------------------------------------------
# Mirrors the frontend's `/app/mobile/src/utils/makeIcons.ts` ICONS dict +
# normaliseMakeKey. The icon pack ships 105 PNGs — 63 verified white-on-
# transparent emblems designed for a dark charcoal UI, and 42 temporary
# plain name-label placeholders. Only the 63 verified emblems are
# whitelisted here so the PDF never surfaces a stand-in label PNG next
# to the already-rendered make string.
MAKE_ICON_WHITELIST: frozenset[str] = frozenset({
    "abarth", "alfa-romeo", "aston-martin", "audi", "baic", "baw",
    "bentley", "bmw", "byd", "changan", "chery", "chevrolet",
    "chrysler", "citroen", "dfsk", "dodge", "dongfeng", "faw",
    "ferrari", "fiat", "ford", "foton", "geely", "haval",
    "honda", "hyundai", "ineos", "infiniti", "isuzu", "iveco",
    "jac", "jaecoo", "jaguar", "jeep", "jetour", "kia",
    "ktm", "lamborghini", "land-rover", "lexus", "lotus", "mahindra",
    "maserati", "mazda", "mclaren", "mercedes-benz", "mg", "mini",
    "mitsubishi", "nissan", "opel", "peugeot", "porsche", "renault",
    "rolls-royce", "smart", "ssangyong", "subaru", "suzuki", "tata",
    "toyota", "volkswagen", "volvo",
})

_MAKE_ICON_DIR = str(ROOT_DIR.parent / "mobile" / "assets" / "make-icons")


def _normalise_make_key(raw: str | None) -> str:
    """Lowercase, trim, collapse whitespace/underscores to single hyphens,
    strip edge hyphens. Mirrors makeIcons.ts/normaliseMakeKey exactly."""
    if not raw:
        return ""
    s = str(raw).lower().strip()
    s = re.sub(r"[\s_]+", "-", s)
    s = re.sub(r"-+", "-", s)
    s = s.strip("-")
    return s


def _resolve_make_icon_path(make_name: str | None) -> str | None:
    """Resolve a vehicle make string to a file path for its brand emblem.
    Returns None for unknown / unwhitelisted makes or missing files, so
    the caller can collapse back to no-logo layout cleanly."""
    slug = _normalise_make_key(make_name)
    if not slug or slug not in MAKE_ICON_WHITELIST:
        return None
    path = f"{_MAKE_ICON_DIR}/{slug}.png"
    if not os.path.exists(path):
        return None
    return path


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

# Vehicle report catalogue — dealers may purchase these against a submission's
# VIN after an offer has been received. Cost is added to the dealer's monthly
# billing (alongside the R50 valuation fee).
#
# Aug 2026: Lightstone Verification / Lightstone Repair / CarVertical
# were removed from this catalogue because none of them were ever
# wired to a real API — they had a mocked-JSON generator behind them.
# Historical orders of those types keep rendering (see `_mock_report_data`
# and the PDF branches further down), but the catalogue and the
# ReportOrderCreate Literal reject any *new* orders with those types.
# Bookkeeping fields every vendor result carries: they say nothing about the vehicle.
_RESULT_META_KEYS = {
    "status", "vin", "source", "fetched_at", "checked_at", "error", "message", "warnings", "make", "note", "vendor",
    "provider", "cached", "option_counts", "unknown_codes", "url", "pdf_url", "country", "raw", "request_id",
}


def vendor_result_has_data(result) -> bool:
    """True if a vendor answer holds any real value beyond bookkeeping. A lookup that "succeeds" with nothing
    in it is not charged (client decision 2026-11-30, RPT-13)."""
    def useful(v) -> bool:
        if isinstance(v, dict):
            return any(useful(x) for k, x in v.items() if k not in _RESULT_META_KEYS)
        if isinstance(v, (list, tuple)):
            return any(useful(x) for x in v)
        return v not in (None, "", 0, False, [], {})
    return isinstance(result, dict) and useful(result)


REPORT_CATALOG = {
    # BMW-family VIN-linked report — sourced live from Bimmervin (BMW
    # factory order). Currently offered on BMW and MINI vehicles only.
    # Front-end filters this out of the catalog for other brands.
    "bmw_options": {
        "name": "BMW Factory Options",
        "cost_zar": 20.0,
        "supported_makes": ["BMW", "MINI"],
    },
    # Mercedes-family VIN-linked report — sourced live from mbtools.com
    # (the sanctioned developer API behind the mb.vin consumer front-end,
    # confirmed same operator as bimmer.work / Bimmervin). Free-tier key
    # while we're piloting — cost mirrors bmw_options.
    "mb_options": {
        "name": "Mercedes Factory Options",
        "cost_zar": 20.0,
        "supported_makes": [
            "Mercedes-Benz", "Mercedes Benz", "Mercedes",
            "Mercedes-AMG", "Mercedes AMG", "AMG",
            "Mercedes-Maybach", "Mercedes Maybach", "Maybach",
            "Smart",
        ],
    },
    # Outvin multi-make VIN datacard — R20/lookup, supports 30+ makes
    # (Mercedes-Benz, BMW, Mini, Lexus, Toyota, Volvo, Opel, Audi,
    # Volkswagen, Skoda, Renault, Dacia, Lancia, Land Rover, Jaguar,
    # Seat, Polestar, Peugeot, Nissan, Citroen, Kia, Hyundai, Mazda,
    # DS, Ford, Chrysler, Dodge, Jeep, Fiat, Alfa Romeo, Smart,
    # Chevrolet, GMC, Cadillac, Buick, Hummer, Tesla). Coexists with
    # bmw_options and mb_options on Mercedes/BMW vehicles because the
    # data is complementary (Outvin has readable model names & richer
    # metadata; Bimmervin/mbtools have specialist SA-code libraries).
    # The DISPLAY NAME is not static — the frontend rewrites it to
    # "<Make> Factory Options" per-submission (e.g. "Volkswagen Factory
    # Options"). Keep this catalog name generic as a defensive fallback
    # for any UI that doesn't know the rewrite trick.
    "outvin_spec": {
        "name": "Factory Options",
        "cost_zar": 20.0,
        "supported_makes": [
            "Mercedes-Benz", "BMW", "Mini", "MINI", "Lexus", "Toyota",
            "Volvo", "Opel", "Audi", "Volkswagen", "VW", "Skoda", "Renault",
            "Dacia", "Lancia", "Land Rover", "LAND ROVER", "Range Rover",
            "Jaguar", "Seat", "Polestar", "Peugeot", "Nissan", "Citroen",
            "Kia", "Hyundai", "Mazda", "DS", "Ford", "Chrysler", "Dodge",
            "Jeep", "Fiat", "Alfa", "Alfa Romeo", "Smart", "Chevrolet",
            "GMC", "Cadillac", "Buick", "Hummer", "Tesla",
        ],
    },
    # JLR Online Service History — Land Rover / Range Rover / Jaguar.
    # Scraped live from https://osh.landrover.com. Result caches on the
    # submission so a given VIN is only scraped once. Only offered on
    # JLR-family submissions.
    "landrover_osh": {
        "name": "Land Rover / Jaguar Service History",
        "cost_zar": 20.0,
        "supported_makes": [
            "LAND ROVER", "LAND-ROVER", "LANDROVER",
            "RANGE ROVER", "RANGE-ROVER",
            "JAGUAR",
        ],
    },
    # Kredo VIN accident / claim history — live lookup, per-lookup
    # dealer charge. Front-end also references this via the same
    # REPORT_CATALOG so the "OPEN FULL REPORT PDF" download endpoint
    # accepts it.
    "kredo_vin_history": {
        "name": "Accident / Claim History",
        "cost_zar": 100.0,
    },
    # Porsche VIN Decode — 100% rule-based, no external vendor. Uses
    # the static tables in services/porsche_vin.py (WMI, ROW/NA
    # structure, model/type code, model-year cycles, factory codes,
    # NA check-digit maths). Priced at R20 to match the other OEM
    # datacard tiers even though there's no per-lookup cost — the
    # margin funds ongoing maintenance of the lookup tables as
    # Porsche publishes new codes.
    "porsche_vin": {
        "name": "Porsche VIN Decode",
        "cost_zar": 20.0,
        "supported_makes": ["PORSCHE", "Porsche"],
    },
    # Ferrari VIN Decode — same rule-based approach as Porsche (no
    # external vendor call). Sold at R20 because Ferrari doesn't
    # appear in Outvin's dataset and there's no OEM datacard endpoint
    # to hit — the value is the curated model / era / plant lookup.
    "ferrari_vin": {
        "name": "Ferrari VIN Decode",
        "cost_zar": 20.0,
        "supported_makes": ["FERRARI", "Ferrari"],
    },
}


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
    except Exception:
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


async def get_user_reward_balance(user_id: str) -> int:
    """Sum of all ledger deltas for this user. Never returns negative."""
    total = 0
    async for e in db.reward_ledger.find({"user_id": user_id}, {"_id": 0, "delta": 1}):
        total += int(e.get("delta") or 0)
    return max(0, total)


async def spend_points(user_id: str, points: int, redemption_id: str, note: str) -> None:
    """Debit points from a user's balance. Called at Redeem-time so the same
    user can't double-redeem before the admin actions the request."""
    doc = {
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "type": "spend",
        "delta": -abs(int(points)),
        "redemption_id": redemption_id,
        "note": note,
        "at": now_utc(),
    }
    await db.reward_ledger.insert_one(doc)


async def refund_points(user_id: str, points: int, redemption_id: str, note: str) -> None:
    """Refund points when an admin REJECTS a redemption."""
    doc = {
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "type": "refund",
        "delta": abs(int(points)),
        "redemption_id": redemption_id,
        "note": note,
        "at": now_utc(),
    }
    await db.reward_ledger.insert_one(doc)


def compute_bucket(sub: dict) -> str:
    """Return 'incoming', 'priced', 'archived' or 'retracted' based on
    status + created_at age.

    - retracted == True (Edit & Re-submit) → 'retracted' (still visible
      in History with a badge, but excluded from active workflows and
      Deal Outcomes).
    - status == 'pending'  → 'incoming'
    - status == 'priced' and created_at within ARCHIVE_AFTER_DAYS → 'priced'
    - status == 'priced' and created_at older than ARCHIVE_AFTER_DAYS → 'archived'
    - status == 'declined' — decisioned (no offer). Grouped into the 'priced'
      bucket so it lives with other decisioned cars, and archives after the
      same window using created_at as the reference so timing is consistent
      across the whole submission lifecycle.
    """
    if sub.get("retracted") is True:
        return "retracted"
    status = sub.get("status") or "pending"
    # Anchor everything to created_at (raw submission date). Fall back
    # to priced_at / declined_at only if the record is missing created_at
    # (very old records from before the field existed).
    anchor_raw = sub.get("created_at") or sub.get("submitted_at")
    if status == "declined":
        anchor_raw = anchor_raw or sub.get("declined_at")
        if not anchor_raw:
            return "priced"
        try:
            anchor = datetime.fromisoformat(anchor_raw)
            if anchor.tzinfo is None:
                anchor = anchor.replace(tzinfo=timezone.utc)
        except Exception:
            return "priced"
        if datetime.now(timezone.utc) - anchor > timedelta(days=ARCHIVE_AFTER_DAYS):
            return "archived"
        return "priced"
    if status != "priced":
        return "incoming"
    anchor_raw = anchor_raw or sub.get("priced_at")
    if not anchor_raw:
        return "priced"
    try:
        anchor = datetime.fromisoformat(anchor_raw)
        if anchor.tzinfo is None:
            anchor = anchor.replace(tzinfo=timezone.utc)
    except Exception:
        return "priced"
    age = datetime.now(timezone.utc) - anchor
    if age > timedelta(days=ARCHIVE_AFTER_DAYS):
        return "archived"
    return "priced"


async def auto_expire_pending_deal_outcomes(scope_query: Optional[dict] = None) -> int:
    """Retroactively mark expired priced submissions as `no_deal`.

    Any submission that is:
      • status == 'priced'
      • created more than ARCHIVE_AFTER_DAYS ago
      • has no dealer-recorded outcome yet (deal missing or deal.done is null)
    …gets `deal.done = false` written by "System (expired)". The dealer
    can still override the outcome later from the vehicle detail screen.

    The sweep is idempotent (WHERE deal.done ∈ {null, missing}) and
    executes on the read-path of the Deal Outcomes stats/list endpoints,
    so no cron / background worker is required.

    `scope_query` lets callers restrict the sweep to a particular
    dealership (dealer scope) — matches whatever WHERE the caller
    already applies to the listing query.

    Returns the number of submissions updated (mainly for logging /
    testing).
    """
    cutoff_iso = (
        datetime.now(timezone.utc) - timedelta(days=ARCHIVE_AFTER_DAYS)
    ).isoformat()
    now_iso = datetime.now(timezone.utc).isoformat()

    query: dict = {
        "status": "priced",
        "created_at": {"$lt": cutoff_iso},
        # Skip retracted (Edit & Re-submit) originals — their `-vN`
        # replacement is what carries the outcome now.
        "retracted": {"$ne": True},
        # deal.done is null OR the deal object doesn't exist yet
        "$or": [
            {"deal": {"$exists": False}},
            {"deal.done": None},
            {"deal.done": {"$exists": False}},
        ],
    }
    if scope_query:
        # AND the caller's scope with ours as two separate conditions. The previous version merged
        # them with dict.update(), so a caller "$and" (every dealer request) overwrote our
        # "deal.done is null" condition and the sweep reset recorded deals (Done/Sold, prices) to
        # "No Deal" on every dealer stats load.
        query = {"$and": [query, scope_query]}

    update = {
        "$set": {
            "deal.done": False,
            "deal.auto_expired": True,
            "deal.expired_at": now_iso,
            "deal.updated_at": now_iso,
            "deal.updated_by_name": "System (expired)",
            # Clear any partial capture fields so the row renders as a
            # clean "No Deal" and profit math short-circuits to 0.
            "deal.purchase_price_zar": None,
            "deal.sold": None,
            "deal.recon_cost_zar": None,
            "deal.sale_price_zar": None,
        }
    }
    try:
        result = await db.submissions.update_many(query, update)
        n = getattr(result, "modified_count", 0) or 0
        if n:
            logging.info("auto_expire_pending_deal_outcomes: swept %s submission(s)", n)
        return n
    except Exception as e:  # pragma: no cover — defensive; sweep is non-fatal
        logging.warning("auto_expire_pending_deal_outcomes failed: %s", e)
        return 0


async def _enrich_submissions_with_covers(subs: list) -> None:
    """Attach `highest_cover_zar` + `cover_count` to each submission in place.

    Runs a single aggregation over the `cover_offers` collection so listing
    N submissions costs O(1) extra queries instead of O(N). Used by
    `/submissions/my`, `/admin/submissions` and `/history` so that the list
    UI can render the three-offer summary (TradeAPP Offer · Highest Cover ·
    Dealer/My Offer) without a follow-up round-trip per row.
    """
    if not subs:
        return
    ids = [s.get("id") for s in subs if s.get("id")]
    if not ids:
        return
    pipeline = [
        {"$match": {"submission_id": {"$in": ids}}},
        {
            "$group": {
                "_id": "$submission_id",
                "max_price": {"$max": "$price_zar"},
                "count": {"$sum": 1},
            }
        },
    ]
    agg_map: dict[str, dict] = {}
    async for row in db.cover_offers.aggregate(pipeline):
        agg_map[row["_id"]] = {
            "highest_cover_zar": row.get("max_price"),
            "cover_count": int(row.get("count") or 0),
        }
    for s in subs:
        info = agg_map.get(s.get("id"))
        if info:
            s["highest_cover_zar"] = info["highest_cover_zar"]
            s["cover_count"] = info["cover_count"]
        else:
            s["highest_cover_zar"] = None
            s["cover_count"] = 0
        # Hoist the nested deal.dealer_offer_zar (a.k.a. "My Offer" on
        # the dealer side, "Dealer Offer" on the admin side) up to the
        # top level so list-card renderers don't need to walk the deal
        # object. Same for the offer timestamp. Non-destructive — never
        # overwrites a value already present at the top level.
        deal = s.get("deal") or {}
        if s.get("dealer_offer_zar") is None and deal.get("dealer_offer_zar") is not None:
            s["dealer_offer_zar"] = deal.get("dealer_offer_zar")
        if s.get("dealer_offer_at") is None and deal.get("dealer_offer_at") is not None:
            s["dealer_offer_at"] = deal.get("dealer_offer_at")


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt(10)).decode()


def verify_password(pw: str, hashed: Optional[str]) -> bool:
    if not hashed:  # an account with no password set can't sign in with one (and isn't a crash)
        return False
    try:
        return bcrypt.checkpw(pw.encode(), hashed.encode())
    except Exception:
        logger.warning("verify_password: handled failure, continuing with: return False", exc_info=True)
        return False


def sign_token(user_id: str, email: str, role: str) -> str:
    payload = {
        "sub": user_id,
        "email": email,
        "role": role,
        "exp": datetime.now(timezone.utc) + timedelta(seconds=JWT_EXPIRES_IN),
    }
    return pyjwt.encode(payload, JWT_SECRET, algorithm="HS256")


async def get_current_user(authorization: Optional[str] = Header(None)) -> dict:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(401, "Missing or invalid Authorization header")
    token = authorization.split(" ", 1)[1]
    try:
        decoded = pyjwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except pyjwt.ExpiredSignatureError:
        raise HTTPException(401, "Token expired")
    except Exception:
        raise HTTPException(401, "Invalid token")
    user = await db.users.find_one({"id": decoded["sub"]}, {"_id": 0, "password_hash": 0})
    if not user:
        raise HTTPException(401, "User not found")
    # Soft-deleted accounts cannot use the API — enforced at the
    # dependency layer so no downstream endpoint accidentally serves
    # a tombstoned user.
    if user.get("deleted_at"):
        raise HTTPException(401, "Account has been deleted")
    governance.set_actor(user)
    return user


async def _resolve_user_from_token(token: str) -> dict:
    """Decode a raw JWT (from Authorization header or `access_token` query param).

    Used by GET endpoints that need to be embed-able inside a mobile in-app
    browser (WebBrowser.openBrowserAsync) which cannot forward custom headers.
    """
    try:
        decoded = pyjwt.decode(token, JWT_SECRET, algorithms=["HS256"])
    except pyjwt.ExpiredSignatureError:
        raise HTTPException(401, "Token expired")
    except Exception:
        raise HTTPException(401, "Invalid token")
    user = await db.users.find_one({"id": decoded["sub"]}, {"_id": 0, "password_hash": 0})
    if not user:
        raise HTTPException(401, "User not found")
    governance.set_actor(user)
    return user


async def get_user_flexible(
    authorization: Optional[str] = Header(None),
    access_token: Optional[str] = Query(None),
) -> dict:
    """Auth dependency that accepts either the Authorization header OR an
    `?access_token=` query parameter. Only intended for GET endpoints that
    return blob content (PDFs) previewable in an in-app browser.
    """
    if authorization and authorization.startswith("Bearer "):
        return await _resolve_user_from_token(authorization.split(" ", 1)[1])
    if access_token:
        return await _resolve_user_from_token(access_token)
    raise HTTPException(401, "Missing authentication")


# Two separate dealer permissions (DEAL-12). The old `is_pricing_agent` flag did both jobs; users who only
# have it keep both permissions, and admins can now grant each on its own.
def is_manager(user: dict) -> bool:
    """Managerial rights inside the user's OWN dealership: deal tracking, stock, suppliers, dealer offers."""
    return bool(user.get("is_manager", user.get("is_pricing_agent")))


def is_cover_agent(user: dict) -> bool:
    """Give Cover: read OTHER dealerships' submissions (TradeAPP's price hidden) and place covers on them."""
    return bool(user.get("is_cover_agent", user.get("is_pricing_agent")))


async def require_admin(current: dict = Depends(get_current_user)) -> dict:
    if current.get("role") != "admin":
        raise HTTPException(403, "Admin access required")
    return current


async def send_push(recipients: List[str], data: dict) -> None:
    if not recipients:
        return
    try:
        import push_direct  # Firebase (Android) / Apple (iOS)
        await push_direct.send(db, recipients, data)
    except Exception as e:
        logger.warning(f"Push send error: {e}")


async def filter_recipients_by_pref(user_ids: List[str], pref_key: str) -> List[str]:
    """Return the subset of user_ids that are opted-IN for `pref_key`.

    Defaults to opted-IN when the user has no explicit preference set
    (either the field is missing or the specific key is missing). Only
    an explicit `False` opts a user out. Non-existent users are dropped.
    """
    if not user_ids:
        return []
    users = await db.users.find(
        {"id": {"$in": list(set(user_ids))}},
        {"_id": 0, "id": 1, "notification_preferences": 1},
    ).to_list(len(user_ids) + 10)
    keep: List[str] = []
    for u in users:
        prefs = u.get("notification_preferences") or {}
        # Opt-out only when explicitly False. Missing / None / True → send.
        if prefs.get(pref_key) is False:
            continue
        keep.append(u["id"])
    return keep


async def send_push_gated(user_ids: List[str], pref_key: str, data: dict) -> None:
    """Convenience wrapper: filter by preference, then send. Non-blocking
    on preference-lookup errors — if the filter query fails we fall back
    to the raw send so a DB hiccup never silently kills notifications."""
    try:
        allowed = await filter_recipients_by_pref(user_ids, pref_key)
    except Exception as e:
        logger.warning(f"Push preference lookup failed for '{pref_key}': {e}")
        allowed = user_ids
    if not allowed:
        return
    await send_push(allowed, data)


async def next_reference_number() -> str:
    """Generate an auto-incrementing TA-000001 submission reference.

    Historical note: submissions before the Feb 2027 rebrand were
    numbered ``FB-<seq>``. Those records keep their FB- prefix; NEW
    submissions get TA- (TradeAPP). The underlying auto-increment
    counter is shared so numbering continues seamlessly (e.g. if the
    last Fourbuy-era ref was FB-000218, the next new one is TA-000219).
    """
    # Skip any number already in use (a reference was once set by hand, leaving the counter behind),
    # so a new submission never collides with the unique reference index.
    while True:
        result = await db.counters.find_one_and_update(
            {"_id": "submission_ref"},
            {"$inc": {"seq": 1}},
            upsert=True,
            return_document=True,
        )
        ref = f"TA-{(result['seq'] if result else 1):06d}"
        if not await db.submissions.find_one({"reference": ref}, {"_id": 1}):
            return ref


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


async def _ensure_dealership_for_user(user: dict) -> str:
    """Idempotently create a Dealership for a legacy dealer user that
    doesn't have one yet. Returns the dealership id.

    Behaviour:
    - If the user already has `dealership_id`, returns it.
    - Otherwise creates a new dealership using the user's `company_info` and
      links the user to it, marking the user as an active member.
    """
    if user.get("dealership_id"):
        return user["dealership_id"]
    ci = user.get("company_info") or {}
    dealership_id = str(uuid.uuid4())
    doc = {
        "id": dealership_id,
        "name": ci.get("company_name") or f"Dealership {dealership_id[:8]}",
        "address": ci.get("company_address") or "",
        "company_reg_no": ci.get("company_reg_no"),
        "vat_no": ci.get("vat_no"),
        "active": True,
        "created_at": now_utc(),
    }
    await db.dealerships.insert_one(doc)
    # Link only if nobody linked the user meanwhile; the loser of a race removes its unused dealership (CORE-8).
    linked = await db.users.update_one(
        {"id": user["id"], "dealership_id": {"$in": [None, ""]}},
        {"$set": {"dealership_id": dealership_id}},
    )
    if linked.matched_count == 0:
        await db.dealerships.delete_one({"id": dealership_id})
        fresh = await db.users.find_one({"id": user["id"]}, {"_id": 0, "dealership_id": 1}) or {}
        return fresh.get("dealership_id")
    logger.info("Migrated user %s -> dealership %s (%s)", user.get("id"), dealership_id, doc["name"])
    return dealership_id


async def _get_user_dealership_id(user: dict) -> Optional[str]:
    """Return the user's dealership_id, creating one on the fly for a legacy
    dealer that doesn't yet have one. Admins return None."""
    if user.get("role") != "dealer":
        return None
    if user.get("dealership_id"):
        return user["dealership_id"]
    return await _ensure_dealership_for_user(user)


async def _can_access_submission(sub: dict, user: dict) -> bool:
    """A user may access a submission when they're an admin OR when the
    submission belongs to the same dealership (all users of a dealership
    share visibility). Pricing agents may access ANY non-draft submission
    that is not from their own dealership — the response is sanitised
    downstream so they never see the TradeAPP admin offer/pricing.
    Falls back to the legacy `dealer_id == user.id` check for
    pre-migration submissions that don't yet carry a `dealership_id`.
    """
    if user.get("role") == "admin":
        return True
    if sub.get("dealership_id"):
        if sub["dealership_id"] == await _get_user_dealership_id(user):
            return True
    elif sub.get("dealer_id") == user.get("id"):
        return True
    # Pricing agents: cross-dealership read-only access for cover placement.
    if is_cover_agent(user):
        my_dship = await _get_user_dealership_id(user)
        if sub.get("dealership_id") and sub.get("dealership_id") != my_dship:
            return True
    return False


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


# ============ License disc decoder ============
class LicenseDiskDecodeRequest(BaseModel):
    """Request payload for the license-disc PDF-417 decoder.

    Exactly one of `image_base64` or `raw` should be supplied.
      - `image_base64`: a full `data:image/...;base64,...` URL (or bare
        base64) — the server decodes the PDF-417 barcode server-side.
      - `raw`: an already-decoded PDF-417 string (from an on-device scan).
    """
    image_base64: Optional[str] = None
    raw: Optional[str] = None


def _parse_license_disk_string(raw: str) -> dict:
    """Parse a decoded SA licence-disc PDF-417 string into structured fields.

    Field layout is not perfectly standardised across issuers, so we use
    positional AND heuristic detection (VIN = 17-char alnum, expiry =
    YYYY-MM-DD, colour = known dictionary token, etc). Mirrors the
    frontend `decodeLicenseDisk` utility used by the live-camera path so
    both entry points return the same shape.
    """
    tokens = [t.strip() for t in (raw or "").split("%") if t.strip()]
    out: dict = {}

    # VIN — 17 char alphanumeric.
    vin_re = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$", re.I)
    for t in tokens:
        if vin_re.match(t):
            out["vin"] = t.upper()
            break

    # Two identifiers, with the same meaning as the OCR path and the app (CORE-10):
    #   • licenseNumber  = the number PLATE ("Licence no."): Gauteng `ML37YVGP`, or provincial shapes such as
    #                      `CA 123-456` / `ND 12345`.
    #   • registerNumber = the eNaTIS vehicle register number ("Vehicle register no."), `FGX388X`.
    # Previously only the Gauteng shape counted as a plate and every other province's plate was filed as the
    # register number, so non-Gauteng cars had no plate for TransUnion lookups.
    register_re = re.compile(r"^[A-Z]{3}\d{3}[A-Z]$", re.I)                              # FGX388X
    plate_patterns = [
        re.compile(r"^[A-Z]{2}\d{2}[A-Z]{2}GP$", re.I),                                   # ML37YVGP (Gauteng)
        re.compile(r"^[A-Z]{2,3}[- ]?\d{3}(?:[- ]?\d{1,3})?(?:[- ]?[A-Z]{1,3})?$", re.I),  # CA 123-456, ND 12345 (not X5)
    ]
    for t in tokens:
        if register_re.match(t) and t.upper() != (out.get("vin") or ""):
            out["registerNumber"] = t.upper()
            out["registration"] = out["registerNumber"]  # legacy alias
            break
    for t in tokens:
        up = t.upper()
        if up in (out.get("vin"), out.get("registerNumber")) or register_re.match(t):
            continue
        if any(pat.match(t) for pat in plate_patterns):
            out["licenseNumber"] = up
            break

    # Dates — the SA disc barcode carries BOTH:
    #   • Date of test    (last roadworthy / COR test)  — earlier
    #   • Date of expiry  (licence disc expiry)         — later
    # …in that order. Older parser only grabbed the first token and
    # labelled it `expiryDate` which meant the test date was silently
    # discarded on discs that carry both. Collect ALL YYYY-MM-DD tokens
    # then assign by chronological order.
    date_re = re.compile(r"^\d{4}[-/]\d{2}[-/]\d{2}$")
    all_dates: list[str] = []
    for t in tokens:
        if date_re.match(t):
            all_dates.append(t.replace("/", "-"))
    # Dedupe preserving order.
    seen: set = set()
    dates_ordered: list[str] = []
    for d in all_dates:
        if d not in seen:
            seen.add(d)
            dates_ordered.append(d)
    if len(dates_ordered) >= 2:
        dates_ordered.sort()
        out["dateOfTest"] = dates_ordered[0]
        out["expiryDate"] = dates_ordered[-1]
    elif len(dates_ordered) == 1:
        # Single-date disc — treat as expiry; dateOfTest stays blank.
        # (Aug 2026: the downstream "1-Owner from new" badge that used
        # this signal has been removed as unreliable.)
        out["expiryDate"] = dates_ordered[0]

    # Colour — known SA vocabulary. SA discs often print bilingual
    # "Silver / Silwer" or "Black / Swart" as a SINGLE token; strip
    # anything after a `/` before matching.
    colours = {
        "WHITE", "BLACK", "SILVER", "GREY", "GRAY", "RED", "BLUE",
        "GREEN", "YELLOW", "GOLD", "BROWN", "BEIGE", "ORANGE",
        "PURPLE", "MAROON", "BURGUNDY", "PINK", "BRONZE",
    }
    for t in tokens:
        head = t.split("/", 1)[0].strip().upper()
        if head in colours:
            out["colour"] = head.title()
            break

    # Make — SA discs print the make as ONE %-token even when it's
    # multi-word (e.g. "LAND ROVER", "MERCEDES BENZ", "ALFA ROMEO").
    # Previously only single-word tokens matched the hard-coded set
    # and Land Rover / Range Rover / Mercedes Benz silently fell
    # through, cascading into model-detection also missing. Match
    # against a widened set that includes the common multi-word SA
    # makes explicitly.
    known_makes = {
        # Single-word
        "TOYOTA", "VOLKSWAGEN", "VW", "FORD", "BMW", "MERCEDES",
        "HYUNDAI", "KIA", "NISSAN", "MAZDA", "HONDA", "SUZUKI", "AUDI",
        "SUBARU", "MITSUBISHI", "LEXUS", "PORSCHE", "MINI", "JEEP",
        "JAGUAR", "VOLVO", "PEUGEOT", "RENAULT", "CITROEN", "FIAT",
        "OPEL", "CHEVROLET", "ISUZU", "DAIHATSU", "HAVAL", "GWM",
        "CHERY", "TATA", "MAHINDRA", "SEAT", "SKODA", "DODGE", "CADILLAC",
        "FERRARI", "LAMBORGHINI", "MASERATI", "BENTLEY",
        # Multi-word (upper-case normalised, single-space separator)
        "LAND ROVER", "RANGE ROVER", "MERCEDES BENZ", "MERCEDES-BENZ",
        "ALFA ROMEO", "GREAT WALL", "ASTON MARTIN", "ROLLS ROYCE",
        "ROLLS-ROYCE", "MINI COOPER",
    }
    make_idx = -1
    for i, t in enumerate(tokens):
        # Normalise double-spaces + case for membership check.
        candidate = " ".join(t.upper().split())
        if candidate in known_makes:
            # Title-case for display ("Land Rover"), but acronym makes stay in capitals (BMW, VW, GWM).
            out["make"] = candidate if candidate in {"BMW", "VW", "GWM", "MINI", "DS"} else candidate.title()
            make_idx = i
            break

    # Model — token immediately after the make (skip pure numeric tokens).
    if make_idx >= 0:
        for j in range(make_idx + 1, len(tokens)):
            t = tokens[j]
            head = t.split("/", 1)[0].strip()
            if head.isdigit() or len(head) < 2:
                continue
            if head.upper() in colours:  # don't grab the colour
                continue
            out["model"] = head.upper()
            break

    # Description — anything matching common body-style words. Also
    # handles the bilingual "Station wagon / Stasiewa" shape by
    # splitting on `/` and matching the English half.
    body_styles = re.compile(
        r"^(SEDAN|HATCH[- ]?BACK|HATCH|SUV|COUPE|COUP[EÉ]|CONVERTIBLE|"
        r"PICKUP|BAKKIE|STATION[- ]?WAGON|WAGON|VAN|MPV|CROSSOVER|MOTOR CAR).*$",
        re.I,
    )
    for t in tokens:
        head = t.split("/", 1)[0].strip()
        if body_styles.match(head):
            out["description"] = head.title()
            break

    # Engine — the token IMMEDIATELY AFTER the VIN is conventionally the
    # engine number on SA discs (see the frontend decoder for the same
    # rule). We prefer that positional heuristic over regex to avoid
    # misclassifying similar-looking tokens elsewhere in the payload.
    if "vin" in out:
        try:
            vin_idx = tokens.index(out["vin"])
            if vin_idx + 1 < len(tokens):
                cand = tokens[vin_idx + 1]
                # Not a date, plate or register number that happens to follow the VIN.
                if (4 <= len(cand) <= 20 and cand.upper() != out["vin"] and not date_re.match(cand)
                        and cand.upper() not in (out.get("licenseNumber"), out.get("registerNumber"))):
                    out["engineNo"] = cand.upper()
        except ValueError:
            pass

    return out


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


def _mock_report_data(report_type: str, sub: dict) -> dict:
    """Generate a realistic-looking mock payload for a given report type.

    This is a placeholder until real Lightstone / CarVertical APIs are wired
    up. Content is deterministic-ish based on the submission so the same
    vehicle always renders the same story in the UI. Structure is
    intentionally shaped as {summary, sections: {label: {k: v}}} so the
    generic frontend renderer (ReportResultBody) handles it without knowing
    each provider's schema.
    """
    vin = (sub.get("vin") or "").strip() or "—"
    make = sub.get("make_name") or "—"
    model = sub.get("model_name") or "—"
    year = sub.get("year") or sub.get("year_registered") or "—"
    mileage = int(sub.get("mileage") or 0)

    if report_type == "lightstone_verification":
        return {
            "summary": (
                f"Vehicle verification complete. VIN {vin} matches SAPS and eNaTIS records "
                f"for a {year} {make} {model}. No stolen/interest markers found."
            ),
            "sections": {
                "Identity Match": {
                    "VIN": vin,
                    "Registered Make/Model": f"{make} {model}",
                    "Registered Year": str(year),
                    "Registered Colour": sub.get("colour") or "—",
                    "License Number": (sub.get("license_disk_data") or "").split("|")[0][:12] or "CA 000 000",
                },
                "Registration Status": {
                    "Current Status": "Active",
                    "Licence Expiry": "2027-03-31",
                    "Registered Owner Type": "Private",
                    "Duplicate Keys Issued": "No",
                    "Ownership Changes (last 3y)": "1",
                },
                "SAPS / Interest Checks": {
                    "Stolen Marker": "None",
                    "Border Alert": "None",
                    "Finance Interest": "None",
                    "Insurance Write-off": "None",
                },
                "Compliance": {
                    "Roadworthy Certificate": "Valid — 2025-11-18",
                    "eNaTIS Last Sync": "2026-07-14",
                },
            },
        }

    if report_type == "lightstone_repair":
        approx_events = 3 if mileage > 80000 else 2
        return {
            "summary": (
                f"Repair history captured for VIN {vin}. {approx_events} insurance/workshop event(s) "
                "found across the last 6 years. No structural repairs recorded."
            ),
            "sections": {
                "Repair Summary": {
                    "Total Events": str(approx_events),
                    "Structural Repairs": "0",
                    "Cosmetic Repairs": str(approx_events - 1) if approx_events > 1 else "0",
                    "Mechanical Repairs": "1",
                    "Highest Claim Value": _fmt_zar(23400),
                },
                "Events Timeline": [
                    "2022-08 — Rear bumper respray (Cosmetic, claim R8,240)",
                    "2023-11 — Front left panel repair (Cosmetic, claim R14,180)",
                    "2025-04 — Alternator replacement (Mechanical, claim R23,400)",
                ][:approx_events],
                "Service Milestones": {
                    "Last Full Service": "2026-02 · 92,400 km",
                    "Cambelt / Chain": "OK — replaced 2024-06",
                    "Battery": "OK — replaced 2025-09",
                },
            },
        }

    if report_type == "car_vertical":
        return {
            "summary": (
                f"CarVertical dossier for VIN {vin}. Cross-referenced against 900+ international "
                "databases including EU imports, mileage records, and damage archives."
            ),
            "sections": {
                "Overview": {
                    "VIN": vin,
                    "Vehicle": f"{year} {make} {model}",
                    "First Registered": f"{max(int(year or 2020) - 1, 1990)}-04-12",
                    "Country of Origin": "South Africa",
                    "Imported": "No",
                },
                "Mileage Cross-check": {
                    "Records Found": "4",
                    "Latest Reading": f"{mileage:,} km",
                    "Rollback Detected": "No",
                    "Consistency": "PASS",
                },
                "Damage Records": {
                    "Photos Attached": "2",
                    "Severity": "Minor" if mileage < 100000 else "Moderate",
                    "Airbag Deployment": "No",
                    "Odometer Freeze": "No",
                },
                "International Checks": [
                    "EU Stolen Vehicle Database: No match",
                    "Auction History (US/EU): 0 auction listings",
                    "Recall Notices: None outstanding",
                ],
                "Estimated Market Value (ZAR)": {
                    "Trade": _fmt_zar((sub.get("price") or 0) * 0.94),
                    "Retail": _fmt_zar((sub.get("price") or 0) * 1.12),
                },
            },
        }

    return {"summary": "No mock data for this report type.", "sections": {}}


# ============ Valuation PDF ============
def _fmt_zar(v) -> str:
    try:
        return f"R{float(v):,.2f}"
    except Exception:
        return "—"


def _compute_service_gap(sub: dict) -> dict:
    """Compute how long / how many km have elapsed since the recorded last
    service. Returns {'months_ago': int|None, 'km_since': int|None, 'label_time':
    str, 'label_km': str} for direct rendering.
    """
    out = {"months_ago": None, "km_since": None, "label_time": "—", "label_km": "—"}
    lsd = (sub.get("last_service_date") or "").strip()
    if lsd and lsd.upper() != "TBC":
        try:
            year_s, month_s = lsd.split("-", 1)[0], lsd.split("-")[1][:2]
            year, month = int(year_s), int(month_s)
            now = datetime.now(timezone.utc)
            months = (now.year - year) * 12 + (now.month - month)
            months = max(0, months)
            out["months_ago"] = months
            if months == 0:
                out["label_time"] = "This month"
            elif months < 12:
                out["label_time"] = f"{months} month{'' if months == 1 else 's'} ago"
            else:
                y, rem = divmod(months, 12)
                out["label_time"] = (
                    f"{y} year{'' if y == 1 else 's'} ago" if rem == 0
                    else f"{y}y {rem}m ago"
                )
        except Exception:
            logger.warning("_compute_service_gap: handled failure, continuing with: pass", exc_info=True)
            pass
    lsm = sub.get("last_service_mileage")
    cur = sub.get("mileage")
    if isinstance(lsm, (int, float)) and isinstance(cur, (int, float)) and lsm > 0:
        delta = max(0, int(cur) - int(lsm))
        out["km_since"] = delta
        out["label_km"] = f"{delta:,} km"
    return out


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

def _sanitise_deal_int(value, field: str) -> Optional[int]:
    """Coerce a client-supplied price / cost input into a non-negative int
    ZAR value. Accepts int, float or numeric strings; strips whitespace,
    commas, spaces and a leading `R`. Returns None when the value is
    None/empty. Raises HTTPException on invalid values so the client sees
    a proper 400."""
    if value is None:
        return None
    if isinstance(value, bool):
        raise HTTPException(400, f"{field} must be a number")
    if isinstance(value, str):
        s = value.strip().replace(",", "").replace(" ", "")
        if s.upper().startswith("R"):
            s = s[1:]
        if s == "":
            return None
        try:
            value = float(s)
        except ValueError:
            raise HTTPException(400, f"{field} must be a number")
    if isinstance(value, (int, float)):
        f = float(value)
        if f != f or f in (float("inf"), float("-inf")) or f > 1e12:  # NaN/infinity crashed int() with a 500
            raise HTTPException(400, f"{field} must be a number")
        n = int(round(f))
        if n < 0:
            raise HTTPException(400, f"{field} must be zero or greater")
        return n
    raise HTTPException(400, f"{field} must be a number")


def _compute_deal_profit(deal: dict) -> dict:
    """Given a `deal` doc, return the derived P&L block used by both the
    API response and the PDF renderer. Values are None if we don't have
    enough info yet to compute them."""
    dealer_offer = deal.get("dealer_offer_zar")
    purchase = deal.get("purchase_price_zar")
    recon = deal.get("recon_cost_zar")
    sale = deal.get("sale_price_zar")
    cost_basis = None
    if isinstance(purchase, (int, float)):
        cost_basis = int(purchase) + int(recon or 0)
    profit = None
    margin_pct = None
    if cost_basis is not None and isinstance(sale, (int, float)):
        profit = int(sale) - cost_basis
        if int(sale) > 0:
            margin_pct = round((profit / int(sale)) * 100, 1)
    return {
        # Dealer's OWN pre-purchase offer to the seller. Distinct from
        # `purchase_price_zar` which is what they eventually paid — the
        # two often differ because of negotiation, discovered issues at
        # inspection, etc.
        "dealer_offer_zar": dealer_offer,
        "purchase_price_zar": purchase,
        "recon_cost_zar": recon,
        "sale_price_zar": sale,
        "cost_basis_zar": cost_basis,
        "profit_zar": profit,
        "margin_pct": margin_pct,
    }


# One HTTP client for PDF photo downloads, shared across requests (RPT-16: each photo used to open its own
# client, one after another, with up to 15 s each).
_PDF_HTTP_CLIENT: Optional[httpx.AsyncClient] = None


def _pdf_http() -> httpx.AsyncClient:
    global _PDF_HTTP_CLIENT
    if _PDF_HTTP_CLIENT is None or _PDF_HTTP_CLIENT.is_closed:
        _PDF_HTTP_CLIENT = httpx.AsyncClient(timeout=httpx.Timeout(10.0), limits=httpx.Limits(max_connections=12))
    return _PDF_HTTP_CLIENT


async def _prefetch_pdf_images(sub: dict) -> dict:
    """Download every photo a PDF may show, in parallel, so the builder waits for the slowest photo rather
    than the sum of all of them. Missing or failed photos map to None (the builder skips them)."""
    uris = [v for v in (sub.get("photos") or {}).values() if isinstance(v, str) and v.startswith(("http://", "https://"))]
    for key in ("reconditioning_items", "recon_items"):
        for item in sub.get(key) or []:
            if isinstance(item, dict) and isinstance(item.get("photo"), str) and item["photo"].startswith(("http://", "https://")):
                uris.append(item["photo"])
    uris = list(dict.fromkeys(uris))

    async def one(u):
        try:
            r = await _pdf_http().get(u)
            r.raise_for_status()
            return r.content
        except Exception as e:
            logger.warning("PDF image prefetch failed for %s: %s", u[:80], e)
            return None

    return dict(zip(uris, await asyncio.gather(*(one(u) for u in uris))))


# Bump when _build_valuation_pdf changes what it renders, so cached PDFs from older code are rebuilt.
VALUATION_PDF_VERSION = "2026-11-30"


def _compute_valuation_pdf_etag(
    sub: dict,
    reports: list,
    cover_offers: list,
    *,
    expired: bool,
    submitter: Optional[dict] = None,
    dealership: Optional[dict] = None,
) -> str:
    """Fingerprint of everything the valuation PDF is built from: the whole submission (minus the cache
    pointers themselves), its report orders, live cover offers, the submitter's user record and the
    dealership. Hashing the full inputs instead of a hand-kept field list means a new section, or data
    stored under a different field name (CarTrust lives under `reports.kredo_cartrust`), can't leave a
    stale PDF in the cache."""
    canonical = json.dumps(
        {
            "v": VALUATION_PDF_VERSION,
            "sub": {k: v for k, v in sub.items() if not k.startswith("pdf_cache_")},
            "reports": reports or [],
            "covers": cover_offers or [],
            "expired": expired,
            "submitter": submitter or {},
            "dealership": dealership or {},
        },
        sort_keys=True,
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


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


def _report_configuration() -> None:
    """Say at startup which integrations are switched off for lack of settings, so a missing key shows up in the
    System Log instead of as a silent failure later (ARCH-9). The test-only Turnstile bypass is an error if set."""
    groups = {
        "Email (Resend)": ("RESEND_API_KEY", "EMAIL_FROM_ADDRESS"),
        "AI market analysis (OpenAI)": ("OPENAI_API_KEY",),
        "AI vision / OCR (Gemini)": ("GEMINI_API_KEY",),
        "Photo storage (Cloudinary)": ("CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"),
        "Kredo market values and reports": ("KREDO_API_KEY",),
        "Anti-bot check on public forms (Turnstile)": ("TURNSTILE_SECRET",),
        "Android push (FCM)": ("FCM_SERVICE_ACCOUNT_FILE",),
        "iOS push (APNs)": ("APNS_KEY_FILE", "APNS_KEY_ID", "APNS_TEAM_ID"),
    }
    for name, keys in groups.items():
        missing = [k for k in keys if not os.environ.get(k) and not (k == "GEMINI_API_KEY" and os.environ.get("GOOGLE_API_KEY"))]
        if missing:
            logger.warning("%s is switched off: %s not set", name, ", ".join(missing))
    if os.environ.get("TURNSTILE_TEST_BYPASS_TOKEN"):
        logger.error("TURNSTILE_TEST_BYPASS_TOKEN is set: public forms accept a bypass token. Unset it outside tests.")


async def _merge_legacy_password_hash() -> None:
    """One password field (ARCH-6). Nothing reads the legacy `password_hashed` copy, so an account that only had
    it could not sign in: move it to `password_hash`, then remove the duplicate hash everywhere."""
    async for u in db.users.find({"password_hashed": {"$exists": True}}, {"_id": 0, "id": 1, "password_hash": 1, "password_hashed": 1}):
        fix: dict = {"$unset": {"password_hashed": ""}}
        if not u.get("password_hash") and u.get("password_hashed"):
            fix["$set"] = {"password_hash": u["password_hashed"]}
        await db.users.update_one({"id": u["id"]}, fix)


async def _seed_and_migrate():
    # Seed admin
    existing_admin = await db.users.find_one({"email": ADMIN_EMAIL.lower()})
    if not existing_admin:
        admin_doc = {
            "id": str(uuid.uuid4()),
            "email": ADMIN_EMAIL.lower(),
            "password_hash": await asyncio.to_thread(hash_password, ADMIN_PASSWORD),
            "role": "admin",
            "dealer_info": {"first_name": "TradeAPP", "last_name": "Admin", "phone": ""},
            "company_info": {"company_name": "TradeAPP", "company_address": ""},
            "created_at": now_utc(),
        }
        await db.users.insert_one(admin_doc)
        logger.info(f"Seeded admin: {ADMIN_EMAIL}")

    await _merge_legacy_password_hash()

    # -------- One-off Dealership migration (2026-07) --------
    # Every legacy dealer user gets its own single-user Dealership. New signups
    # already create their own on register. This is safe to run every startup
    # because it only touches users/subs that don't yet have `dealership_id`.
    # -------- Reward ledger indexes (2026-07) --------
    # Partial unique index guards against concurrent duplicate awards for the
    # same submission (belt-and-braces on top of the app-level idempotency
    # check inside `award_reward_point_for_submission`).
    try:
        await db.reward_ledger.create_index(
            [("sub_id", 1)],
            unique=True,
            partialFilterExpression={"type": "earn", "sub_id": {"$type": "string"}},
            name="uniq_earn_sub_id",
        )
    except Exception as e:
        logger.warning("reward_ledger index create failed (non-blocking): %s", e)
    # Referral-earn idempotency — one bonus point per submission per referrer.
    try:
        await db.reward_ledger.create_index(
            [("sub_id", 1)],
            unique=True,
            partialFilterExpression={"type": "referral_earn", "sub_id": {"$type": "string"}},
            name="uniq_referral_earn_sub_id",
        )
    except Exception as e:
        logger.warning("reward_ledger referral index create failed (non-blocking): %s", e)

    # -------- Public valuation indexes (2026-06) --------
    try:
        from routes.public_valuation import _ensure_indexes as _ensure_public_val_indexes
        await _ensure_public_val_indexes(db)
    except Exception as e:
        logger.warning("public_valuation index bootstrap failed (non-blocking): %s", e)
    # Lifetime referral codes must be unique per dealer. Sparse so
    # admins / legacy users without a code don't fight the index.
    try:
        await db.users.create_index(
            [("referral_code", 1)],
            unique=True,
            sparse=True,
            name="uniq_referral_code",
        )
    except Exception as e:
        logger.warning("users referral_code index create failed (non-blocking): %s", e)
    async for u in db.users.find({"role": "dealer", "dealership_id": {"$in": [None, ""]}}, {"_id": 0}):
        await _ensure_dealership_for_user(u)
    # Back-fill submissions that pre-date the dealership_id field.
    unmigrated = await db.submissions.count_documents({"dealership_id": {"$in": [None, ""]}})
    if unmigrated:
        logger.info("Migrating %d submissions to dealership_id …", unmigrated)
        async for s in db.submissions.find({"dealership_id": {"$in": [None, ""]}}, {"_id": 0, "id": 1, "dealer_id": 1}):
            dealer = await db.users.find_one({"id": s.get("dealer_id")}, {"_id": 0, "dealership_id": 1, "dealer_info": 1})
            if not dealer:
                # Orphaned submission — skip, admin can clean up manually
                continue
            fn = (dealer.get("dealer_info") or {}).get("first_name") or ""
            ln = (dealer.get("dealer_info") or {}).get("last_name") or ""
            jt = (dealer.get("dealer_info") or {}).get("job_title") or ""
            await db.submissions.update_one(
                {"id": s["id"]},
                {"$set": {
                    "dealership_id": dealer.get("dealership_id"),
                    "submitted_by_user_id": s.get("dealer_id"),
                    "submitted_by_name": (fn + " " + ln).strip() or None,
                    "submitted_by_job_title": jt or None,
                }},
            )

    # Seed the flat vehicle_specs collection. Prefer the Kredo flatfile
    # (`vehicle_specs_kredo.json`) when present — it's the real vehicle
    # dictionary. Fall back to the small mock seed otherwise.
    #
    # We tag every inserted row with `spec_source` so we can safely
    # replace the mock seed with the Kredo dataset at startup without
    # touching production dealer submissions.

    kredo_specs_path = KREDO_SPECS_PATH

    # -------------------------------------------------------------
    # Vehicle-spec startup strategy (Aug 2026).
    #
    # `vehicle_specs` is a reference-data collection (~22k rows from a
    # Kredo flat-file). To honour the "no destructive startup"
    # rule the collection is now handled as follows:
    #
    #   • Empty collection      → insert every row from the flat-file
    #                             (first-boot bootstrap; nothing to
    #                             destroy).
    #   • Non-empty collection  → NO-OP. We NEVER call `delete_many`
    #                             on startup. If the operator later
    #                             wants to refresh from a new flat-file
    #                             they run the admin endpoint
    #                             `POST /api/admin/vehicle-specs/reseed`
    #                             (documented in ADMIN_API.md).
    #
    # This means redeploys are always idempotent — the flat-file is
    # only touched when the collection is genuinely empty.
    # -------------------------------------------------------------

    async def _bootstrap_from_kredo() -> None:
        """First-boot bootstrap only — assumes an EMPTY collection."""
        rows = _read_kredo_specs()
        for r in rows:
            r["id"] = str(uuid.uuid4())
            r["spec_source"] = "kredo"
        # Batched insert — 22k rows in one call is fine, but chunk to keep
        # the wire payload sensible.
        BATCH = 2000
        for i in range(0, len(rows), BATCH):
            await db.vehicle_specs.insert_many(rows[i:i + BATCH])
        logger.info(f"Bootstrap-seeded {len(rows)} vehicle_specs rows from Kredo flatfile")

    try:
        total = await db.vehicle_specs.count_documents({})
        if kredo_specs_path.exists():
            if total == 0:
                # Empty collection → safe bootstrap. No delete required.
                await _bootstrap_from_kredo()
            else:
                logger.info(
                    "vehicle_specs already populated (%s rows) — skipping startup seed. "
                    "Use POST /api/admin/vehicle-specs/reseed to refresh from the flatfile.",
                    total,
                )
        elif total == 0:
            from vehicle_specs_seed import expand_specs
            rows = expand_specs()
            if rows:
                for r in rows:
                    r["id"] = str(uuid.uuid4())
                    r["spec_source"] = "mock"
                await db.vehicle_specs.insert_many(rows)
                logger.info(f"Seeded {len(rows)} mock vehicle spec rows")
    except Exception as e:
        logger.warning(f"vehicle_specs seed failed: {e}")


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
