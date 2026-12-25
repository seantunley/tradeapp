"""The billing module's settings, read from the environment each time (nothing is cached, so a test can change them).

Off unless BILLING_ENABLED=true and LAGO_API_URL (a plain https address) and LAGO_API_KEY are both set. No price, fee or
amount lives here: they are all set by an admin and stored (items.py)."""
import json
import os
from urllib.parse import urlsplit

PLAN_PREFIX = "tradeapp_monthly__"  # each payer has its own plan, PLAN_PREFIX + the payer id (Lago sets no limit on a code)
SUBSCRIPTION_NAME = "TradeApp monthly subscription"
TAX_CODE = "vat_za"
VAT_PERCENT = "15"  # South Africa's rate (owner, 11 December 2026); Lago adds it on the invoice
CURRENCY = "ZAR"
# Set on every Lago customer. Lago honours a customer's zone only with a licence: without one (development, 16 Dec 2026,
# #1206) it bills UTC calendar months, so a month ends at 02:00 SAST on the 1st. Code that reads Lago's periods takes the
# zone from the period itself, never from here.
TIMEZONE = "Africa/Johannesburg"
# Terms (owner, 11 December 2026): issued on the 1st, due on the 7th. Lago's due date is the issuing date plus the
# customer's net_payment_term (Invoices::CreateGeneratingService#payment_due_date), so 6 days.
NET_PAYMENT_TERM_DAYS = 6
REMIND_AFTER_DUE_DAYS = 7  # a second reminder on the 14th
SUSPEND_AFTER_DUE_DAYS = 14  # suspended on the 21st
WEBHOOK_PATH = "/api/billing/lago/webhook"
HOLD_MESSAGE = "Your account is on hold for an unpaid invoice. You can still view your vehicles and invoices."


def webhook_key() -> str:
    """The HMAC key Lago signs its webhooks with (the organisation's hmac_key, shown in Lago's developer settings). Kept
    in the host's variables only. Unset: every delivery is refused."""
    return os.environ.get("LAGO_WEBHOOK_HMAC_KEY", "").strip()


def webhook_url() -> str:
    """The public https address Lago posts to: the web app's own domain (the Cloudflare front passes /api through
    to the API server unchanged and uncached), ending in WEBHOOK_PATH. Unset or malformed: no endpoint is registered."""
    raw = os.environ.get("BILLING_WEBHOOK_URL", "").strip()
    u = urlsplit(raw)
    ok = u.scheme == "https" and u.hostname and "@" not in u.netloc and u.path == WEBHOOK_PATH and not u.query
    return raw if ok else ""


def admin_email() -> str:
    """The owner's billing address: payments received, overdue and suspended accounts, the daily summary."""
    return os.environ.get("BILLING_ADMIN_EMAIL", "").strip()


def payment_details() -> str:
    """How to pay, shown to a client on hold and in its notices (bank details: not a secret)."""
    return os.environ.get("BILLING_PAYMENT_DETAILS", "").strip()[:500]


SELLER_REQUIRED = ("legal_name", "vat_number", "registration_number", "address")


def seller() -> dict | None:
    """TradeAPP's own details for its tax invoices (#892), from BILLING_SELLER (JSON: legal_name, vat_number,
    registration_number, address, and optionally email, phone, bank {bank_name, account_holder, account_number,
    branch_code, account_type}, payment_note). None until every required field is set: no incomplete tax invoice."""
    raw = os.environ.get("BILLING_SELLER", "").strip()
    try:
        value = json.loads(raw) if raw else None
    except ValueError:  # silent-ok: an unreadable value counts as not set; invoice_docs tells the owner it is missing
        value = None
    if not isinstance(value, dict) or not all(str(value.get(k) or "").strip() for k in SELLER_REQUIRED):
        return None
    return value


def plan_code(payer: str) -> str:
    return PLAN_PREFIX + payer


def enabled() -> bool:
    return os.environ.get("BILLING_ENABLED", "").strip().lower() == "true" and bool(api_url()) and bool(api_key())


def api_url() -> str:
    """LAGO_API_URL when it is a plain https origin (a host, maybe a port, nothing else), else "". No http, no
    user:password@, no path, query or fragment: the key only ever goes, encrypted, to the host named."""
    raw = os.environ.get("LAGO_API_URL", "").strip().rstrip("/")
    try:
        u = urlsplit(raw)
        u.port  # noqa: B018 - raises on a malformed port
    except ValueError:
        return ""
    if u.scheme != "https" or not u.hostname or "@" in u.netloc or u.path or u.query or u.fragment:
        return ""
    return raw


def api_key() -> str:
    return os.environ.get("LAGO_API_KEY", "").strip()
