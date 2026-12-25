"""Configuration read from the environment at start-up (fails fast when a required secret is missing), shared
constants, and the application logger. Moved out of server.py (ARCH-5) so modules can use it without importing
the app."""
import logging
import os
from pathlib import Path

from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parents[1]  # backend/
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

# Production unless told otherwise, so a forgotten setting can never switch a safety check off. Local runs
# (npm run dev / test) set APP_ENV=development or test.
APP_ENVS = ("production", "development", "test")
APP_ENV = os.environ.get("APP_ENV", "production").strip().lower()
if APP_ENV not in APP_ENVS:  # a typo ("prod", "production ") must not quietly switch production checks off
    raise RuntimeError(f"APP_ENV must be one of {', '.join(APP_ENVS)}, not {APP_ENV!r}.")
IS_PRODUCTION = APP_ENV == "production"
# Which service this is, apart from how strictly it is configured: the hosted development server runs
# APP_ENV=production (every safety check on) with APP_STAGE=development, because it is not the commercial service.
# Only testing features read the stage (the ChatGPT subscription); no production check does. Production unless set.
APP_STAGES = ("production", "development")
APP_STAGE = os.environ.get("APP_STAGE", "").strip().lower() or "production"
if APP_STAGE not in APP_STAGES:
    raise RuntimeError(f"APP_STAGE must be one of {', '.join(APP_STAGES)}, not {APP_STAGE!r}.")
# Testing only: the listed accounts sign in with a password alone, and actions that need a recent passkey or
# authenticator code accept a recent password sign-in (core.auth.mfa_test_off). Everyone else still needs two-factor
# sign-in. Allowed locally (any account when no list is given) and on the hosted development server (APP_STAGE=
# development, list required); the commercial service refuses to start with it. Unset it and every session it gave
# ends at its next request.
MFA_TEST_OFF = os.environ.get("MFA_TEST_OFF", "").strip().lower() in ("1", "true", "yes", "on")
MFA_TEST_OFF_EMAILS = frozenset(e.strip().lower() for e in os.environ.get("MFA_TEST_OFF_EMAILS", "").split(",") if e.strip())
# Hosted: production mode, or any server Railway runs (whatever APP_ENV says), so a mistyped APP_ENV fails closed.
_HOSTED = IS_PRODUCTION or any(os.environ.get(k) for k in ("RAILWAY_ENVIRONMENT", "RAILWAY_PROJECT_ID", "RAILWAY_SERVICE_ID"))
if MFA_TEST_OFF and _HOSTED and APP_STAGE != "development":
    raise RuntimeError("MFA_TEST_OFF is for testing only: the commercial service must have two-factor sign-in.")
if MFA_TEST_OFF and _HOSTED and not MFA_TEST_OFF_EMAILS:
    raise RuntimeError("On a hosted server MFA_TEST_OFF needs MFA_TEST_OFF_EMAILS: the test accounts it applies to.")
# Cost controls are independent of security mode, and opt-in only.
from core import economy  # noqa: E402
APP_ECONOMY_MODE = economy.enabled()
# Threat detection (core/threat.py): "observe" (the default) records findings and restricts nobody; "enforce" also
# throttles, holds and locks. Anything else stops start-up.
THREAT_DETECTION_MODE = os.environ.get("THREAT_DETECTION_MODE", "observe").strip().lower()
if THREAT_DETECTION_MODE not in ("observe", "enforce"):
    raise RuntimeError(f"THREAT_DETECTION_MODE must be observe or enforce, not {THREAT_DETECTION_MODE!r}.")
_bypasses = [name for name, on in (
    ("TURNSTILE_TEST_BYPASS_TOKEN", bool(os.environ.get("TURNSTILE_TEST_BYPASS_TOKEN", "").strip())),
    ("KREDO_CARTRUST_SKIP_HMAC", os.environ.get("KREDO_CARTRUST_SKIP_HMAC", "").strip().lower() in ("1", "true", "yes")),
) if on]
if IS_PRODUCTION and _bypasses:
    raise RuntimeError(
        f"Refusing to start in production with test bypasses enabled: {', '.join(_bypasses)}. Unset them "
        "(or set APP_ENV=development for a local run)."
    )

DATABASE_URL = os.environ['DATABASE_URL']  # postgresql://...
# Production talks to the database only over TLS with the server's certificate checked (SEC-10), so a copied or
# mistyped connection string can't send queries and passwords in the clear.
def _verified_tls(url: str) -> bool:
    """Exactly one sslmode, and it is verify-full; no ssl/sslrootcert overrides that could weaken it."""
    from urllib.parse import parse_qs, urlsplit
    query = parse_qs(urlsplit(url).query, keep_blank_values=True)
    return query.get("sslmode") == ["verify-full"] and not ({"ssl", "sslcert", "sslkey", "sslrootcert"} & set(query))


if IS_PRODUCTION and not _verified_tls(DATABASE_URL):
    raise RuntimeError("In production DATABASE_URL must end with ?sslmode=verify-full (TLS with the certificate checked).")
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
# Earlier signing keys, still accepted (never used to sign) while their tokens run out after a rotation (SEC-05,
# core/jwt_keys.py). Comma-separated; empty normally.
JWT_PREVIOUS_SECRETS = [s.strip() for s in os.environ.get("JWT_PREVIOUS_SECRETS", "").split(",") if s.strip()]
# DS-05 (5 December 2026 audit): production refuses a signing key that is short, a placeholder or one repeated
# character, and two keys with the same key id. Length can't prove randomness: generate keys with
# `python -c "import secrets; print(secrets.token_urlsafe(48))"`.
_PLACEHOLDERS = ("changeme", "change-me", "change_me", "replace-me", "replace_me", "your-secret", "your_secret",
                 "placeholder", "example", "secret-key", "secret_key", "jwt_secret", "jwt-secret", "test-only")


def _weak_signing_key(key: str) -> bool:
    low = key.lower()
    return len(key) < 32 or len(set(key)) < 8 or any(p in low for p in _PLACEHOLDERS)


if IS_PRODUCTION:
    import hashlib
    _signing = [JWT_SECRET, *JWT_PREVIOUS_SECRETS]
    if any(_weak_signing_key(k) for k in _signing):  # never says which value, or any part of it
        raise RuntimeError("In production JWT_SECRET and every JWT_PREVIOUS_SECRETS entry must be a random value of at "
                           "least 32 characters, not a placeholder.")
    if len({hashlib.sha256(k.encode()).hexdigest()[:8] for k in _signing}) != len(_signing):  # core.jwt_keys.kid
        raise RuntimeError("In production JWT_SECRET and JWT_PREVIOUS_SECRETS must all be different keys (two share a "
                           "key id).")
# Sessions slide (owner, 9 Dec 2026): a token lasts the IDLE window, and the app renews it (POST /auth/renew) while the
# person is working, so someone busy is never signed out, and someone idle is, after a warning (the app asks "Stay signed
# in?" SESSION_WARN_SECONDS before). Before, a token was fixed at 12 hours (admins) or 7 days (dealers) from sign-in,
# however busy they were, and ended mid-work. Dealers: 1 hour idle. Admin, manager and group-manager (SEC-05, they can
# change every dealer's data): 30 minutes. Never longer than JWT_EXPIRES_IN, which remains the ceiling of any token.
# On a phone (owner, 25 Dec 2026, #1553) dealers and their managers have 12 hours; TradeAPP's own staff do not.
def _seconds(name: str, raw: str, default: int, low: int = 120) -> int:
    """A session length from the environment: a whole number of seconds, at least `low` (so a mistyped 0, a negative or
    text can't make every session end at once or never): otherwise the default, said in the log."""
    raw = (raw or "").strip()
    try:
        n = int(raw) if raw else default
    except ValueError:
        n = 0
    if n < low:
        logging.getLogger(__name__).warning("%s=%r is not a whole number of seconds of at least %s: using %s", name, raw, low, default)
        n = default
    return n


SESSION_IDLE_SECONDS = min(_seconds("SESSION_IDLE_SECONDS", os.environ.get("SESSION_IDLE_SECONDS", ""), 3600), JWT_EXPIRES_IN)
ADMIN_SESSION_SECONDS = min(_seconds("ADMIN_SESSION_SECONDS", os.environ.get("ADMIN_SESSION_SECONDS", ""), 1800), JWT_EXPIRES_IN)
PHONE_SESSION_SECONDS = min(_seconds("PHONE_SESSION_SECONDS", os.environ.get("PHONE_SESSION_SECONDS", ""), 43200), JWT_EXPIRES_IN)
# The "stay signed in?" warning comes this long before the end, never more than half the shortest window.
SESSION_WARN_SECONDS = min(_seconds("SESSION_WARN_SECONDS", os.environ.get("SESSION_WARN_SECONDS", ""), 300, low=30), min(SESSION_IDLE_SECONDS, ADMIN_SESSION_SECONDS, PHONE_SESSION_SECONDS) // 2)
ADMIN_EMAIL = os.environ.get('ADMIN_EMAIL', 'admin@tradeapp.co.za')
# Where dealer access requests and Support feedback are emailed (#211; today's address, owner's decision).
SUPPORT_EMAIL = os.environ.get("SUPPORT_EMAIL", "dave@fourbuy.co.za")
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
if IS_PRODUCTION and len(ADMIN_PASSWORD) < 12:  # the seeded admin follows the same rule as every password (SEC-08)
    raise RuntimeError("ADMIN_PASSWORD must be at least 12 characters in production.")

# Passkeys (WebAuthn). The relying party id is the domain passkeys belong to (tradeapp.co.za covers www. too) and
# the origins are every https address the web app is opened from. A passkey only works where both match, so
# production refuses to start without them; a local run defaults to localhost (Expo web on 8081).
WEBAUTHN_RP_ID = os.environ.get("WEBAUTHN_RP_ID", "").strip() or ("" if IS_PRODUCTION else "localhost")
WEBAUTHN_ORIGINS = [o.strip().rstrip("/") for o in os.environ.get("WEBAUTHN_ORIGINS", "").split(",") if o.strip()] or (
    [] if IS_PRODUCTION else ["http://localhost:8081", "http://localhost:3000"])
if IS_PRODUCTION and (not WEBAUTHN_RP_ID or not WEBAUTHN_ORIGINS or any(not o.startswith("https://") for o in WEBAUTHN_ORIGINS)):
    raise RuntimeError("In production WEBAUTHN_RP_ID (e.g. tradeapp.co.za) and WEBAUTHN_ORIGINS (comma-separated "
                       "https:// addresses of the web app) are required.")
# Encrypts authenticator-app secrets at rest: a Fernet key (32 random bytes, base64), separate from JWT_SECRET so
# either can be rotated alone. Production refuses to start without it; a local run derives one (core.mfa).
MFA_ENCRYPTION_KEY = os.environ.get("MFA_ENCRYPTION_KEY", "").strip()
if IS_PRODUCTION and not MFA_ENCRYPTION_KEY:
    raise RuntimeError("In production MFA_ENCRYPTION_KEY is required (generate one with: python -c \"from "
                       "cryptography.fernet import Fernet; print(Fernet.generate_key().decode())\").")
# Encrypts SA ID numbers and bank account numbers (SEC-03, core/field_crypto.py): base64 of 32 random bytes. Several,
# comma-separated, to rotate (the first encrypts, all decrypt). Production refuses to start without it.
FIELD_ENCRYPTION_KEYS = [k.strip() for k in os.environ.get("FIELD_ENCRYPTION_KEY", "").split(",") if k.strip()]
if IS_PRODUCTION and not FIELD_ENCRYPTION_KEYS:
    raise RuntimeError("In production FIELD_ENCRYPTION_KEY is required (generate one with: python -c \"import base64, "
                       "os; print(base64.b64encode(os.urandom(32)).decode())\").")


logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(name)s - %(levelname)s - %(message)s')
# httpx logs every outbound request's full URL at INFO, and some URLs are secrets: a web-push endpoint is the
# device's capability, and vendor URLs can carry keys (DS-03). Their warnings and errors still come through.
for _noisy in ("httpx", "httpcore"):
    logging.getLogger(_noisy).setLevel(logging.WARNING)
logger = logging.getLogger("server")  # the name every log line has always carried

# ============ Helpers ============
# How many days after a submission is CREATED before it archives (moves
# to read-only history + PDF gets a red "VALUATION EXPIRED" banner).
# The clock runs from `created_at` (raw submission date) not `priced_at`,
# so a dealer always has the same predictable window to record an
# outcome regardless of how quickly TradeAPP priced the car.
ARCHIVE_AFTER_DAYS = 30
# A loaded car is in the live feed (Give cover) for this many days from submission, unless its dealer chose another
# number, 1 to MAX_FEED_DAYS, when loading it (`feed_days` on the car, owner, #1063). A re-submitted car is a new
# submission, so it starts again. Covers given in that time stay valid after it, until the outcome (owner, #454).
COVER_FEED_DAYS = 14
MAX_FEED_DAYS = ARCHIVE_AFTER_DAYS  # a car that has archived takes no covers


# ============ TradeAPP Rewards ============
# 1 point per submission that becomes billable. 50 points redeems for a
# R500 Takealot voucher. Points are per USER (not per dealership).
REWARD_POINT_LABEL = "TradeApp Rewards"


def rewards_enabled() -> bool:
    """TradeAPP Rewards is a module switched on later (owner, 7 December 2026, #440): off unless REWARDS_ENABLED is
    set. Off, the rewards routes answer 404, no points are earned and the app shows no rewards (GET /api/app-config
    `features`); points and redemptions already recorded are left as they are. Read on every call, so the setting
    takes effect without a code change."""
    return os.environ.get("REWARDS_ENABLED", "").strip().lower() in ("1", "true", "yes")


def public_valuation_enabled() -> bool:
    """The public valuation form (routes/public_valuation.py) is off unless PUBLIC_VALUATION_ENABLED is set (#1459).
    No screen uses it, yet its routes took uploads, read licence discs and built PDFs for anyone without signing in.
    Off, every route of the module answers 404, the admin ones too; leads already stored are left as they are. Read on
    every call, so the setting takes effect without a code change."""
    return os.environ.get("PUBLIC_VALUATION_ENABLED", "").strip().lower() in ("1", "true", "yes")


def trading_desk_enabled() -> bool:
    return os.environ.get("TRADING_DESK_ENABLED", "").strip().lower() in ("1", "true", "yes")



REWARD_POINTS_PER_VOUCHER = 50
REWARD_VOUCHER_VALUE_ZAR = 500
REWARD_VOUCHER_PROVIDER = "Takealot"

# The Kredo vehicle catalogue shipped with the backend, gzip-compressed (ARCH-12: 8.5 MB as plain JSON; the raw
# 22 MB vendor workbook it is generated from now lives in data/, outside the deployed backend).
KREDO_SPECS_PATH = Path(os.environ.get("KREDO_SPECS_PATH") or ROOT_DIR / "vehicle_specs_kredo.json.gz")
