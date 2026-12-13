"""Placement and actual price changes, derived from the stored cover versions."""
from datetime import datetime

from core.cover_versions import cover_time, latest_revision  # noqa: F401 (cover book API)

COVER_HISTORY_CAP = 50
PROJECTION = {"_id": 0, "created_at": 1, "updated_at": 1, "price_zar": 1,
              "history.at": 1, "history.price_zar": 1, "last_price_change": 1}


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
