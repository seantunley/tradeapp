"""Small helpers shared across the backend: e-mail, timestamps, calendar months in South African time, the bundled
Kredo catalogue and the live ticker model."""
import json
import logging
from threading import Lock
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

from pydantic import BaseModel

from core.config import KREDO_SPECS_PATH


async def send_email(*, to: str, subject: str, html: str, text: Optional[str] = None, queued: bool = False) -> bool:
    """Send one email through the email provider chosen in the cockpit. No attachments: link a PDF in the HTML
    instead. `text` is the plain-text part (default: the HTML's text, links kept).
    - Default: True when the provider took it, else False; never raises (notifications.dispatch.send_email_now).
    - queued=True, for an outbox sender: the outcome in the outbox's terms, Retry, Failed or held
      (notifications.dispatch.send_email_queued), so an email that may have gone is never sent twice."""
    from notifications import dispatch
    send = dispatch.send_email_queued if queued else dispatch.send_email_now
    return await send(to=to, subject=subject, html=html, text=text)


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


_WARNED: dict = {}
_WARNED_LOCK = Lock()
WARN_ONCE_EVERY_S = 3600.0
WARN_ONCE_KEYS = 2000


def warn_once(log: logging.Logger, key: str, message: str, *args) -> bool:
    """Log a WARNING for `key` at most once an hour. For a fault met on every read of the same record (a photo that
    won't decode, a date that won't parse): it must be said (nothing fails silently), but once, not per request.
    Bounded: the oldest keys go first. True when it logged."""
    import time
    with _WARNED_LOCK:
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
