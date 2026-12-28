"""Which month's TransUnion guide a lookup asks for: the newest one that is out (#1593, owner 28 December 2026: trade and
retail are to be as accurate and up to date as they can be).

TransUnion brings the next month's guide out before the month ends, on no published day. The January 2027 guide was out
by 28 December 2026, while the calendar month still gave December's older price. A guide that isn't out yet answers
normally with every price "0" (tested 28 December 2026), so the lookups find it out themselves: from day FROM_DAY of a
month, a paid lookup asks for the next month's guide first when nobody did in the last CHECK_EVERY. A price means it is
out, and every lookup uses it from then on. No price means that lookup is asked again for this month's guide.

The cost: at most one extra paid lookup each CHECK_EVERY for the whole platform, only while cars are being looked up,
and none once the new guide is found. A car TransUnion has no price for in either guide says nothing about the new one,
so it gives the check back (unsure) and the next lookup makes it.

Which guide is used shows in the admin panel only, never to dealers (owner, 28 December 2026).

Kept in one `operations_settings` row: `month` (the newest guide found, "2027-01"), `found_at` and `checked_at` (when a
lookup last asked for the next one). Months compare as text.
"""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from typing import Optional

from core.db import db
from core.util import SAST, now_utc

ROW = "tu_guide"
# The day of the month from which the next guide is looked for. Above 31 never looks: the calendar month, as before.
FROM_DAY = int(os.environ.get("TU_NEXT_GUIDE_FROM_DAY", "20"))
CHECK_EVERY = timedelta(hours=4)


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _calendar() -> str:
    return f"{_now().astimezone(SAST):%Y-%m}"


def _after(month: str) -> str:
    y, m = map(int, month.split("-"))
    return f"{y + m // 12}-{m % 12 + 1:02d}"


async def _row() -> dict:
    return await db.operations_settings.find_one(
        {"id": ROW}, {"_id": 0, "month": 1, "found_at": 1, "checked_at": 1}) or {}


async def in_use() -> dict:
    """The guide lookups use now: `month`, `found_at` (None when it is simply the calendar month's) and `checked_at`,
    when a newer one was last looked for."""
    row, calendar = await _row(), _calendar()
    newest = row.get("month") or ""
    return {"month": max(calendar, newest), "found_at": row.get("found_at") if newest >= calendar else None,
            "checked_at": row.get("checked_at")}


def older(quote: dict, month: str) -> bool:
    """Whether a logged lookup's answer is from an older guide than `month`, the one in use: it is then asked again, not
    reused or accepted. A row from before the guide was kept is from the calendar month (UTC) it was looked up in."""
    return (quote.get("guide") or str(quote.get("timestamp") or "")[:7]) < month


async def plan() -> tuple[str, Optional[str]]:
    """(the guide to use, the next month's when this lookup is the one that tries it now, else None). The try is
    claimed by an update with a condition before anything is paid, so two lookups at once never both try."""
    now, row, calendar = _now(), await _row(), _calendar()
    month, upcoming, checked = max(calendar, row.get("month") or ""), _after(calendar), row.get("checked_at")
    if now.astimezone(SAST).day < FROM_DAY or month >= upcoming or (checked or "") > (now - CHECK_EVERY).isoformat():
        return month, None
    if not row:
        await db.operations_settings.update_one({"id": ROW}, {"$setOnInsert": {"id": ROW}}, upsert=True)
    claimed = await db.operations_settings.update_one(
        {"id": ROW, "checked_at": checked}, {"$set": {"checked_at": now.isoformat()}})  # None matches a missing one
    return month, upcoming if claimed.matched_count else None


async def found(month: str) -> None:
    """A lookup got a price from this month's guide: it is out."""
    await db.operations_settings.update_one({"id": ROW}, {"$set": {"month": month, "found_at": now_utc()}})


async def unsure() -> None:
    """The car that tried the next guide has no price in this month's either: the next lookup tries it."""
    await db.operations_settings.update_one({"id": ROW}, {"$set": {"checked_at": None}})
