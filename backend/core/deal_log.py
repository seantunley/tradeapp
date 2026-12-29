"""The deal log (#829): one car's audit trail in plain words, for its dealership's managers.

Built from `audit_events`: every change to the submission, its covers and its report orders, plus downloads of its
PDFs. Only what this module names reaches a dealer. Each entry is translated through an allowlist, so a raw field
name, a data source's name, an email, an IP address or an ID number never does (owner, 11 Dec 2026):
- **who:** the person and their dealership. TradeAPP staff and automatic tasks show as "TradeAPP".
- **what:** the action, with old → new values for plain fields. Report contents are summarised, never printed.
- **where:** the device and browser only ("Chrome on Windows"), never the IP address.
- **when:** the time, stored UTC and shown in SAST by the app.

Cost: two indexed reads of the trail (`entity_id` in the car's ids; `path` in its download paths), with each
change projected to the allowlisted fields inside Postgres, so photos and report bodies are never read.
"""
from __future__ import annotations

import re
from typing import Any, Optional

import docstore
from core.db import db
from models.submission import area_word

MAX_ENTRIES = 1000
TRADEAPP = "TradeApp"

# Plain submission fields: label and how to show a value. Anything not named here is never shown by name.
_KM, _ZAR, _TEXT, _DATE, _BOOL, _AREA, _NONE = "km", "zar", "text", "date", "bool", "area", "none"
VEHICLE_FIELDS: dict[str, tuple[str, str]] = {
    "mileage": ("Mileage", _KM),
    "colour": ("Colour", _TEXT),
    "body_type": ("Body type", _TEXT),
    "province": ("Province", _TEXT),
    "overall_condition": ("Overall condition", _TEXT),
    "exterior_condition": ("Exterior condition", _TEXT),
    "interior_condition": ("Interior condition", _AREA),
    "mechanical_condition": ("Mechanical condition", _AREA),
    "cosmetic_condition": ("Cosmetic condition", _AREA),
    "history_condition": ("General condition", _AREA),
    "tyre_condition": ("Tyre condition", _TEXT),
    "windscreen_condition": ("Windscreen condition", _TEXT),
    "accident_damage": ("Accident damage", _TEXT),
    "accident_damage_types": ("Accident damage details", _NONE),
    "paint_quality": ("Paint quality", _TEXT),
    "paint_evidence": ("Paint photos", _NONE),
    "service_history": ("Service history", _TEXT),
    "last_service_date": ("Last service date", _DATE),
    "last_service_mileage": ("Last service mileage", _KM),
    "service_record": ("Services in the service book", _NONE),
    "service_plan_status": ("Service plan", _TEXT),
    "maintenance_plan_status": ("Maintenance plan", _TEXT),
    "factory_warranty": ("Factory warranty", _TEXT),
    "factory_warranty_status": ("Factory warranty", _TEXT),
    "license_number": ("Registration", _TEXT),
    "vin": ("VIN", _TEXT),
    "engine_number": ("Engine number", _NONE),
    "year": ("Year", _TEXT),
    "year_of_production": ("Year of production", _TEXT),
    "year_registered": ("Year registered", _TEXT),
    "make_name": ("Make", _TEXT),
    "model_name": ("Model", _TEXT),
    "derivative_name": ("Derivative", _TEXT),
    "fuel_type": ("Fuel type", _TEXT),
    "transmission": ("Transmission", _TEXT),
    "rim_size": ("Rim size", _TEXT),
    "mm_code": ("M&M code", _TEXT),
    "unseen": ("Vehicle unseen", _BOOL),
    "photos": ("Photos", _NONE),
    "reconditioning_items": ("Recon items", _NONE),
    "extras_fitted": ("Extras fitted", _NONE),
    "extras_other": ("Other extras", _NONE),  # typed by the dealer: summarised, never printed (#831 review)
    "marked_panels": ("Vehicle condition", _NONE),
    "panel_photo_ids": ("Inspection photos", _NONE),
    "reconditioning_total_zar": ("Recon total", _ZAR),
    "stock_number": ("Stock number", _NONE),  # typed by the dealer: summarised, never printed (#831 review)
    "list_until": ("Open for covers until", _DATE),
    "tu_values_trade": ("TransUnion trade value", _ZAR),
    "tu_values_retail": ("TransUnion retail value", _ZAR),
    "market_values": ("Market estimate", _NONE),
    "tyre_estimate": ("Tyre estimate", _NONE),
    "license_disk_data": ("Licence disc details", _NONE),
    "license_disk_photo": ("Licence disc photo", _NONE),
    "reports": ("Vehicle history reports", _NONE),
    "outvin_spec": ("Factory options", _NONE),
    "landrover_osh": ("Service history record", _NONE),
}
# Bookkeeping: never worth a line of its own.
_QUIET = {
    "updated_at", "thumbnail", "thumbnail_rev", "idempotency_key", "idempotency_details", "seed", "price_history", "tu_values_fetched_at", "tu_values_mm_code",
    "tu_values_found_by", "price_found_by", "tu_values_guide", "tu_values_adjusted", "tu_values_vin_match",
    "tu_values_list_price", "tu_values_raw", "tu_values_result_code", "tu_values_result_description", "tu_quote_id",
    "market_values_at", "market_analysis_at", "vehicle_insights_at", "tyre_estimate_at", "license_disk_history",
    "license_disk_info", "deal", "status", "submitted_at", "priced_at", "priced_by", "price", "price_source",
    "price_notes", "market_analysis", "vehicle_insights", "ad_blurb", "dealer_offer", "variant_manufacture_range",
    "registered_after_discontinued", "transferred_to_stock_at", "transferred_to_stock_by", "stock_item_id",
    "condition",  # worked out from the four areas, which have their own lines
    "condition_revision", "condition_edited_at", "body_panels_edited_at", "cover_revision", "cover_relisted_at",
    "report_car_id",
}
DEAL_FIELDS: dict[str, tuple[str, str]] = {
    "dealer_offer_zar": ("My Offer", _ZAR),
    "purchase_price_zar": ("Buy-in", _ZAR),
    "sale_price_zar": ("Agreed price", _ZAR),
    "final_price_zar": ("Final price", _ZAR),
    "recon_cost_zar": ("Recon cost", _ZAR),
    "no_deal_reason": ("No-deal reason", _TEXT),
}
COVER_STATUS = {"declined": "declined", "accepted": "accepted", "closed": "closed", "expired": "expired"}
# Report types as dealers know them (no data-source names).
REPORT_LABELS = {
    "kredo_cartrust": "Ownership, finance and microdot report", "cartrust": "Ownership, finance and microdot report",
    "outvin": "Factory options report", "bimmervin": "Factory options report", "vin_history": "VIN history report",
    "service_history": "Service history report", "landrover_osh": "Service history report",
    "kredo_vin_history": "Accident and claim history report",
}
_ON_CAR = {"kredo_cartrust": "Ordered an ownership, finance and microdot report",
           "cartrust": "Ordered an ownership, finance and microdot report",
           "kredo_vin_history": "Looked up the accident and claim history"}
DOWNLOADS = {
    "valuation.pdf": "Downloaded the Trust Report",
    "valuation-with-offer.pdf": "Downloaded the Trust Report + Offer",
    "valuation-dealer-file.pdf": "Downloaded the Dealer File",
    "reconditioning.pdf": "Downloaded the recon sheet",
}
COVER_DOWNLOAD = "Opened the Trust Report from Give cover"
AUTO_CLOSED = "Closed automatically, no outcome recorded"  # core.deals.auto_expire_pending_deal_outcomes

_PROJECTION = {
    "_id": 0, "at": 1, "event": 1, "collection": 1, "entity_id": 1, "op": 1, "path": 1, "details.status": 1, "details.kind": 1, "details.price_zar": 1, "details.reason": 1,
    "actor_type": 1, "actor_id": 1, "actor_name": 1, "actor_role": 1, "actor_dealership_id": 1, "user_agent": 1,
    "request_id": 1,
    "changed_fields": 1, "document.price_zar": 1, "document.amount": 1, "document.kind": 1, "document.status": 1, "document.type": 1,
    "document.state": 1, "document.report_type": 1, "document.agent_user_id": 1, "document.agent_dealership_id": 1,
    # Values only for fields shown with a value: photos, reports and other bodies stay in Postgres.
    **{f"changes.{k}": 1 for k, (_, kind) in VEHICLE_FIELDS.items() if kind != "none"},
    **{f"changes.{k}": 1 for k in ("deal", "status", "price_zar", "state", "amount", "active")},
}


def device(user_agent: Optional[str]) -> str:
    """"Chrome on Windows", "TradeAPP app on iPhone": the browser and system only, never an address."""
    ua = user_agent or ""
    if not ua:
        return ""
    system = ("iPhone" if "iPhone" in ua else "iPad" if "iPad" in ua else "Android" if "Android" in ua
              else "Windows" if "Windows" in ua else "Mac" if "Mac OS X" in ua or "Macintosh" in ua
              else "Linux" if "Linux" in ua else "")
    if re.search(r"Expo|okhttp|CFNetwork|Darwin/|TradeApp/|TradeAPP/", ua):
        return f"TradeApp app on {system}" if system else "TradeApp app"
    browser = ("Edge" if "Edg/" in ua else "Opera" if "OPR/" in ua else "Chrome" if "Chrome/" in ua or "CriOS/" in ua
               else "Firefox" if "Firefox/" in ua or "FxiOS/" in ua else "Safari" if "Safari/" in ua else "")
    return " on ".join(p for p in (browser, system) if p)


def _value(kind: str, value: Any) -> Optional[str]:
    if value is None or value == "" or value == []:
        return "none"
    if kind == _ZAR and isinstance(value, (int, float)) and not isinstance(value, bool):
        # Cents only when the amount has them (#831 review): R 850.10 → R 850.40 must not read R 850 → R 850.
        whole = round(value, 2) == round(value)
        return "R " + (f"{round(value):,}" if whole else f"{value:,.2f}").replace(",", " ")
    if kind == _KM and isinstance(value, (int, float)) and not isinstance(value, bool):
        return f"{round(value):,}".replace(",", " ") + " km"
    if kind == _BOOL:
        return "yes" if value else "no"
    if kind == _AREA:  # Good, Fair or Poor, as the dealer picked it (#1037)
        return area_word(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None
    if kind == _DATE and isinstance(value, str):
        return value[:10]
    if kind in (_TEXT, _KM, _ZAR) and isinstance(value, (str, int, float)) and not isinstance(value, bool):
        text = str(value).strip()
        return text if len(text) <= 60 else text[:57] + "…"
    return None


def _pair(change: Any) -> tuple[Any, Any]:
    if isinstance(change, (list, tuple)) and len(change) == 2:
        return change[0], change[1]
    if isinstance(change, dict) and ("old" in change or "new" in change):
        return change.get("old"), change.get("new")
    return None, change


def _lc(label: str) -> str:
    """"Mileage" → "mileage" mid-sentence; names and codes (VIN, M&M code, TransUnion, My Offer) keep their case."""
    first = label.split()[0]
    return label if first.isupper() or first in ("TransUnion", "My", "M&M") else label[0].lower() + label[1:]


def _ordered(label: str) -> str:
    """"Ordered a factory options report", "Ordered an ownership … report", "Ordered a VIN history report"."""
    first = label.split(" ", 1)[0]
    text = label if first.isupper() else label[0].lower() + label[1:]
    return f"Ordered {'an' if first[0] in 'AEIOU' and not first.isupper() else 'a'} {text}"


def _field_line(label: str, kind: str, old: Any, new: Any) -> tuple[str, Optional[str]]:
    a, b = (_value(kind, old), _value(kind, new)) if kind != _NONE else (None, None)
    if a is None or b is None or (kind == _AREA and a == b):
        return f"Updated {_lc(label)}", None
    if a == "none":
        return f"Set {_lc(label)}", b
    if b == "none":
        return f"Cleared {_lc(label)}", a
    return f"Changed {_lc(label)}", f"{a} → {b}"


class _Names:
    """People, dealerships and covers named in the log, read once per request."""

    def __init__(self, users: dict, dealerships: dict, covers: dict, home: dict, external: frozenset = frozenset()):
        self.users, self.dealerships, self.covers, self.home = users, dealerships, covers, home
        self.external = external  # ids of the car's external covers (#1478)

    def cover(self, cover_id: Optional[str]) -> str:
        c = self.covers.get(cover_id or "") or {}
        who = [p for p in (c.get("person"), c.get("dealership")) if p]
        return " · ".join(who) or "a covering dealer"


async def _names(covers: list[dict], entries: list[dict]) -> _Names:
    from routes.cover import _agent_display_name

    user_ids = {c.get("agent_user_id") for c in covers} | {e.get("actor_id") for e in entries if e.get("actor_type") == "user"}
    user_ids.discard(None)
    dealership_ids = {c.get("agent_dealership_id") for c in covers} | {e.get("actor_dealership_id") for e in entries}
    dealership_ids.discard(None)
    name = {"_id": 0, "id": 1, "name": 1}
    people, named_there, homes = await docstore.read_together(db, [
        ("users", {"id": {"$in": sorted(user_ids)}}),
        ("dealerships", {"id": {"$in": sorted(dealership_ids)}}),
        ("dealerships", {"id": docstore.Via(0, "dealership_id")}),
    ], projections=[{"_id": 0, "id": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1, "email": 1,
                     "dealership_id": 1}, name, name])
    users = {u["id"]: u for u in people}
    dealerships = {d["id"]: d.get("name") for d in [*named_there, *homes]}
    by_cover = {}
    for c in covers:
        agent = users.get(c.get("agent_user_id"))
        by_cover[c["id"]] = {
            "person": _agent_display_name(agent) if agent else None,
            "dealership": dealerships.get(c.get("agent_dealership_id") or (agent or {}).get("dealership_id")),
        }
    named = {uid: _agent_display_name(u) for uid, u in users.items()}
    # A person's own dealership, for older trail entries that didn't record the acting dealership.
    home = {uid: u.get("dealership_id") for uid, u in users.items()}
    return _Names(named, dealerships, by_cover, home)


def _who(entry: dict, names: _Names) -> tuple[str, Optional[str]]:
    if entry.get("actor_type") != "user" or entry.get("actor_role") == "admin":
        return TRADEAPP, None
    person = names.users.get(entry.get("actor_id")) or (entry.get("actor_name") or "").split("@")[0] or "A dealer"
    return person, names.dealerships.get(entry.get("actor_dealership_id") or names.home.get(entry.get("actor_id")))


def _deal_lines(old: dict, new: dict, names: _Names) -> list[tuple[str, Optional[str]]]:
    old, new = old or {}, new or {}
    lines: list[tuple[str, Optional[str]]] = []
    if old.get("done") != new.get("done"):
        if new.get("done") is True:
            buyer = new.get("buyer") or {}
            to = (f"sold to {names.cover(buyer.get('cover_id'))}" if buyer.get("kind") == "cover"
                  else "sold to a dealer outside TradeApp" if buyer.get("kind") == "outside"
                  else "kept for stock" if buyer.get("kind") == "stock" else None)
            lines.append(("Recorded the outcome: Deal done", to))
        elif new.get("done") is False and new.get("auto_expired") is True:
            lines.append((AUTO_CLOSED, None))
        elif new.get("done") is False:
            lines.append(("Recorded the outcome: No deal", new.get("no_deal_reason") or None))
        else:
            lines.append(("Opened the outcome again", None))
    elif new.get("done") is True and (old.get("buyer") or {}) != (new.get("buyer") or {}):
        buyer = new.get("buyer") or {}
        lines.append(("Changed the buyer", names.cover(buyer.get("cover_id")) if buyer.get("kind") == "cover"
                      else "A dealer outside TradeApp" if buyer.get("kind") == "outside" else "Kept for stock"))
    for key, (label, kind) in DEAL_FIELDS.items():
        if key == "no_deal_reason" and old.get("done") != new.get("done"):
            continue
        if old.get(key) != new.get(key):
            lines.append(_field_line(label, kind, old.get(key), new.get(key)))
    return lines


def _external_cover(op: str, changes: dict, document: dict) -> list[tuple[str, Optional[str], str]]:
    """An outside dealer's cover on the car (#1478). The dealer is never named: the log has no contact details."""
    if op == "insert":
        return [("Added an external cover", _value(_ZAR, document.get("amount")), "covers")]
    if "active" in changes and _pair(changes["active"])[1] is False:
        return [("Removed an external cover", None, "covers")]
    lines = []
    if "amount" in changes:
        old, new = _pair(changes["amount"])
        lines.append(("Changed an external cover", f"{_value(_ZAR, old)} → {_value(_ZAR, new)}", "covers"))
    what = {"pending": "Asked an outside dealer to confirm their cover", "matched": "An outside dealer confirmed their cover",
            "review": "An outside dealer didn't confirm their cover",
            "withdrawn": "An external cover request was stopped"}.get(_pair(changes["state"])[1] if "state" in changes else None)
    return [*lines, (what, None, "covers")] if what else lines


def _translate(entry: dict, names: _Names) -> list[tuple[str, Optional[str], str]]:
    """(what, detail, kind) lines for one trail entry; empty when it has nothing a dealer needs."""
    collection, op = entry.get("collection"), entry.get("op") or (entry.get("event") or "").rsplit(".", 1)[-1]
    changes = entry.get("changes") or {}
    if entry.get("event") == "cover.cancelled":
        who = names.cover(entry.get("entity_id"))
        details = entry.get("details") or {}
        what = "details" if details.get("reason") == "vehicle details changed" else "condition"  # an edited vehicle, #1117
        return [(f"Cover from {who} cancelled because the vehicle {what} changed", _value(_ZAR, details.get("price_zar")), "covers")]
    if entry.get("event") == "api.request":
        status = (entry.get("details") or {}).get("status")
        if status and int(status) >= 400:
            return []
        path = entry.get("path") or ""
        if path.startswith("/api/cover/"):
            return [(COVER_DOWNLOAD, None, "documents")]
        what = DOWNLOADS.get(path.rsplit("/", 1)[-1])
        return [(what, None, "documents")] if what else []
    # One entry per purchase (#831 review). The ownership report is ordered on the car itself (cartrust.py) and has
    # no report_orders row; the accident and claim history names every lookup on the car, the first and each later
    # one, while its report_orders row is written once and only refreshed. Every other report's report_orders
    # insert says "Ordered".
    if entry.get("event") == "report.ordered" and collection == "submissions":
        return [(what, None, "reports")] if (what := _ON_CAR.get((entry.get("details") or {}).get("kind"))) else []
    if collection == "outside_sales" and entry.get("entity_id") in names.external:
        return _external_cover(op, changes, entry.get("document") or {})
    if collection == "outside_sales":
        status = _pair(changes["state"])[1] if "state" in changes else (entry.get("document") or {}).get("state")
        what = {"pending": "Requested outside sale confirmation", "matched": "Buyer confirmed purchase and price",
                "review": "Outside sale needs review", "withdrawn": "Withdrew outside sale request",
                "unrequested": "Saved external buyer"}.get(status)
        return [(what, None, "deal")] if what else []
    if collection == "submissions":
        if op == "insert":
            return [("Submitted the vehicle", None, "vehicle")]
        if op == "delete":
            return [("Deleted the valuation", None, "vehicle")]
        lines: list[tuple[str, Optional[str], str]] = []
        if "status" in changes:
            _, status = _pair(changes["status"])
            what = {"priced": "Completed the checks", "declined": "Declined the valuation",
                    "pending": "Sent the vehicle for checks"}.get(status)
            if what:
                lines.append((what, None, "checks"))
        if "deal" in changes:
            old, new = _pair(changes["deal"])
            lines += [(w, d, "deal") for w, d in _deal_lines(old if isinstance(old, dict) else {}, new if isinstance(new, dict) else {}, names)]
        other = 0
        for key in entry.get("changed_fields") or list(changes):
            top = key.split(".")[0]
            if top in VEHICLE_FIELDS:
                label, kind = VEHICLE_FIELDS[top]
                pair = _pair(changes[top]) if top in changes else (None, None)
                lines.append((*_field_line(label, kind if top in changes else _NONE, *pair), "vehicle"))
            elif top not in _QUIET:
                other += 1
        if other:
            lines.append(("Updated other vehicle details", None, "vehicle"))
        # One line per field, even when a field shows under both changes and changed_fields.
        seen, unique = set(), []
        for line in lines:
            if line[0] + str(line[1]) not in seen:
                seen.add(line[0] + str(line[1]))
                unique.append(line)
        return unique
    if collection == "cover_offers":
        who = names.cover(entry.get("entity_id"))
        if op == "insert":
            doc = entry.get("document") or {}
            return [("Placed a cover", _value(_ZAR, doc.get("price_zar")), "covers")]
        if op == "delete":
            return [(f"Removed the cover from {who}", None, "covers")]
        lines = []
        if "price_zar" in changes:
            old, new = _pair(changes["price_zar"])
            if isinstance(old, (int, float)) and isinstance(new, (int, float)) and old != new:
                lines.append(("Raised the cover" if new > old else "Reduced the cover", f"{_value(_ZAR, old)} → {_value(_ZAR, new)}", "covers"))
        if "status" in changes:
            _, status = _pair(changes["status"])
            if status == "declined":
                lines.append((f"Declined the cover from {who}", None, "covers"))
            elif status in COVER_STATUS:
                lines.append((f"Cover from {who} {COVER_STATUS[status]}", None, "covers"))
            elif status == "active":
                lines.append((f"Cover from {who} reopened", None, "covers"))
        if "note" in changes or "terms" in changes:
            lines.append(("Updated the cover's note", None, "covers"))
        return lines
    if entry.get("event") == "cover.expired":
        return [(f"Cover from {names.cover(entry.get('entity_id'))} expired", None, "covers")]
    if collection == "report_orders":
        doc = entry.get("document") or {}
        kind = doc.get("type") or doc.get("report_type") or ""
        if op == "insert":
            return [] if kind in _ON_CAR else [(_ordered(REPORT_LABELS.get(kind, "Vehicle history report")), None, "reports")]
        if "status" in changes:
            _, status = _pair(changes["status"])
            if status in ("delivered", "complete", "completed"):
                return [("A vehicle history report arrived", None, "reports")]
            if status in ("failed", "error"):
                return [("A vehicle history report could not be completed", None, "reports")]
        return []
    return []


def _auto_closed(entry: dict) -> bool:
    if entry.get("collection") != "submissions" or "deal" not in (entry.get("changes") or {}):
        return False
    old, new = _pair(entry["changes"]["deal"])
    old, new = (d if isinstance(d, dict) else {} for d in (old, new))
    return new.get("done") is False and new.get("auto_expired") is True and old.get("done") is None


async def deal_log(sub: dict) -> dict:
    """Every entry for this car, oldest first: {at, who, dealership, what, detail, kind, device}."""
    sub_id = sub["id"]
    covers, orders, outside = await docstore.read_together(db, [
        ("cover_offers", {"submission_id": sub_id}), ("report_orders", {"submission_id": sub_id}),
        ("outside_sales", {"submission_id": sub_id, "kind": "cover"}),
    ], projections=[{"_id": 0, "id": 1, "agent_user_id": 1, "agent_dealership_id": 1}, {"_id": 0, "id": 1}, {"_id": 0, "id": 1}])
    external = frozenset(r["id"] for r in outside)
    ids = [sub_id, *(c["id"] for c in covers), *(o["id"] for o in orders), *sorted(external)]
    paths = [f"/api/submissions/{sub_id}/{name}" for name in DOWNLOADS] + [f"/api/cover/submissions/{sub_id}/trust-report.pdf"]
    changes, downloads = await docstore.read_together(db, [
        ("audit_events", {"entity_id": {"$in": ids}}),
        ("audit_events", {"event": "api.request", "path": {"$in": paths}}),
    ], projections=[_PROJECTION, _PROJECTION])
    # Newest first, so a capped log keeps the latest entries; shown oldest first.
    changes, downloads = (docstore._sorted(rows, [("at", -1)])[:MAX_ENTRIES] for rows in (changes, downloads))
    entries = sorted([*changes, *downloads], key=lambda e: e.get("at") or "")
    truncated = len(changes) >= MAX_ENTRIES or len(downloads) >= MAX_ENTRIES
    names = await _names(covers, entries)
    names.external = external
    out = []
    # A car's automatic close used to be recorded under whoever's screen set it off, with the covers it closed (#1499).
    # Those entries share that person's request: they are shown as TradeAPP's, as the newer ones are recorded.
    closed_itself = {e["request_id"] for e in entries if e.get("request_id") and _auto_closed(e)}
    for entry in entries:
        automatic = entry.get("request_id") in closed_itself and (_auto_closed(entry) or entry.get("collection") == "cover_offers")
        who, dealership = (TRADEAPP, None) if automatic else _who(entry, names)
        for what, detail, kind in _translate(entry, names):
            out.append({"at": entry.get("at"), "who": who, "dealership": dealership, "what": what, "detail": detail,
                        "kind": kind, "device": device(entry.get("user_agent")) if who != TRADEAPP else ""})
    return {"entries": out[-MAX_ENTRIES:], "truncated": truncated or len(out) > MAX_ENTRIES}
