"""Placement and actual price changes, derived from the stored cover versions."""
from datetime import datetime
from math import isfinite

from core.util import parse_iso


def cover_time(value) -> datetime | None:
    # A date without a clock cannot identify a placement or revision time.
    return parse_iso(value) if isinstance(value, str) and len(value.strip()) > 10 else None


def _price(value):
    return value if type(value) in (int, float) and value > 0 and (type(value) is int or isfinite(value)) else None


def valid_cover_price(value):
    return _price(value) is not None


def latest_revision(cover: dict) -> tuple[dict | None, bool]:
    revision, uncertain = _history_revision(cover)
    stored = cover.get("last_price_change")
    if not isinstance(stored, dict):
        return revision, uncertain
    at = cover_time(stored.get("at"))
    placed, updated = cover_time(cover.get("created_at")), cover_time(cover.get("updated_at"))
    before, after = _price(stored.get("previous")), _price(stored.get("amount"))
    if not at or not placed or not updated or not placed < at <= updated or before is None or after is None or before == after:
        return revision, uncertain
    if revision and cover_time(revision["at"]) > at:
        return revision, uncertain
    return {"at": at.isoformat(), "from_zar": before, "to_zar": after}, False


def _history_revision(cover: dict) -> tuple[dict | None, bool]:
    """Latest confirmed change and whether a more recent change could be unrecorded.

    History is saved in version order. Each record's time belongs to that version, so a change is dated
    at the succeeding version. Never jump over an unknown amount or stamp a change with a renewal's time.
    """
    placed, updated = cover_time(cover.get("created_at")), cover_time(cover.get("updated_at"))
    history = cover.get("history")
    if not isinstance(history, list) or not history:
        return None, not placed or updated != placed or (history is not None and not isinstance(history, list))

    successor = (_price(cover.get("price_zar")), updated)
    uncertain = False
    for version in reversed(history):
        prior = (_price(version.get("price_zar")), cover_time(version.get("at"))) if isinstance(version, dict) else (None, None)
        before, earlier = prior
        after, at = successor
        if before is None or after is None:
            uncertain = True
        elif before != after:
            if at and earlier and at > earlier and (not placed or earlier >= placed) and (not updated or at <= updated):
                return {"at": at.isoformat(), "from_zar": before, "to_zar": after}, uncertain
            uncertain = True
        successor = prior

    # The first retained version may not be the first offer. In particular, a tail of renewals can't tell
    # us whether a price changed before the history cap.
    return None, uncertain or not placed or successor[1] != placed
