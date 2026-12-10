"""Confirmed placement and repricing facts, including legacy cover versions."""
from math import isfinite

from core.util import parse_iso


def valid_cover_price(value) -> bool:
    return isinstance(value, (float, int)) and not isinstance(value, bool) and value > 0 and (isinstance(value, int) or isfinite(value))


def cover_activity(cover: dict) -> tuple[dict | None, dict | None, bool]:
    created = parse_iso(cover.get("created_at"))
    updated_raw = cover.get("updated_at")
    updated = parse_iso(updated_raw) if updated_raw else created
    history = cover.get("history")
    versions = [row for row in history if isinstance(row, dict)] if isinstance(history, list) else []
    points = [(parse_iso(row.get("at")), row.get("price_zar")) for row in versions]
    points = sorted((at, price) for at, price in points if at and valid_cover_price(price)
                    and (created is None or at >= created) and (updated is None or at <= updated))
    original = cover.get("original_price_zar")
    if not valid_cover_price(original):
        original = next((price for at, price in points if at == created), None)
        if original is None and created == updated and valid_cover_price(cover.get("price_zar")):
            original = cover["price_zar"]
    placement = {"kind": "placed", "at": created.isoformat(), "amount": original} if created else None
    recorded = cover.get("last_price_change")
    latest = None
    if isinstance(recorded, dict):
        at, before, amount = parse_iso(recorded.get("at")), recorded.get("previous"), recorded.get("amount")
        if at and valid_cover_price(before) and valid_cover_price(amount) and before != amount:
            latest = {"kind": "raised" if amount > before else "reduced", "at": at.isoformat(), "previous": before, "amount": amount}
    if updated and valid_cover_price(cover.get("price_zar")):
        points.append((updated, cover["price_zar"]))
    for (before_at, before), (at, amount) in zip(points, points[1:]):
        if at > before_at and amount != before and (latest is None or at > parse_iso(latest["at"])):
            latest = {"kind": "raised" if amount > before else "reduced", "at": at.isoformat(), "previous": before, "amount": amount}
    complete = bool(created and updated and updated >= created and original is not None and (
        created == updated or (latest is not None and isinstance(recorded, dict))
        or (points and points[0][0] == created and len(points) == len(versions) + 1)
    ))
    return placement, latest, complete
