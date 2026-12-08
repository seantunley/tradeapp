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
        logging.getLogger(__name__).warning("RESEND_API_KEY / EMAIL_FROM_ADDRESS not set — skipping an email")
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


# Every time a person reads is SAST (owner, 8 December 2026, #671): stored times stay UTC; these turn one into what is
# shown. A stored time is ISO text ("Z" or no zone means UTC), epoch seconds or a datetime (naive means UTC).
def in_sast(value) -> Optional[datetime]:
    """A stored time in SAST, or None when it isn't one."""
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        d = value
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        d = datetime.fromtimestamp(value, timezone.utc)
    else:
        d = parse_iso(str(value).strip().replace("Z", "+00:00"))
        if d is None:
            return None
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).astimezone(SAST)


def sast_date(value, fallback: str = "") -> str:
    """'5 Dec 2026', the SAST date of a stored time; `fallback` (default "") when it isn't one."""
    d = in_sast(value)
    return f"{d.day} {d:%b %Y}" if d else fallback


def sast_datetime(value, fallback: str = "") -> str:
    """'5 Dec 2026 at 10:24 SAST' from a stored time; `fallback` (default "") when it isn't one."""
    d = in_sast(value)
    return f"{d.day} {d:%b %Y} at {d:%H:%M} SAST" if d else fallback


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


_WARNED: dict = {}
WARN_ONCE_EVERY_S = 3600.0
WARN_ONCE_KEYS = 2000


def warn_once(log: logging.Logger, key: str, message: str, *args) -> bool:
    """Log a WARNING for `key` at most once an hour. For a fault met on every read of the same record (a photo that
    won't decode, a date that won't parse): it must be said (nothing fails silently), but once, not per request.
    Bounded: the oldest keys go first. True when it logged."""
    import time
    now = time.monotonic()
    last = _WARNED.get(key)
    if last is not None and now - last < WARN_ONCE_EVERY_S:
        return False
    _WARNED.pop(key, None)
    while len(_WARNED) >= WARN_ONCE_KEYS:
        _WARNED.pop(next(iter(_WARNED)))
    _WARNED[key] = now
    log.warning(message, *args)
    return True
