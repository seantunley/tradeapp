"""Placement and actual price changes, derived from the stored cover versions."""
from datetime import datetime
from math import isfinite

from core.util import parse_iso

COVER_HISTORY_CAP = 50
PROJECTION = {"_id": 0, "created_at": 1, "updated_at": 1, "price_zar": 1,
              "history.at": 1, "history.price_zar": 1}


def cover_time(value) -> datetime | None:
    # A date without a clock cannot identify a placement or revision time.
    return parse_iso(value) if isinstance(value, str) and len(value.strip()) > 10 else None


def _price(value):
    return value if type(value) in (int, float) and isfinite(value) and value > 0 else None


def latest_revision(cover: dict) -> tuple[dict | None, bool]:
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


class ActivitySummary:
    def __init__(self):
        self.placed: datetime | None = None
        self.revised: datetime | None = None
        self.placement_incomplete = False
        self.revision_incomplete = False

    def add(self, cover: dict, revision: dict | None, uncertain: bool):
        placed = cover_time(cover.get("created_at"))
        revised = cover_time(revision["at"]) if revision else None
        if placed and (self.placed is None or placed > self.placed):
            self.placed = placed
        if revised and (self.revised is None or revised > self.revised):
            self.revised = revised
        self.placement_incomplete |= placed is None
        self.revision_incomplete |= uncertain

    def result(self, truncated: bool) -> dict:
        return {
            "latest_placed_at": self.placed.isoformat() if self.placed else None,
            "latest_revision_at": self.revised.isoformat() if self.revised else None,
            "placement_incomplete": self.placement_incomplete,
            "revision_incomplete": self.revision_incomplete,
            "truncated": truncated,
        }
