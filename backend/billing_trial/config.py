"""The trial's settings, read from the environment each time (nothing is cached, so a test can change them)."""
import os

PLAN_CODE = "tradeapp_trial"

# The one table of what counts as usage: an insert into `collection` (audit entry op "insert") becomes the Lago event
# `code`, for the dealership in `dealership_field` of the stored document, with `property_field` (if any) sent as
# the event's `report_type`. The codes are also the billable metrics setup_lago.py creates.
MAPPING = {
    "submissions": {"code": "submission_created", "dealership_field": "dealership_id", "property_field": None},
    "report_orders": {"code": "vehicle_report_ordered", "dealership_field": "dealership_id", "property_field": "type"},
    "vin_report_orders": {"code": "vin_report_ordered", "dealership_field": "dealership_id",
                          "property_field": "report_type"},
    "cover_offers": {"code": "cover_placed", "dealership_field": "agent_dealership_id", "property_field": None},
}


def enabled() -> bool:
    """On only when switched on and Lago's address and key are both set."""
    return (os.environ.get("LAGO_TRIAL_ENABLED", "").strip().lower() == "true"
            and bool(api_url()) and bool(api_key()))


def api_url() -> str:
    return os.environ.get("LAGO_API_URL", "").strip().rstrip("/")


def api_key() -> str:
    return os.environ.get("LAGO_API_KEY", "").strip()


def webhook_key() -> bytes:
    return os.environ.get("LAGO_WEBHOOK_HMAC_KEY", "").strip().encode()


def dealerships() -> list[str]:
    """The allowlisted dealership ids. Empty (the default) sends nothing; there is no wildcard."""
    raw = os.environ.get("LAGO_TRIAL_DEALERSHIPS", "")
    return sorted({d.strip() for d in raw.split(",") if d.strip() and d.strip() != "*"})
