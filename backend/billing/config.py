"""The billing module's settings, read from the environment each time (nothing is cached, so a test can change them).

Off unless BILLING_ENABLED=true and LAGO_API_URL (a plain https address) and LAGO_API_KEY are both set. No price, fee or
amount lives here: they are all set by an admin and stored (items.py)."""
import os
from urllib.parse import urlsplit

PLAN_PREFIX = "tradeapp_monthly__"  # each payer has its own plan, PLAN_PREFIX + the payer id (Lago sets no limit on a code)
SUBSCRIPTION_NAME = "TradeAPP monthly subscription"
TAX_CODE = "vat_za"
VAT_PERCENT = "15"  # South Africa's rate (owner, 11 December 2026); Lago adds it on the invoice
CURRENCY = "ZAR"
TIMEZONE = "Africa/Johannesburg"  # Lago's calendar months, and so the pro-rata days, are SAST ones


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
