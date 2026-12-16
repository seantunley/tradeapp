"""The parts of a car record a route reads when it needs only a few fields (#555). A whole record carries its photos,
the licence-disc photo, stored reports and supplier payloads (megabytes); an include projection is trimmed in Postgres
(docstore._read_col), so only the named fields leave the database. A route that checks access, status or the deal reads
`car_fields(*DEAL, ...)` with the fields it uses, and reads the rest only when it really needs it."""
from __future__ import annotations

# What the access checks read: core.tenancy.owns / in_scope and core.dealerships._can_access_submission.
ACCESS = ("id", "dealership_id", "dealer_id")
# What core.deals.deal_open, open_for_cover, feed_until and compute_bucket read.
DEAL = ("cover_relisted_at", "feed_days", "status", "deal", "retracted", "resubmit_in_progress", "created_at", "submitted_at", "priced_at", "declined_at")
# The car's name in a message (routes.cover._car_title, the cover pushes).
TITLE = ("reference", "year", "make_name", "model_name")


def car_fields(*fields: str) -> dict:
    """An include projection: the access fields plus `fields`."""
    return {"_id": 0, **dict.fromkeys((*ACCESS, *fields), 1)}
