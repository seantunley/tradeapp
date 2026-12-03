"""Small helpers shared across the backend: e-mail, timestamps, calendar months in South African time, the bundled
Kredo catalogue and the live ticker model."""
import json
import logging
import os
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from pydantic import BaseModel

from core.config import KREDO_SPECS_PATH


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


# South Africa has no daylight saving: a calendar month runs 00:00 SAST on the 1st to 00:00 SAST on the next 1st.
SAST = timezone(timedelta(hours=2), "SAST")


def month_bounds(year: int, month: int) -> tuple[datetime, datetime]:
    """A calendar month in SAST, as [start, end)."""
    start = datetime(year, month, 1, tzinfo=SAST)
    end = datetime(year + (month == 12), month % 12 + 1, 1, tzinfo=SAST)
    return start, end


def _read_kredo_specs() -> list:
    import gzip
    with gzip.open(KREDO_SPECS_PATH, "rt", encoding="utf-8") as f:
        return json.load(f)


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
