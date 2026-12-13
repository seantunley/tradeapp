"""Confirmed placement and repricing facts, including legacy cover versions."""
from core.cover_versions import cover_time, latest_revision, valid_cover_price


def cover_activity(cover: dict) -> tuple[dict | None, dict | None, bool]:
    created = cover_time(cover.get("created_at"))
    updated = cover_time(cover.get("updated_at"))
    original = cover.get("original_price_zar")
    if not valid_cover_price(original):
        original = None
        history = cover.get("history")
        first = history[0] if isinstance(history, list) and history else None
        if created and isinstance(first, dict) and cover_time(first.get("at")) == created:
            original = first.get("price_zar")
        elif created and created == updated and not history:
            original = cover.get("price_zar")
        if not valid_cover_price(original):
            original = None
    placed = {"kind": "placed", "at": created.isoformat(), "amount": original} if created else None
    revision, uncertain = latest_revision(cover)
    changed = None
    if revision:
        before, after = revision["from_zar"], revision["to_zar"]
        changed = {"kind": "raised" if after > before else "reduced", "at": revision["at"], "previous": before, "amount": after}
    return placed, changed, bool(placed and original is not None and not uncertain)
