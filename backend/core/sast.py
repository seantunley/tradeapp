"""Every time a person reads is SAST (owner, 8 December 2026, #671). Stored times stay UTC; these turn one into what
is shown. Counted in the stored PDFs' builder fingerprint (core/stored_documents BUILDER_FILES), so a change here
rebuilds them."""
from datetime import datetime, timezone
from typing import Optional

from core.util import SAST, parse_iso


# A stored time is ISO text ("Z" or no zone means UTC), epoch seconds or a datetime (naive means UTC).
def in_sast(value) -> Optional[datetime]:
    """A stored time in SAST, or None when it isn't one."""
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        d = value
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            d = datetime.fromtimestamp(value, timezone.utc)
        except (OverflowError, OSError, ValueError):  # nan, inf or out of range: not a time
            return None
    else:
        d = parse_iso(str(value).strip().replace("Z", "+00:00"))
        if d is None:
            return None
    try:
        return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).astimezone(SAST)
    except (OverflowError, ValueError):  # past datetime's range once moved to SAST (#672 review): not a time
        return None


def sast_date(value, fallback: str = "") -> str:
    """'5 Dec 2026', the SAST date of a stored time; `fallback` (default "") when it isn't one."""
    d = in_sast(value)
    return f"{d.day} {d:%b %Y}" if d else fallback


def sast_datetime(value, fallback: str = "") -> str:
    """'5 Dec 2026 at 10:24 SAST' from a stored time; `fallback` (default "") when it isn't one."""
    d = in_sast(value)
    return f"{d.day} {d:%b %Y} at {d:%H:%M} SAST" if d else fallback
