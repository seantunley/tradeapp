"""The trial's settings, read from the environment each time (nothing is cached, so a test can change them)."""
import os
from urllib.parse import urlsplit

PLAN_CODE = "tradeapp_trial"

# The one table of what counts as usage, read from the audit trail. A record of `collection` becomes one Lago event
# `code`, for the dealership in `dealership_field`, with `property_field` (if any) sent as the event's `report_type`:
# - `counted_status` None: when the record is created (a submission, a cover placed);
# - otherwise: when its status first becomes one of these, by its insert or an update. An order is created as
#   "processing" or "pending" and a failed one is moved to the trash or marked failed (routes/vehicle_reports.py,
#   vin_reports.py, cartrust.py), so only a delivered report counts.
# One record is one event (transaction_id "<collection>:<record id>"), however often it is sent.
# The codes are also the billable metrics setup_lago.py creates.
MAPPING = {
    "submissions": {"code": "submission_created", "dealership_field": "dealership_id", "property_field": None,
                    "counted_status": None},
    "report_orders": {"code": "vehicle_report_ordered", "dealership_field": "dealership_id", "property_field": "type",
                      "counted_status": ("delivered",)},
    "vin_report_orders": {"code": "vin_report_ordered", "dealership_field": "dealership_id",
                          "property_field": "report_type", "counted_status": ("completed",)},
    "cover_offers": {"code": "cover_placed", "dealership_field": "agent_dealership_id", "property_field": None,
                     "counted_status": None},
}
METRIC_CODES = sorted(m["code"] for m in MAPPING.values())


def enabled() -> bool:
    """On only when switched on, with a valid https address, a key and the trial organisation's id, and never on the
    commercial service: a hosted server must say APP_STAGE=development."""
    return (os.environ.get("LAGO_TRIAL_ENABLED", "").strip().lower() == "true"
            and bool(api_url()) and bool(api_key()) and bool(organization_id()) and stage_allows())


def stage_allows() -> bool:
    """False on a hosted server that isn't the development one (core.config's own rule for testing features)."""
    from core import config as app
    return not (app._HOSTED and app.APP_STAGE != "development")


def api_url() -> str:
    """LAGO_API_URL when it is a plain https origin (a host, maybe a port, nothing else), else "". No http, no
    user:password@, no path, query or fragment: the key only ever goes, encrypted, to the host named. setup_lago.py
    uses this too."""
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


def organization_id() -> str:
    """The trial organisation's Lago id. Every pass checks Lago's key belongs to it before anything is sent."""
    return os.environ.get("LAGO_TRIAL_ORGANIZATION_ID", "").strip()


def webhook_key() -> bytes:
    return os.environ.get("LAGO_WEBHOOK_HMAC_KEY", "").strip().encode()


def dealerships() -> list[str]:
    """The allowlisted dealership ids. Empty (the default) sends nothing; there is no wildcard."""
    raw = os.environ.get("LAGO_TRIAL_DEALERSHIPS", "")
    return sorted({d.strip() for d in raw.split(",") if d.strip() and d.strip() != "*"})
