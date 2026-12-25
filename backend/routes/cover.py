"""Cover Offers routes (Pricing Agents).

Extracted from `backend/server.py` on 2026-08-09 as the fourth
proof-of-concept in the Phase 2 route-splitting effort.

A pricing-agent is a special dealer who can price other dealers'
submissions. Their offers ("covers") are binding-subject-to-inspection,
billed R10 per cover placed. The TradeAPP admin Offer / admin_pricing
are stripped from what they see so they price without anchoring.

Owns 8 routes:
    * PATCH  /admin/users/{user_id}/pricing-agent     (admin toggle)
    * GET    /cover/declined-submissions
    * GET    /cover/submissions
    * POST   /cover/submissions/{sub_id}/decline
    * DELETE /cover/submissions/{sub_id}/decline
    * GET    /cover/submissions/{sub_id}
    * POST   /submissions/{sub_id}/covers             (place a cover offer)
    * GET    /submissions/{sub_id}/covers             (list covers on a sub)

`_sanitise_sub_for_pricing_agent` and
`require_pricing_agent` are exported here (via `__all__`) so `server.py`
can re-import them for the non-cover code path that also references
`_sanitise_sub_for_pricing_agent` (the pricing-agent submission-view).
"""

from __future__ import annotations

import hashlib
import hmac
import json
from core.car_name import car_name
import uuid
from collections import Counter
from contextlib import nullcontext

from pymongo.errors import DuplicateKeyError
from datetime import datetime, timedelta, timezone
from typing import Annotated, Any, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StrictInt

# Late-import from `server` — safe because by the time this module is
# imported (at the bottom of `server.py`), the parent module has fully
# defined every name we pull in below.
from core.auth import is_manager, is_cover_agent, get_current_user, require_admin
from core.config import JWT_SECRET, logger
from core.db import db
from core.read_pair import read_pair
from core.cover_certificates import eligible_cover
from core.car_fields import DEAL, TITLE, car_fields
from core.deals import deal_open, open_for_cover
from core.vehicle_page import DeadlinePage, deadline_ids
from core.list_thumbnails import reuse_thumbnails
from core.report_catalog import shown_orders
from core import business_events, cover_activity, cover_browse, cover_pages, cover_picks, cover_view, live_changes, user_photos
import docstore
from docstore.query import NUL_ROWS, string_key
import notifications
from core.tenancy import LIVE_FIELDS, OFF_SQL, dealership_scope, in_scope, live, off_dealerships, owns, visible_dealerships, write_guard
from core.dealerships import ALL_REFUSED
from core.stored_documents import TRUST_REPORT_KINDS, submissions_with_trust_report
from core.util import now_utc
from core.desk_cover_activity import cover_activity as desk_offer_activity
from routes.security_operators import step_up
from services.kredo_support import PLATE_INPUT_FIELDS, _extract_plate_from_license_disk


router = APIRouter()


def _sanitise_sub_for_pricing_agent(sub: dict, agent_id: Optional[str] = None) -> dict:
    """The submission as a cover agent from another dealership may see it: an explicit allowlist (core/cover_view)."""
    return cover_view.for_cover_agent(sub, agent_id)


def _agent_report_orders(reports: list, agent_id: Optional[str]) -> list:
    """Vehicle reports the owner ordered, without who ordered them; other agents' cover entries removed."""
    return cover_view.report_orders(reports, agent_id)


@router.patch("/admin/users/{user_id}/pricing-agent")
async def admin_toggle_pricing_agent(
    user_id: str,
    payload: dict,
    request: Request,
    current: dict = Depends(require_admin),
):
    """Legacy single toggle: grants or removes BOTH manager and cover-agent permissions."""
    if (ask := step_up(request)) is not None:
        return ask
    enabled = bool(payload.get("enabled"))
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        result = await db.users.update_one(
            {"id": user_id, "role": "dealer"},
            {"$set": {"is_pricing_agent": enabled, "is_manager": enabled, "is_cover_agent": enabled}},
        )
        if result.matched_count == 0:
            raise HTTPException(404, "Dealer user not found")
        await business_events.emit("user.permissions_changed", f"Pricing agent {'on' if enabled else 'off'}", "users", user_id,
                                   is_manager=enabled, is_cover_agent=enabled)
    return {"ok": True, "user_id": user_id, "is_pricing_agent": enabled, "is_manager": enabled, "is_cover_agent": enabled}


# What admin_set_permissions reads: the flags is_manager / is_cover_agent look at (with the legacy fallback) and the
# dealership for the event. Trimmed inside Postgres, not the whole user row.
_PERMISSION_FIELDS = {"_id": 0, "role": 1, "is_manager": 1, "is_cover_agent": 1, "is_pricing_agent": 1,
                      "dealership_id": 1}


@router.patch("/admin/users/{user_id}/permissions")
async def admin_set_permissions(user_id: str, payload: dict, request: Request, current: dict = Depends(require_admin)):
    """Set a dealer's permissions separately (DEAL-12): {"is_manager": bool, "is_cover_agent": bool}."""
    if (ask := step_up(request)) is not None:
        return ask
    updates = {k: payload[k] for k in ("is_manager", "is_cover_agent") if k in payload}
    if any(not isinstance(v, bool) for v in updates.values()):  # "false", 0 or null must not grant anything (#1089)
        raise HTTPException(400, "is_manager and is_cover_agent must be true or false.")
    if not updates:
        raise HTTPException(400, "Send is_manager and/or is_cover_agent.")
    async with business_events.change():  # the change and its named event are recorded together, or neither is (#282)
        # Read the stored pair locked (FOR UPDATE) in the same transaction as the write (#1085): an overlapping change
        # to the same person (another admin, another tab) waits here and then merges onto this one's result, instead
        # of both merging onto the same old pair and the later write undoing the earlier one.
        found = await db.users.find_locked({"id": user_id, "role": "dealer"}, _PERMISSION_FIELDS)
        if not found:
            raise HTTPException(404, "Dealer user not found")
        user = found[0]
        merged = {"is_manager": is_manager(user), "is_cover_agent": is_cover_agent(user), **updates}
        merged["is_pricing_agent"] = merged["is_manager"] or merged["is_cover_agent"]  # kept for older app builds
        await db.users.update_one({"id": user_id}, {"$set": merged})
        await business_events.emit("user.permissions_changed", "Permissions changed", "users", user_id,
                                   dealership_id=user.get("dealership_id"), is_manager=merged["is_manager"],
                                   is_cover_agent=merged["is_cover_agent"])
    return {"ok": True, "user_id": user_id, **merged}


async def require_pricing_agent(current: dict = Depends(get_current_user)) -> dict:
    """Give Cover endpoints: cover-agent permission."""
    if not is_cover_agent(current):
        raise HTTPException(403, "This action is available to cover agents only.")
    return current


# The fields a Give cover list row reads (redesign #211: body type, condition ratings, province and time left).
_LIST_FIELDS = {
    "_id": 0, "id": 1, "reference": 1, "make_name": 1, "model_name": 1, "derivative_name": 1, "year_of_production": 1,
    "year_registered": 1, "mileage": 1, "status": 1, "thumbnail": 1, "vin": 1, "colour": 1, "fuel_type": 1,
    "transmission": 1, "created_at": 1, "priced_at": 1, "body_type": 1, "province": 1, "dealership_id": 1, "mechanical_condition": 1,
    "cosmetic_condition": 1, "interior_condition": 1, "history_condition": 1, "overall_condition": 1,
    # the TransUnion values the car's detail already shows a cover agent: Give cover's Trade and Retail columns (#615)
    "tu_values_trade": 1, "tu_values_retail": 1,
    # read for the car's current values as its owner sees them (#704, cover_view._current_values): the estimate when
    # TransUnion has none, and whether TransUnion's latest answer superseded its stored price. The row gets neither the
    # guide nor the answer, only the values.
    "market_values": 1, "tu_values_attempt": 1, "tu_values_fetched_at": 1, "mm_code": 1,
    # read for core.deals.open_for_cover only; list_card keeps none of them
    "retracted": 1, "resubmit_in_progress": 1, "deal": 1, "submitted_at": 1, "cover_relisted_at": 1,
    "feed_days": 1,
    "tu_values_mm_code": 1, **dict.fromkeys(PLATE_INPUT_FIELDS, 1),
}


def _plate_for_cover(sub: dict) -> dict:
    """Expose the registration on Give Cover; keep the barcode and other disc fields private."""
    plate = _extract_plate_from_license_disk(sub)
    if not plate or (len(plate.replace("-", "")) >= 9 and plate.replace("-", "").isdigit()):
        return {}
    return {"license_number": plate}


def _open_for_cover_query(not_dealerships: list) -> dict:
    """core.deals.open_for_cover as a query (review #233), so discovery lists only cars that take a cover and a closed
    car never uses up a row of the cap: pending or priced, not retracted, no re-submit under way, no outcome recorded,
    and inside its own days in the live feed (#454, #1063). Rows read are checked with open_for_cover as well."""
    from core.deals import in_feed_now
    return {
        "status": {"$in": ["pending", "priced"]},
        "dealership_id": {"$nin": not_dealerships},
        "retracted": {"$ne": True},
        "resubmit_in_progress": {"$in": [None, ""]},
        "deal.done": {"$nin": [True, False]},
        **in_feed_now(),  # no readable date: not in the feed (fail closed)
    }


# Each Give cover list reads at most this many rows (newest first) and says `truncated` when there were more, with
# the `limit`, so the client can say the list is cut.
WAITING_CAP, GIVEN_CAP, DECLINED_CAP = 500, 1000, 2000


def _standing_sql():
    """The first parameter is the list of submission IDs. Missing/null status predates statuses."""
    car = string_key("submission_id")
    return (f"SELECT {car} AS car, count(*) AS total, bool_or({NUL_ROWS}) AS recheck FROM {db.cover_offers._tbl} "
            f"WHERE {car} = ANY($1::text[]) AND jsonb_typeof(doc->'submission_id') = 'string' "
            "AND (doc->>'status' IS NULL OR doc->>'status' = 'active') GROUP BY 1")


async def _standing_counts(sub_ids: list[str]) -> dict[str, int]:
    offers = db.cover_offers
    async with docstore._acquire(await offers._conn_pool()) as conn:
        rows = await conn.fetch(_standing_sql(), sub_ids)
    if any(row["recheck"] for row in rows):
        # NUL-bearing legacy strings can differ in the JSONB index. Use the original exact read then.
        return Counter(c["submission_id"] for c in await offers.find(
            {"submission_id": {"$in": sub_ids}, "status": {"$in": ["active", None]}},
            {"_id": 0, "submission_id": 1}).to_list(None))
    return {row["car"]: row["total"] for row in rows}


async def _list_cards(subs: list, *, viewer=None) -> dict:
    """List rows by submission id: the allowlisted card plus its dealership's province, when it leaves the live feed
    (`open_until`, the car's time left), whether a cover can be given or changed now (`can_place_cover`, #454) and
    how many covers stand on it (`open_cover_count`, Give cover's Covers column, #615): a count only, never whose or
    how much, since agents never see each other's covers."""
    if not subs:
        return {}
    ids = list({s["dealership_id"] for s in subs if s.get("dealership_id")})
    sub_ids = [s["id"] for s in subs]
    # Only authorised cars reach this point. Read report presence with the seller
    # provinces. Keep the same owner-only test as submissions_with_trust_report.
    reads = [("dealerships", {"id": {"$in": ids}}),
             ("stored_documents", {"submission_id": {"$in": sub_ids}, "kind": {"$in": list(TRUST_REPORT_KINDS)},
                                   "audience": "owner"})]
    projections = [_SELLER_FIELDS, {"_id": 0, "submission_id": 1}]
    if viewer:
        # Only a single dealership can use the primary-key read. Group requests
        # keep the bounded, user-scoped query in _viewed.
        keys = [_view_id(*viewer, sid) for sid in sub_ids]
        reads.append(("cover_vehicle_views", {"_id": {"$in": keys}}))
        projections.append({"_id": 0, "submission_id": 1})

    async def metadata():
        dealers, reports, *views = await docstore.read_together(db, reads, projections=projections)
        opened = {row["submission_id"] for row in views[0]} if views else set()
        return await _render_cards(subs, dealers, reports, opened, viewer)

    cards, standing = await read_pair(db, metadata, lambda: _standing_counts(sub_ids))
    for sid, card in cards.items():
        card["open_cover_count"] = standing.get(sid, 0)
    return cards


async def _render_cards(subs, dealers, reports, opened, viewer):
    from core.deals import feed_until

    ids = {s["dealership_id"] for s in subs if s.get("dealership_id")}
    province = {d["id"]: d.get("province") for d in dealers[:len(ids) or 1]}
    off = {d["id"] for d in dealers if not live(d)}
    with_report = {row["submission_id"] for row in reports}
    # The name older apps know: the province picked for the car (#1558), or its dealership's.
    card_inputs = [{**s, "dealership_province": s.get("province") or province.get(s.get("dealership_id")), "open_until": feed_until(s)}
                   for s in subs]
    cards = await cover_view.list_cards(card_inputs)
    return {s["id"]: {**card, **({"viewed_before": s["id"] in opened} if viewer else {}),
                      **_plate_for_cover(s), "can_place_cover": open_for_cover(s) and s.get("dealership_id") not in off,
                      "has_trust_report": s["id"] in with_report} for s, card in zip(subs, cards, strict=True)}


# "New since your last visit" (#211): the visit before this one. A visit starts when Give cover is opened at least
# 30 minutes after the last; reloading within that keeps the same cars marked new.
VISIT_GAP = timedelta(minutes=30)


def _visit_time(value) -> Optional[datetime]:
    """A stored visit time as an aware datetime. Older rows may hold a timezone-naive value: that is UTC."""
    try:
        t = datetime.fromisoformat(value) if isinstance(value, str) else value
    except ValueError:
        return None
    if not isinstance(t, datetime):
        return None
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def _iso(value) -> Optional[str]:
    t = _visit_time(value)
    return t.isoformat() if t else None


async def _visit_baseline(user: dict, visiting: bool) -> Optional[str]:
    if not visiting:
        return _iso(user.get("cover_visit_prev"))
    # Authentication read this user for the current request. While the last visit
    # is recent no client can advance it. At the boundary always lock and reread.
    recent = _visit_time(user.get("cover_visit_last"))
    if recent and "cover_visit_prev" in user and timedelta(0) <= datetime.now(timezone.utc) - recent < VISIT_GAP:
        return _iso(user.get("cover_visit_prev"))
    # Two clients opening Give cover together: the second waits, then sees the first one's visit as recent, so both
    # get the same baseline and the visit before is kept.
    async with docstore.transaction(db):
        await docstore.lock("cover-visit:" + user["id"])
        row = await db.users.find_one({"id": user["id"]}, {"_id": 0, "cover_visit_prev": 1, "cover_visit_last": 1}) or {}
        prev, last = row.get("cover_visit_prev"), _visit_time(row.get("cover_visit_last"))
        now = datetime.now(timezone.utc)
        if not (last and now - last < VISIT_GAP):
            prev = last.isoformat() if last else None
            await db.users.update_one({"id": user["id"]},
                                      {"$set": {"cover_visit_prev": prev, "cover_visit_last": now.isoformat()}})
    return _iso(prev)


# Optional bounded list protocol. Absent on older builds and the separate desk preview.
WindowSize = Annotated[int | None, Query(ge=1, le=60)]
BrowseOptions = Annotated[cover_browse.Browse, Depends(cover_browse.Browse)]
WindowStart = Annotated[int, Query(ge=0, le=2**31 - 1)]
# Only scalar additions for the opening. No recon lines, private notes or report data.
_WINDOW_PREVIEW = {**_LIST_FIELDS, "unseen": 1, "reconditioning_total_zar": 1, "cover_revision": 1,
                   "updated_at": 1, "thumbnail_rev": 1}  # the last two only make photo_later's mark
_WINDOW_FIELDS = {k: v for k, v in _WINDOW_PREVIEW.items() if k != "thumbnail"}
_MEMBERSHIP_FIELDS = {"_id": 0, **dict.fromkeys((
    "id", "dealership_id", "status", "retracted", "resubmit_in_progress", "deal",
    "submitted_at", "created_at", "priced_at", "cover_relisted_at", "feed_days"), 1)}
_THUMB_FIELDS = {**_MEMBERSHIP_FIELDS, "thumbnail": 1}


# A list asked for with pictures=0 (#1444): its rows come without their photo, and the app asks for those on screen.
_LATER_FIELDS = {**{k: v for k, v in _LIST_FIELDS.items() if k != "thumbnail"}, "updated_at": 1, "thumbnail_rev": 1}
_PHOTO_MARK = hashlib.sha256(b"tradeapp list photo v1:" + JWT_SECRET.encode()).digest()


def photo_later(car: dict) -> dict:
    """What such a row says instead. The app keeps a photo it has until `thumbnail_rev` changes. Here it is a keyed code:
    a covering dealer is not told when another dealership's record last changed. Every server process makes the same one."""
    seen = f"{car.get('updated_at')}|{car.get('thumbnail_rev')}".encode()
    return {"thumbnail": None, "thumbnail_pending": True,
            "thumbnail_rev": hmac.new(_PHOTO_MARK, seen, hashlib.sha256).hexdigest()[:12]}


async def _window_members(current, ids, tab, scope, *, pictures=False, first_picture=False, dashboard=False):
    cars, extras, *_ = await _window_data(current, ids, tab, scope, pictures=pictures, first_picture=first_picture,
                                         dashboard=dashboard, members_only=True)
    return cars, extras


async def _window_data(current, ids, tab, scope, *, pictures=False, first_picture=False, dashboard=False,
                       members_only=False, viewer=None, read=None):
    """Authorise requested IDs again. A cursor, a saved ID or a cache key never grants access."""
    ids = list(dict.fromkeys(i for i in ids if isinstance(i, str) and i and "\x00" not in i))
    if not ids:
        return [], {}, {}, set(), [], []
    mine = {"agent_user_id": current["id"], "submission_id": {"$in": ids}}
    offer_fields = {"_id": 0, "id": 1, "submission_id": 1, "price_zar": 1, "created_at": 1,
                    "updated_at": 1, "status": 1}
    # Fetch only this bounded page. Every part uses the same statement snapshot,
    # including any offer, decline or ownership change since page selection.
    fields = _DASHBOARD_FIELDS if dashboard else _THUMB_FIELDS if pictures else _WINDOW_FIELDS
    preview = ids[0] if first_picture else None
    reads = [
        ("cover_offers", mine, offer_fields),
        ("cover_declines", mine, {"_id": 0, "submission_id": 1, "declined_at": 1}),
    ]
    if viewer:
        reads.append(("cover_vehicle_views", {"_id": {"$in": [_view_id(*viewer, sid) for sid in ids]}},
                      {"_id": 0, "submission_id": 1}))
    detailed = not members_only and not dashboard
    if detailed:
        reads.append(("stored_documents", {"submission_id": {"$in": ids},
                                            "kind": {"$in": list(TRUST_REPORT_KINDS)}, "audience": "owner"},
                      {"_id": 0, "submission_id": 1}))
    counts = not members_only and (not dashboard or tab == "waiting")
    cars, results, dealer_rows, standing = await _read_window(ids, fields, preview, reads, detailed, counts, read)
    visible, extras = _visible_members(ids, cars, results, scope, tab)
    seller_ids = {s["dealership_id"] for s in visible if s.get("dealership_id")}
    dealers = [d for d in dealer_rows if isinstance(d.get("id"), str) and d["id"] in seller_ids]
    if detailed and any("\x00" in sid for sid in seller_ids):
        dealers = await db.dealerships.find({"id": {"$in": list(seller_ids)}}, _SELLER_FIELDS).to_list(len(seller_ids))
    if None in standing:
        standing = await _standing_counts([s["id"] for s in visible]) if visible else {}
    opened = {r["submission_id"] for r in results.get("cover_vehicle_views", ())}
    return visible, extras, standing, opened, dealers, results.get("stored_documents", [])


_SELLER_FIELDS = {"_id": 0, "id": 1, "name": 1, "province": 1, **LIVE_FIELDS}


async def _read_window(ids, fields, preview, reads, detailed, counts, read=None):
    tables = ["submissions", "dealerships", *(name for name, _, _ in reads)]
    await docstore.prepare(db, tables)
    w = docstore._Where()
    w.arg(ids)
    stock = _car_sql(fields, preview, w.args)
    prefix = f"WITH stock AS MATERIALIZED ({stock}) "
    # -4: a car whose dealership is switched off.
    off = (f"EXISTS (SELECT 1 FROM {db.dealerships._tbl} WHERE jsonb_typeof(doc #> '{{id}}') = 'string' "
           f"AND doc #>> '{{id}}' = seller AND {OFF_SQL})")
    parts = [f"SELECT CASE WHEN {off} THEN -4 ELSE 0 END AS part, seq, raw FROM stock"]
    active_args = active_sql = None
    for part, (name, match, projection) in enumerate(reads, 1):
        if read and name == "stored_documents":
            # All user decisions and vehicle fields precede the optional
            # report marker. Read those inputs again on every request.
            active_sql = prefix + " UNION ALL ".join(parts)
            active_args = w.args.copy()
        where = w.filter(match)
        # The small decision rows can check raw text directly. Keep the
        # catalogue-backed fast path for documents that may contain PDFs.
        flags = db[name]._flags_tbl if name == "stored_documents" else None
        col = docstore._read_col(projection, match, None, w.args, flags, keep_id=False)
        parts.append(f"SELECT {part} AS part, seq, {col} FROM {db[name]._tbl} WHERE {where or 'false'}")
    if read and not detailed:
        active_sql = prefix + " UNION ALL ".join(parts)
        active_args = w.args.copy()
    if detailed:
        dealer = db.dealerships
        col = docstore._read_col(_SELLER_FIELDS, {"id": None}, None, w.args, dealer._flags_tbl)
        parts.append(f"SELECT -1 AS part, seq, {col} FROM {dealer._tbl} "
                     "WHERE jsonb_typeof(doc #> '{id}') = 'string' AND doc #>> '{id}' IN (SELECT seller FROM stock)")
    if counts:
        parts.append("SELECT -2 AS part, total AS seq, CASE WHEN recheck THEN NULL ELSE car END AS raw "
                     f"FROM ({_standing_sql()}) counts")
    hit = read.take(active_sql, active_args) if read else None
    if hit:
        rows, facts = hit
    else:
        if read:
            parts.append(f"SELECT -3 AS part, 0 AS seq, to_json({cover_pages.STAMP})::text AS raw")
        sql = prefix + " UNION ALL ".join(parts) + " ORDER BY part, seq"
        async with docstore.read_connection(db, (), overlap_reset=True) as conn:
            rows = await conn.fetch(sql, *w.args)

    # The JSONB filters only narrow candidates. Recheck original strings and
    # reapply every projection before an agent-specific value leaves this read.
    results = {name: [] for name, _, _ in reads}
    filters = [docstore._for_recheck(match) for _, match, _ in reads]
    standing, dealer_rows, car_rows, off_cars = {}, [], [], set()
    same_snapshot = False
    for row in rows:
        part = row["part"]
        if part in (0, -4):
            car_rows.append(row)
            if part == -4:
                off_cars.add(docstore._load(row["raw"]).get("id"))
        elif part == -1:
            dealer_rows.append(docstore._load(row["raw"]))
        elif part == -2:
            standing[row["raw"]] = row["seq"]
        elif part == -3:
            same_snapshot = bool(read.probe and row["raw"] and json.loads(row["raw"]) == read.probe[0])
        else:
            name, match, _ = reads[part - 1]
            raw = docstore._load(row["raw"])
            if "agent_user_id" in match and raw.get("agent_user_id") != match["agent_user_id"]:
                continue
            if isinstance(raw.get("submission_id"), str) and docstore._match(raw, filters[part - 1]):
                results[name].append(raw)
    for name, _, projection in reads:
        results[name] = docstore._project_many(results[name], projection)
    results["off"] = off_cars
    dealers = docstore._project_many(dealer_rows, _SELLER_FIELDS)
    if hit:
        dealers, standing, reports = facts
        results["stored_documents"] = reports
    elif same_snapshot and None not in standing:
        # Only known province labels, scalar counts and report-presence IDs.
        # Malformed legacy rows keep the lossless path.
        if all(isinstance(d.get("id"), str) and d.get("province") in (*cover_view.PROVINCES, None)
               for d in dealers):
            read.remember(active_sql, active_args, [dealers, standing, results.get("stored_documents", [])])
    return _project_cars(car_rows, set(ids), fields, preview), results, dealers, standing


def _swipe_stands(declined_at, offer: Optional[dict]) -> bool:
    """Does the agent's swipe still hide the car? Until they cover it: a swipe older than their cover's price is spent,
    so the car comes back when the owner declines that cover or a condition change cancels it. The feed query
    (core/cover_browse) has the same rule."""
    covered_at = (offer or {}).get("updated_at") or (offer or {}).get("created_at")
    return not covered_at or str(declined_at or "") > str(covered_at)


def _visible_members(ids, cars, results, scope, tab):
    placed, skipped = results["cover_offers"], results["cover_declines"]
    offers = {c["submission_id"]: c for c in placed[:len(ids)]}
    hidden = {d["submission_id"]: d.get("declined_at") for d in skipped[:len(ids)]}
    by_id = {s["id"]: s for s in cars}
    visible, extras = [], {}
    for sid in ids:
        car = by_id.get(sid)
        if not car or not isinstance(car.get("dealership_id"), str) or car["dealership_id"] in scope or not deal_open(car):
            continue
        offer = offers.get(sid)
        if offer and offer.get("status") in (None, "active"):
            group, extra = "given", {"my_cover": offer}
        elif not open_for_cover(car) or car.get("status") not in ("pending", "priced") or sid in results["off"]:
            continue
        elif offer and offer.get("status") not in ("declined", "cancelled"):
            continue
        elif sid in hidden and _swipe_stands(hidden[sid], offer):
            group, extra = "declined", {"declined_at": hidden[sid]}
        else:
            group = "waiting"
            extra = {"my_cover": offer if offer and offer["status"] == "declined" else None}
            if offer:
                extra["needs_new_cover"] = True
        if tab == group or tab == "saved":
            visible.append(car)
            extras[sid] = extra
    return visible, extras


def _plain_dashboard(browse):
    # A mixed request must keep ordinary browsing semantics, including filters.
    return not browse or (not browse.key and not browse.auto and not browse.since and not browse.car
                          and browse.f == cover_browse.Filters())


async def _dashboard_window(current, tab, size, *, reach=None, viewer=None, read=None):
    """The dashboard opens text-only detail lists. Worklist and Give Cover still use full cards."""
    from core.deals import feed_until

    scope = list(await dealership_scope(current) or [])
    ids, meta = await cover_browse.page(
        db, current, tab, 0, size, scope, cover_browse.Browse(), since=None, saved=[], reach=reach or [],
        picks=None, learned=None, dashboard=True, totals=reach is not None, read=read, probe=read.probe if read else None)
    cars, extras, counts, opened, _, _ = await _window_data(current, ids, tab, scope, dashboard=True, viewer=viewer,
                                                          read=read)
    if len(ids) != len(cars):
        # Membership changed or ambiguous legacy records failed reauthorisation.
        meta.pop("totals", None)
        meta["truncated"] = True
    rows = []
    for car in cars:
        sid = car["id"]
        # Keep private disc data and dealership/eligibility inputs out of the public card.
        identity = {k: car[k] for k in _DASHBOARD_IDENTITY if k in car}
        if tab == "waiting":
            identity["open_until"] = feed_until(car)
        row = {**cover_view.for_cover_agent(identity), **_plate_for_cover(car), **extras[sid]}
        if viewer:
            row["viewed_before"] = sid in opened
        if tab == "waiting":
            row.update(can_place_cover=open_for_cover(car), open_cover_count=counts.get(sid, 0))
        rows.append(row)
    return {**meta, "submissions": rows}


def _small_preview(value):
    return isinstance(value, str) and 0 < len(value) <= 128 * 1024


async def _saved_ids(user_id):
    cursor = db.saved_cars.find({"user_id": user_id}, {"_id": 0, "submission_id": 1})
    rows = await cursor.sort("saved_at", -1).limit(MAX_SAVED_CARS).to_text_page()
    return [r["submission_id"] for r in rows]


async def _window(current, tab, size, start, *, visit=False, picks=None, learned=None, saved_only=False, browse=None,
                  first_picture=False, viewer=None, bookmarks=None, probe=None, read=None):
    scope = list(await dealership_scope(current) or [])
    request = browse or cover_browse.Browse()
    visiting = visit and not start and not saved_only
    since = _visit_time(await _visit_baseline(current, visiting)) if visiting or not request.since else request.since
    meta = {"last_visit_at": _iso(since)}
    reach = await visible_dealerships(current) if request.key == "status" else None

    async def page(saved, selected_tab):
        return await cover_browse.page(
            db, current, selected_tab, start, size, scope, request, since=since, saved=saved,
            reach=reach["$in"] if isinstance(reach, dict) else [reach] if reach else [], picks=picks, learned=learned,
            probe=probe, read=read)

    async def saved_ids():
        return list(dict.fromkeys(await _saved_ids(current["id"])))

    # A normal waiting page displays bookmarks but never filters on them.
    # Saved-only pagination must instead count and order just those keys.
    if tab == "waiting" and bookmarks is not None:
        meta["saved_ids"] = bookmarks
        ids, counts = await page(bookmarks if saved_only else [], "saved" if saved_only else tab)
    elif tab == "waiting" and not saved_only:
        (ids, counts), meta["saved_ids"] = await read_pair(db, lambda: page([], tab), saved_ids)
    else:
        saved = []
        if tab == "waiting":
            saved = meta["saved_ids"] = await saved_ids()
        ids, counts = await page(saved, "saved" if saved_only else tab)
    cars, extras, standing, opened, dealers, reports = await _window_data(
        current, ids, "saved" if saved_only else tab, scope, first_picture=first_picture and visiting, viewer=viewer,
        read=read)
    cards = await _render_cards(cars, dealers, reports, opened, viewer) if cars else {}
    rows = []
    for car in cars:
        sid = car["id"]
        row = {**cards[sid], **extras[sid], "open_cover_count": standing.get(sid, 0)}
        # A typed revision distinguishes a complete window card from older servers.
        # Only a new offer may be drafted. Never infer an existing offer or grant a write.
        revision = car.get("cover_revision", 0)
        if (row["can_place_cover"] and not row.get("my_cover") and not row.get("needs_new_cover")
                and type(revision) is int and 0 <= revision < 2**53 and type(car.get("unseen", False)) is bool):
            row["opening_revision"] = revision
            row["unseen"] = car.get("unseen", False)
        # Sanitisation may change the size. Always fall back to the lazy batch
        # when no safe preview fits, including a stale first candidate.
        row["thumbnail_pending"] = not _small_preview(row.get("thumbnail"))
        if row["thumbnail_pending"]:
            row.update(photo_later(car))
        if learned and (bonus := cover_picks.affinity(car, learned)):
            row["preference_bonus"] = bonus
        rows.append(row)
    # Consume candidates, including stale ones removed by the lossless checks. Even an
    # empty page may have a continuation. Never infer exhaustion from the returned count.
    more = start + size < counts["total"]
    return {**meta, **counts, "submissions": rows, "limit": size, "truncated": more, "has_more": more,
            "next_start": start + size if more else None}


@router.get("/cover/thumbnails")
async def cover_thumbnails(ids: Annotated[list[Annotated[str, Field(min_length=1, max_length=128)]],
                                            Query(min_length=1, max_length=12)],
                           current: dict = Depends(require_pricing_agent), accept: str | None = Header(None)):
    """Only live or standing cards still available to this agent. Sanitize as for inline lists."""
    await docstore.prepare(db, ["submissions", "cover_offers", "cover_declines"])
    cars, _ = await _window_members(current, ids, "saved", list(await dealership_scope(current) or []), pictures=True)
    checked = await cover_view.list_cards([{"id": c["id"], "thumbnail": c.get("thumbnail")} for c in cars])
    rows = [{"id": c["id"], "thumbnail": card["thumbnail"]} for c, card in zip(cars, checked, strict=True)]
    reuse_thumbnails(rows, "thumbnail", accept, current["id"])
    return {"submissions": rows}


@router.get("/cover/given/photos")
async def given_cover_photos(ids: Annotated[list[Annotated[str, Field(min_length=1, max_length=128)]],
                                            Query(min_length=1, max_length=12)],
                             current: dict = Depends(require_pricing_agent), accept: str | None = Header(None)):
    """The small photos of cars this agent gave a cover on, for the rows of their cover history on screen (#1444)."""
    cars = await _given_cars(current["id"], ids, {"_id": 0, "id": 1, "thumbnail": 1})
    rows = [{"id": card["id"], "thumbnail": card["thumbnail"]} for card in await cover_view.list_cards(cars)]
    reuse_thumbnails(rows, "thumbnail", accept, current["id"])
    return {"submissions": rows}


def _page_response(page):
    """Already authorised and sanitised window. Avoid another recursive walk
    for plain JSON. Keep framework encoding for legacy types and excluded keys.
    """
    try:
        response = JSONResponse(page)
    except (ValueError, TypeError, OverflowError):
        return page
    return page if b'"_sa' in response.body else response


@router.get("/cover/declined-submissions")
async def list_declined_cover_submissions(
    current: dict = Depends(require_pricing_agent),
    accept: str | None = Header(None),
    window: WindowSize = None, start: WindowStart = 0, browse: BrowseOptions = None,
    request: Request = None,
):
    """Pricing-agent-only. Returns the full vehicle payload for every
    submission this agent has previously swiped-to-decline. Used to
    power the "Declined" silo on the Give Cover screen so an agent can
    retrieve a declined lead later and place a cover on it after all.

    Rows are:
      - Sorted newest-declined first
      - Filtered to only include submissions that are still live
        (status in {pending, priced}) — a decline on an archived sub is
        auto-hidden here because it can never be actioned again
      - Excluded when the agent has since covered them: that spends the
        swipe (_swipe_stands)
    """
    version = await live_changes.read_version(current)
    if window:
        hint = getattr(request.state, "cover_window", None) if request else None
        read = hint.bind(db, current, version) if hint else None
        page = await _window(current, "declined", window, start, browse=browse, read=read,
                             probe=read.probe if read else None)
        page["change_version"] = version
        return _page_response(page) if request else page
    # A group never covers its own cars, and a switched-off dealership can't answer a cover.
    left_out = [*(await dealership_scope(current) or []), *await off_dealerships()]
    declines = await db.cover_declines.find(
        {"agent_user_id": current["id"]},
        {"_id": 0, "submission_id": 1, "declined_at": 1},
    ).sort("declined_at", -1).limit(DECLINED_CAP + 1).to_text_page()
    truncated = len(declines) > DECLINED_CAP
    declines = declines[:DECLINED_CAP]
    if not declines:
        return {"submissions": [], "truncated": False, "limit": DECLINED_CAP, "change_version": version}

    sub_ids = [d["submission_id"] for d in declines if d.get("submission_id")]
    declined_at_by_id = {d["submission_id"]: d.get("declined_at") for d in declines}

    subs = await db.submissions.find(
        {"id": {"$in": sub_ids}, **_open_for_cover_query(left_out)},
        _LIST_FIELDS,
    ).to_list(2000)
    subs = [s for s in subs if open_for_cover(s)]
    # Exclude cars the agent covered after the swipe. A cover the owner declined, or a change cancelled, doesn't
    # take a later swipe away.
    my_covers = {c["submission_id"]: c for c in await db.cover_offers.find(
        {"agent_user_id": current["id"], "submission_id": {"$in": [s["id"] for s in subs]}},
        {"_id": 0, "submission_id": 1, "status": 1, "created_at": 1, "updated_at": 1},
    ).to_list(2000)} if subs else {}
    subs = [s for s in subs if _swipe_stands(declined_at_by_id.get(s["id"]), offer := my_covers.get(s["id"]))
            and (not offer or offer.get("status") in ("declined", "cancelled"))]
    cards = await _list_cards(subs)

    # Attach thumbnails + decline timestamps, and preserve the
    # newest-declined-first ordering.
    ordered: dict[str, dict] = {}
    for s in subs:
        card = cards[s["id"]]  # allowlisted fields, one checked photo as the thumbnail
        card["declined_at"] = declined_at_by_id.get(s["id"])
        ordered[s["id"]] = card

    out = [ordered[sid] for sid in sub_ids if sid in ordered]
    reuse_thumbnails(out, "thumbnail", accept, current["id"])
    return {"submissions": out, "truncated": truncated, "limit": DECLINED_CAP, "change_version": version}


def _view_id(user_id: str, dealership_id: str, sub_id: str) -> str:
    """A view's stored id, so one user's view of a car is written once and read by primary key."""
    identity = json.dumps([user_id, dealership_id, sub_id], separators=(",", ":"))
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "tradeapp:cover-view:" + identity))


async def _viewed(user_id: str, dealership_ids: list[str], sub_ids: list[str]) -> set[str]:
    """Which of these cars this user has opened for any of these dealerships: one read, narrow either way.

    One dealership: by stored id, one key per car. A group viewed together would need a key for every dealership and
    car (200 x 500), so its read starts from this user's own views (the GIN index) and the three filters stay apart.
    Plain SQL because docstore turns a long $in on an ordinary field into one condition per value."""
    if len(dealership_ids) == 1:
        keys = [_view_id(user_id, dealership_ids[0], s) for s in sub_ids]
        return {r["submission_id"] for r in await db.cover_vehicle_views.find(
            {"_id": {"$in": keys}}, {"_id": 0, "submission_id": 1}).to_list(None)}
    coll = db.cover_vehicle_views
    async with docstore._pooled(await coll._conn_pool()) as conn:
        rows = await conn.fetch(
            f"SELECT DISTINCT doc->>'submission_id' AS car FROM {coll._tbl} WHERE doc @> $1::jsonb "
            "AND doc->>'dealership_id' = ANY($2::text[]) AND doc->>'submission_id' = ANY($3::text[])",
            json.dumps({"user_id": user_id}), dealership_ids, sub_ids)
    return {r["car"] for r in rows}


async def _pick_makes():
    # Share the submit picker's cache, generation checks and dealer visibility even for an admin.
    from routes.vehicles import vehicle_options
    options = await vehicle_options(current={"role": "dealer"})
    return cover_picks.make_choices(options["makes"])


@router.get("/cover/preferences/makes")
async def cover_preference_makes(current: dict = Depends(require_pricing_agent)):
    """Dealer-visible makes for setup, without the models or other vehicle picker fields."""
    from core.make_popularity import popular
    choices = await _pick_makes()
    return {"makes": list(choices.values()), "popular": popular(choices)}


class MakeChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    make: str = Field(min_length=1, max_length=128)
    vote: StrictInt = Field(ge=-1, le=2)


@router.patch("/cover/preferences/make")
async def change_cover_make(body: MakeChoice, current: dict = Depends(require_pricing_agent)):
    """A feed action changes just one make. Never overwrite other choices with a stale client snapshot."""
    key = cover_picks.make_key(body.make)
    if key not in await _pick_makes():
        raise HTTPException(422, "That make is no longer available.")
    return await _write_picks(current["id"], change=(key, body.vote))


@router.put("/cover/preferences")
async def save_cover_preferences(body: cover_picks.CoverPicks, current: dict = Depends(require_pricing_agent)):
    """Replace my picks. Empty means skipped or reset. Never accept a target user or dealership."""
    makes = set(body.picks) - cover_picks.BODIES - cover_picks.BANDS
    if makes and not makes.issubset(await _pick_makes()):
        raise HTTPException(422, "The available makes have changed. Refresh your picks.")
    return await _write_picks(current["id"], settings=body)


async def _write_picks(user_id, *, settings=None, change=None):
    await docstore.prepare(db, ("users", "cover_preferences"))
    async with docstore.transaction(db):
        # Take the same user-row lock as account deletion before changing a related record.
        users = await db.users.find_locked({"id": user_id}, {"_id": 0, "id": 1, "cover_picks": 1, "cover_learning": 1})
        if not users:
            raise HTTPException(403, "Please sign in again.")
        if change is not None:
            existing = await db.cover_preferences.find_one({"_id": user_id}, {"_id": 0, "picks": 1, "learning": 1})
            picks = dict((existing["picks"] if existing else users[0].get("cover_picks")) or {})
            learning = (existing.get("learning") if existing else users[0].get("cover_learning")) is True
            key, vote = change
            if vote:
                picks[key] = vote
            else:
                picks.pop(key, None)
            if len(picks) > 1024:
                raise HTTPException(422, "Review your picks before adding another make.")
            settings = cover_picks.CoverPicks(picks=picks, learning=learning)
        await db.cover_preferences.update_one({"_id": user_id}, {"$set": settings.model_dump()}, upsert=True)
        if "cover_picks" in users[0] or "cover_learning" in users[0]:
            await db.users.update_one({"id": user_id}, {"$unset": {"cover_picks": "", "cover_learning": ""}})
    return settings.model_dump()


@router.get("/cover/submissions")
async def list_cover_submissions(visit: bool = False, worklist: bool = False,
                                 current: dict = Depends(require_pricing_agent), accept: str | None = Header(None),
                                 personal: bool = False, window: WindowSize = None,
                                 totals: bool = False,
                                 start: WindowStart = 0, saved_only: bool = False, browse: BrowseOptions = None,
                                 first_picture: bool = False, dashboard: bool = False, queue_only: bool = False,
                                 request: Request = None):
    """List cars taking cover. `worklist=1` adds each car's view status for this account and acting dealership.
    With `worklist=1`, `personal=1` returns my picks and ranks Waiting before its cap.
    `totals=1` adds the eligible counts to a plain dashboard request.
    `visit=1` records a Give cover visit and returns the previous visit as `last_visit_at` (#211).
    `dashboard=1` with worklist and a plain first window returns only rows, truncation and version.
    `queue_only=1` is read-only Previous / Next for a standalone car. It ignores all other options.
    """
    if queue_only:
        scope = list(await dealership_scope(current) or [])
        ids, _ = await waiting_ids(current, scope)
        cars, _ = await _window_members(current, ids, "waiting", scope, dashboard=True)
        # With the ids this agent saved for later, so the page can show and change its own car's mark (#1536).
        return {"ids": [car["id"] for car in cars], "saved_ids": await _saved_ids(current["id"])}
    version = await live_changes.read_version(current)
    hint = getattr(request.state, "cover_window", None) if request and not visit else None
    read = hint.bind(db, current, version) if hint else None
    reach = None
    learned = {}
    viewer = None
    if personal and worklist:
        user_id = current["id"]
        inputs = await cover_pages.personal_inputs(db, user_id, MAX_SAVED_CARS, read) if window else None
        if inputs is None:
            preferences = await db.cover_preferences.find_one({"_id": user_id}, {"_id": 0, "picks": 1, "learning": 1})
            bookmarks = probe = None
        else:
            preferences, bookmarks, probe = inputs
        picks = preferences["picks"] if preferences else current.get("cover_picks")
        learning = (preferences.get("learning") if preferences else current.get("cover_learning")) is True
        if learning:
            reach = await visible_dealerships(current)
            dealers = reach["$in"] if isinstance(reach, dict) else [reach] if reach else []
            revision = await live_changes.read_history(user_id) if docstore.AUDIT_HOOK is not None else None
            learned = await cover_picks.learn(db, user_id, dealers, revision)
        if window:
            reach = reach or await visible_dealerships(current)
            if isinstance(reach, str) and reach:
                viewer = (user_id, reach)
            # Visit recording can write and learning can wait on another snapshot.
            # In either case validate again at page selection.
            if visit or learning or not current.get("dealership_id") or current.get("role") != "dealer":
                probe = read = None
            result = await _window(current, "waiting", window, start, visit=visit, picks=picks, learned=learned,
                                   saved_only=saved_only, browse=browse, first_picture=first_picture, viewer=viewer,
                                   bookmarks=bookmarks, probe=probe, read=read if bookmarks is not None else None)
        else:
            result = await cover_queue(current, visit=visit, picks=(picks or {}) if picks or learned else None,
                                       learned=learned, mark_redo=True, version=version)
        result["picks"] = picks
        result["learning"] = learning
    elif (dashboard and window and worklist and not start and not visit and not saved_only
          and not first_picture and _plain_dashboard(browse)):
        reach = await visible_dealerships(current)
        if isinstance(reach, str) and reach:
            viewer = (current["id"], reach)
        dealers = reach["$in"] if isinstance(reach, dict) else [reach] if reach else []
        result = await _dashboard_window(current, "waiting", window, reach=dealers if totals else None, viewer=viewer,
                                         read=read if totals else None)
    elif window:
        result = await _window(current, "waiting", window, start, visit=visit, saved_only=saved_only, browse=browse)
    else:
        result = await _available_cover_submissions(visit, current)
    result["change_version"] = version
    work = result["submissions"]
    if worklist and work and not viewer:
        reach = reach or await visible_dealerships(current)
        viewed = await _viewed(current["id"], reach["$in"] if isinstance(reach, dict) else [reach], [card["id"] for card in work])
        for card in work:
            card["viewed_before"] = card["id"] in viewed
    reuse_thumbnails(work, "thumbnail", accept, current["id"])
    return _page_response(result) if request and window else result


async def _available_cover_submissions(visit: bool, current: dict):
    """Rules: status in {pending, priced}, not a draft, and NOT owned by
    this agent's dealership (they can't cover their own stock). Any
    submissions this agent has explicitly declined (via swipe-to-decline)
    are also hidden — unless they've placed a cover on it since
    (placing one clears the decline).
    """
    return await cover_queue(current, visit=visit)


QUEUE_PICTURES = 40  # cars of the whole-queue list sent with their photo


async def add_pictures(rows: list[dict]) -> None:
    """Put the small photo on rows this reader was already given, cleaned as in every cover list. The queue reads up to
    WAITING_CAP cars to choose from, so their photos are read afterwards, for the rows that are sent with one (#1459)."""
    if not rows:
        return
    cars = await db.submissions.find({"id": {"$in": [row["id"] for row in rows]}},
                                     {"_id": 0, "id": 1, "thumbnail": 1}).to_list(len(rows))
    pictures = {card["id"]: card["thumbnail"] for card in await cover_view.list_cards(cars)}
    for row in rows:
        row["thumbnail"] = pictures.get(row["id"])


async def waiting_ids(current: dict, scope: list, browse=None) -> tuple[list, bool]:
    """The cars waiting for this agent's cover, at most WAITING_CAP, in the order Give cover lists them (or `browse`'s),
    and whether there were more. The same one statement as its first page. The caller checks each car again."""
    ids, meta = await cover_browse.page(
        db, current, "waiting", 0, WAITING_CAP, scope, browse or cover_browse.Browse(), since=None, saved=[], reach=[],
        picks=None, learned=None, dashboard=True)
    return ids, meta["truncated"]


async def cover_queue(current: dict, *, visit: bool = False, picks: Optional[dict] = None, learned: Optional[dict] = None,
                      mark_redo: bool = False, version: str | None = None):
    # A group never covers its own cars, and a switched-off dealership can't answer a cover.
    left_out = [*(await dealership_scope(current) or []), *await off_dealerships()]
    query = _open_for_cover_query(left_out)
    fields = _WINDOW_FIELDS
    if picks is not None:
        subs = await cover_picks.ranked_window(db, query, fields, picks, learned, WAITING_CAP + 1, current["id"],
                                               scope=left_out, version=version)
    else:
        cursor = db.submissions.find(query, fields).sort([("created_at", -1)])
        subs = await cursor.limit(WAITING_CAP + 1).to_text_page()
    truncated = len(subs) > WAITING_CAP  # more live cars than this list's read window
    subs = subs[:WAITING_CAP]
    # Cars whose owner declined this agent's cover come first (#460), so they are read on their own: the newest
    # WAITING_CAP cars never push one out (#464 review). ponytail: an agent's WAITING_CAP newest declined covers.
    redo_ids = [c["submission_id"] for c in await db.cover_offers.find(
        {"agent_user_id": current["id"], "status": {"$in": ["declined", "cancelled"]}}, {"_id": 0, "submission_id": 1}).sort(
        "updated_at", -1).limit(WAITING_CAP).to_text_page() if c.get("submission_id")]
    seen = {s["id"] for s in subs}
    if set(redo_ids) - seen:
        subs += await db.submissions.find(
            {"id": {"$in": [i for i in redo_ids if i not in seen]}, **_open_for_cover_query(left_out)},
            fields).to_list(len(redo_ids))
    subs = [s for s in subs if open_for_cover(s)]  # the query is this rule; this is its last word
    ids = [s["id"] for s in subs]
    # This agent's declines and covers on these cars only, so no separate cap can hide one.
    declined_docs = await db.cover_declines.find(
        {"agent_user_id": current["id"], "submission_id": {"$in": ids}},
        {"_id": 0, "submission_id": 1, "declined_at": 1},
    ).to_list(len(ids)) if ids else []
    # Attach my own cover for each (if any) — so the UI can flip the
    # button to "Cover placed · R<amount>".
    offer_fields = {"_id": 0, "submission_id": 1, "price_zar": 1, "created_at": 1, "updated_at": 1, "status": 1}
    my_covers = await db.cover_offers.find(
        {"agent_user_id": current["id"], "submission_id": {"$in": ids}},
        offer_fields,
    ).to_list(len(ids)) if ids else []
    covers_by_sub = {c["submission_id"]: c for c in my_covers}
    declined_ids = {d["submission_id"] for d in declined_docs if d.get("submission_id")
                    and _swipe_stands(d.get("declined_at"), covers_by_sub.get(d["submission_id"]))}
    filtered: list = []
    redo: list = []  # cars whose owner declined this agent's cover: listed first, to give another price (#460)
    for s in subs:
        sid = s["id"]
        c = covers_by_sub.get(sid)
        if c and c.get("status") == "cancelled":
            # Waiting for a new cover. The old price stays in history, never as a standing offer.
            covers_by_sub.pop(sid)
            if sid not in declined_ids:
                redo.append(s)
            continue
        if c and c.get("status") == "declined":  # every car here takes covers (open_for_cover above)
            if sid not in declined_ids:  # the agent's own swipe-decline still hides it (#464 review)
                redo.append(s)
            continue
        # Phase 3a (2026-09-08): once an agent has placed a cover on a
        # sub, hide it from the "available to cover" list — it now
        # surfaces on the "Cover given" tab (see GET /cover/mine).
        if c:
            continue
        # If the agent has previously declined this sub (and has NOT
        # since covered it — that branch is handled above), keep it
        # hidden from "available".
        if sid in declined_ids:
            continue
        filtered.append(s)
    # Only enrich and sanitize visible cars. Already covered and hidden cars need no thumbnail or report lookup.
    if picks is not None:
        def preference_order(car):
            return cover_picks.rank(car, picks), cover_picks.affinity(car, learned)

        redo.sort(key=preference_order, reverse=True)
        filtered.sort(key=preference_order, reverse=True)
    visible = redo + filtered
    cards = await _list_cards(visible)
    rows = [{**cards[s["id"]], "my_cover": covers_by_sub.get(s["id"])} for s in visible]
    if mark_redo:
        for row in rows[:len(redo)]:
            row["needs_new_cover"] = True
    if learned:
        for row, car in zip(rows, visible):
            if bonus := cover_picks.affinity(car, learned):
                row["preference_bonus"] = bonus
    await add_pictures(rows[:QUEUE_PICTURES])
    for row in rows[QUEUE_PICTURES:]:
        row["thumbnail_pending"] = True  # asked for on its own (/cover/thumbnails), as in the windowed list
    # The cars this agent saved for later (#687), newest first: ids only, with the cars, so Give cover loads once.
    saved_ids = await _saved_ids(current["id"])
    return {"submissions": rows, "truncated": truncated, "limit": WAITING_CAP,
            "last_visit_at": await _visit_baseline(current, visit), "saved_ids": saved_ids}


@router.post("/cover/submissions/{sub_id}/decline")
async def decline_cover_submission(
    sub_id: str, current: dict = Depends(require_pricing_agent)
):
    """Pricing agent swipes-to-decline a submission → it no longer
    appears in their `available to cover` list. This is a personal
    filter — the submission remains fully available to every other
    pricing agent. Placing a cover later clears the decline
    (place_cover_offer)."""
    sub = await db.submissions.find_one({"id": sub_id}, {"_id": 0, "id": 1, "dealership_id": 1, "status": 1})
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if await in_scope(current, sub):  # own dealership or any in the group
        raise HTTPException(403, "You cannot decline your own stock.")
    async with business_events.change():  # the decline and its named event commit together (#326)
        await db.cover_declines.update_one(
            {"agent_user_id": current["id"], "submission_id": sub_id},
            {"$set": {
                "agent_user_id": current["id"],
                "submission_id": sub_id,
                "declined_at": datetime.now(timezone.utc).isoformat(),
            }},
            upsert=True, join_transaction=True,
        )
        await business_events.emit("cover.declined", f"Declined to cover submission {sub_id}", "submissions", sub_id,
                                   dealership_id=current.get("dealership_id"), owner_dealership_id=sub.get("dealership_id"))
    return {"status": "declined"}


@router.delete("/cover/submissions/{sub_id}/decline")
async def undo_decline_cover_submission(
    sub_id: str, current: dict = Depends(require_pricing_agent)
):
    """Undo a decline (used by the client-side "Undo" toast after a
    swipe). Safe no-op if the decline was never persisted."""
    await db.cover_declines.delete_one(
        {"agent_user_id": current["id"], "submission_id": sub_id}
    )
    return {"status": "restored"}


@router.get("/cover/submissions/{sub_id}/history-arriving")
async def cover_history_arriving(sub_id: str, current: dict = Depends(require_pricing_agent)):
    """Is the car's vehicle history still arriving (#838)? The small read an open Give cover page repeats while its
    Trust Report is held, instead of the whole detail. Same access rule as the detail below."""
    from services.cartrust_ownership import submission_report_arriving, ownership_progress
    sub = await db.submissions.find_one({"id": sub_id}, {
        "_id": 0, "id": 1, "dealership_id": 1, "created_at": 1, "submitted_at": 1, "status": 1, "retracted": 1,
        "resubmit_in_progress": 1, "deal.done": 1, "reports.kredo_cartrust.status": 1,
        "reports.kredo_cartrust.ordered_at": 1, "reports.kredo_cartrust.ownership_status": 1,
        "reports.kredo_cartrust.hold": 1, "reports.kredo_cartrust.ownership_received_at": 1})
    if not sub:
        raise HTTPException(404, "Submission not found")
    if await in_scope(current, sub):
        raise HTTPException(403, "You cannot cover your own stock.")
    open_ = open_for_cover(sub) and not await off_dealerships([sub.get("dealership_id")])
    if not open_ and not await db.cover_offers.find_one(
            {"submission_id": sub_id, "agent_user_id": current["id"]}, {"_id": 0, "id": 1}):
        raise HTTPException(404, "This vehicle is no longer open for covers.")
    kct = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    return {**ownership_progress(kct), "history_arriving": submission_report_arriving(kct.get("status"), kct.get("ordered_at"), kct.get("ownership_status"),
                                                 hold=kct.get("hold"))}


_DETAIL_FIELDS = car_fields(*DEAL, *PLATE_INPUT_FIELDS, *cover_view.COVER_INPUTS, "cover_revision", "province")


# Keep all five reads in one statement, after session, budget and role checks.
# The media entries are descriptors. Only the authorised route signs or loads a photo.
async def _detail_snapshot(sub_id: str, agent: str, meta: bool):
    from core import photo_store

    reads = [
        ("submissions", {"id": sub_id}, _CAR_CHECK if meta else _DETAIL_FIELDS, 2),
        ("cover_offers", {"submission_id": sub_id, "agent_user_id": agent}, {"_id": 0}, 2),
    ]
    if not meta:
        reads.extend([
            (photo_store.MEDIA, {"id": sub_id}, photo_store.cover_projection(), 2),
            ("report_orders", {"submission_id": sub_id}, {**cover_view.COVER_ORDER_FIELDS, "submission_id": 1}, 50),
            ("stored_documents", {"submission_id": sub_id, "audience": "owner",
                                  "kind": {"$in": list(TRUST_REPORT_KINDS)}}, {"_id": 0, "submission_id": 1}, 1),
        ])
    where = docstore._Where()
    parts = []
    for name, match, projection, limit in reads:
        table = db[name]
        predicate = table._filter_sql(where, match)
        if not predicate:
            return None
        source, left_out = table._source(match)
        col = docstore._read_col(projection, match, None, where.args, table._flags_tbl, keep_id=False, left_out=left_out)
        parts.append(f"ARRAY(SELECT {col} FROM {source} WHERE {predicate} ORDER BY seq + 0 LIMIT {limit})")
        if name == "submissions":  # whose car it is: the dealership's present name, and whether it is switched off
            seller = f"SELECT doc->>'dealership_id' FROM {table._light_tbl} WHERE {predicate}"
    dealers = db.dealerships
    col = docstore._read_col(_SELLER_FIELDS, {"id": None}, None, where.args, dealers._flags_tbl)
    parts.append(f"ARRAY(SELECT {col} FROM {dealers._tbl} WHERE jsonb_typeof(doc #> '{{id}}') = 'string' "
                 f"AND doc #>> '{{id}}' IN ({seller}) LIMIT 1)")
    async with docstore.read_connection(db, [*(r[0] for r in reads), "dealerships"], overlap_reset=True) as conn:
        *row, sellers = await conn.fetchrow("SELECT " + ", ".join(parts), *where.args)

    # Recheck the lossless filter inputs before projection. If a SQL candidate
    # consumed a slot in error, the normal cursors can refill it correctly.
    result = []
    for values, (_, match, projection, _) in zip(row, reads, strict=True):
        docs = [docstore._load(value) for value in values]
        check = docstore._for_recheck(match)
        if any(not docstore._match(d, check) for d in docs):
            return None
        result.append(docstore._project_many(docs, projection))
    return [*result, docstore._project_many([docstore._load(d) for d in sellers], _SELLER_FIELDS)]


@router.get("/cover/submissions/{sub_id}")
async def get_cover_submission(sub_id: str, current: dict = Depends(require_pricing_agent), meta: bool = False):
    snapshot = await _detail_snapshot(sub_id, current["id"], meta)
    if snapshot is None:
        cars, offers = await docstore.read_together(db, [
            ("submissions", {"id": sub_id}),
            ("cover_offers", {"submission_id": sub_id, "agent_user_id": current["id"]}),
        ], projections=[_CAR_CHECK if meta else _DETAIL_FIELDS, {"_id": 0}])
    else:
        cars, offers = snapshot[:2]
    if len(cars) != 1 or cars[0].get("id") != sub_id:
        raise HTTPException(404, "Valuation not found")
    sub = cars[0]
    if await in_scope(current, sub):  # own dealership or any in the group
        raise HTTPException(403, "You cannot cover your own stock.")
    if len(offers) > 1 or any(c.get("agent_user_id") != current["id"] or c.get("submission_id") != sub_id
                              for c in offers):
        raise HTTPException(404, "Valuation not found")
    my_cover = offers[0] if offers else None
    # Out of the live feed (#454): only a dealer who covered it still opens it, to see their cover; no one else does.
    sellers = snapshot[-1] if snapshot is not None else await db.dealerships.find(
        {"id": sub.get("dealership_id")}, _SELLER_FIELDS).to_list(1)
    seller = sellers[0] if sellers and sellers[0].get("id") == sub.get("dealership_id") else {}
    can_place = open_for_cover(sub) and live(seller)  # a switched-off dealership can't answer a cover
    if not can_place and not my_cover:
        raise HTTPException(404, "This vehicle is no longer open for covers.")
    can_download_certificate = eligible_cover(current, sub, my_cover)
    if meta:
        # The vehicle screen already has the car. Refresh only the logged-in dealer's offer controls.
        return {"my_cover": my_cover, "cover_revision": sub.get("cover_revision", 0), "can_place_cover": can_place, "can_download_certificate": can_download_certificate}
    from routes.submission_ai import current_ai_results
    sub = await current_ai_results(sub, fresh_projection=_DETAIL_FIELDS)
    # Its photos as links to their display copies, made for the allowlisted photos only (core/photo_store, #546); a
    # record not moved yet keeps its own, which the allowlist below checks. Never the disc.
    from core import photo_store
    from core.auth import sign_photo_grant
    sub = {k: v for k, v in sub.items() if k != "license_disk_photo"}
    if snapshot is not None:
        manifests, reports, markers = snapshot[2:-1]
        has_report = any(row.get("submission_id") == sub_id for row in markers)
    else:
        manifests = None
        reports = await db.report_orders.find(
            shown_orders(sub_id), {**cover_view.COVER_ORDER_FIELDS, "submission_id": 1}
        ).to_list(50)
        has_report = sub_id in await submissions_with_trust_report([sub_id])
    # The store also matches an array containing the key. Only an exact scalar
    # binding may contribute a report to this vehicle. Not one that was cut off or couldn't be saved (#1499): checked
    # here, because the one statement above can't take that filter.
    shown = shown_orders(sub_id)
    reports = [r for r in reports if r.get("submission_id") == sub_id and docstore._match(r, shown)]
    sub, links = await photo_store.cover_media(
        sub, lambda p: sign_photo_grant(p, current.get("_session") or {}, current), manifests=manifests)
    from core.deals import feed_until
    from services.cartrust_ownership import submission_report_arriving, ownership_progress
    kct = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    sub["company_name"] = seller.get("name") or sub.get("company_name")  # as it is called now
    sub["dealership_province"] = sub.get("province") or seller.get("province")  # as on its card (#1558)
    return {
        "submission": {**_sanitise_sub_for_pricing_agent(sub, current["id"]), **_plate_for_cover(sub), **(links or {})},
        "report_orders": _agent_report_orders(reports, current["id"]),
        "has_trust_report": has_report,
        # The Trust Report waits only for first delivery; only the flag, no report data.
        **ownership_progress(kct),
        "history_arriving": submission_report_arriving(kct.get("status"), kct.get("ordered_at"), kct.get("ownership_status"),
                                             hold=kct.get("hold")),
        "my_cover": my_cover,
        "can_download_certificate": can_download_certificate,
        "cover_revision": sub.get("cover_revision", 0),
        "can_place_cover": can_place,  # give or change a cover now; the server checks again on every write
        "feed_until": feed_until(sub),
    }


MAX_SAVED_CARS = 300  # cars one agent can keep saved for later (routes/saved_cars.py, #687)


async def coverable_car(current: dict, sub_id: str, *, projection: Optional[dict] = None) -> Optional[dict]:
    """The car, when this cover agent may see it as the cover page does (GET /cover/submissions/{id}): someone else's
    car still taking covers, or one they already covered. None for anything else (no such car, their own stock, out
    of the live feed with no cover from them), and the caller says the same thing for each: nothing about the record
    leaks. Used where a write must not reach a car the agent can't see (#687)."""
    sub = await db.submissions.find_one({"id": sub_id}, _CAR_CHECK if projection is None else projection)
    if not sub or await in_scope(current, sub):
        return None
    if open_for_cover(sub) and not await off_dealerships([sub.get("dealership_id")]):
        return sub
    mine = await db.cover_offers.find_one({"submission_id": sub_id, "agent_user_id": current["id"]}, {"_id": 0, "id": 1})
    return sub if mine else None


@router.put("/cover/views/{sub_id}")
async def record_cover_view(sub_id: str, current: dict = Depends(require_pricing_agent)):
    """Record an opened Give cover detail for this user and acting dealership."""
    if current.get("view_all"):
        raise HTTPException(400, ALL_REFUSED)
    dealership_id = await visible_dealerships(current)
    if not dealership_id:
        raise HTTPException(403, "A dealership is required.")
    if await coverable_car(current, sub_id) is None:
        raise HTTPException(404, "Car not found")
    # The docstore primary key makes repeat opens (including concurrent opens) idempotent.
    view_id = _view_id(current["id"], dealership_id, sub_id)
    try:
        await db.cover_vehicle_views.insert_one({
            "_id": view_id, "id": view_id, "user_id": current["id"], "dealership_id": dealership_id,
            "submission_id": sub_id, "viewed_at": now_utc(),
        })
    except DuplicateKeyError:
        pass
    return {"viewed": True}


COVER_MIN_ZAR = 1_000          # below this is a typing slip, not an offer on a car
COVER_MAX_ZAR = 100_000_000    # above this is one too
COVER_NOTE_MAX = 1_000
COVER_HISTORY_CAP = cover_activity.COVER_HISTORY_CAP  # earlier versions kept on a cover (#443 review)

# What placing and declining a cover read of the car: access, its deal state and its name for the push (#555).
_CAR_CHECK = car_fields(*DEAL, *TITLE, "cover_revision")


class CoverOfferIn(BaseModel):
    """A cover: whole rand within sane bounds (#161). Strict: 99.9, true and "50000" are refused, not rounded."""
    model_config = ConfigDict(extra="ignore")
    price_zar: StrictInt
    cover_revision: StrictInt = Field(default=0, ge=0)
    note: Optional[str] = Field(default=None, max_length=COVER_NOTE_MAX)
    # No terms (#335): the Subject to view / Firm choice is gone. An older app's `terms` is ignored (extra="ignore").


@router.post("/submissions/{sub_id}/covers")
async def place_cover_offer(
    sub_id: str,
    payload: CoverOfferIn,
    current: dict = Depends(require_pricing_agent),
):
    """Place OR update a binding cover offer.

    An agent has one cover per car; placing again updates it. Previous prices are pushed onto the offer's
    `history[]` for full auditability. The owner's alert and push are queued with the cover, so they exist only if
    it does and are never lost; the agent never waits for the push provider (#1444).
    """
    price = payload.price_zar
    # Defense in depth — a suspended agent cannot place / update covers.
    # The Home dashboard already intercepts the Give Cover tile on the
    # frontend and pops a WhatsApp-admin alert; this guards the API path
    # too so a suspended dealer cannot bypass by hitting the endpoint
    # directly.
    if current.get("active") is False:
        raise HTTPException(
            403,
            "Your account has been suspended. Please contact TradeApp to reactivate before placing covers.",
        )
    sub = await db.submissions.find_one({"id": sub_id}, _CAR_CHECK)
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if await in_scope(current, sub):  # own dealership or any in the group
        raise HTTPException(403, "You cannot cover your own stock.")
    if not COVER_MIN_ZAR <= price <= COVER_MAX_ZAR:  # said plainly here, so the app shows the sentence
        raise HTTPException(400, f"Enter a cover between R{COVER_MIN_ZAR:,} and R{COVER_MAX_ZAR:,}.")
    # A cover is an offer on a car still on offer (#161): not one withdrawn for an edit, nor one past its
    # window, nor one whose outcome is recorded. Checked here for a quick answer, and again under the lock below.
    from core.deals import open_for_cover
    if not open_for_cover(sub):
        raise HTTPException(409, "This vehicle is no longer open for covers, so covers can't be given or changed.")
    note = (payload.note or "").strip() or None
    # Placing or renewing a cover takes the car's cover lock (the same one as recording its outcome and declining a
    # cover), so a sale, a decline and a renewal never interleave (#231, #232, #442).
    from routes.submission_edits import cover_state_lock
    # The owner's news is queued with the cover (#1130 review), and the agent's own swipe is cleared with it.
    await docstore.prepare(db, (*notifications.TABLES, "alerts", "cover_declines"))
    news = None  # what the owner is told: (its key, title, message, kind)
    try:
        async with write_guard(current.get("dealership_id"), current):  # the right to act for it, checked again
            await docstore.lock(cover_state_lock(sub_id))
            # The car as it is now: an outcome or a re-submission committed while this request waited for the lock
            # means no cover, new or renewed (#231).
            # With it, whether its dealership is switched off, and which dealership the cover is for: the owner is told
            # the one it's stored under, by its present name (#1499). And the agent's own swipe, if there is one.
            cars, mine, sellers, acting, swipes = await docstore.read_together(db, [
                ("submissions", {"id": sub_id}),
                ("cover_offers", {"submission_id": sub_id, "agent_user_id": current["id"]}),
                ("dealerships", {"id": docstore.Via(0, "dealership_id")}),
                ("dealerships", {"id": current.get("dealership_id")}),
                ("cover_declines", {"agent_user_id": current["id"], "submission_id": sub_id})],
                projections=[_CAR_CHECK, None, {"_id": 0, **LIVE_FIELDS}, {"_id": 0, "name": 1}, {"_id": 0, "submission_id": 1}])
            car, existing = cars[0] if cars else None, mine[0] if mine else None
            who = _agent_label(current, acting[0].get("name") if acting else None)
            # Gone, decided, withdrawn or out of the live feed (#454), or its dealership is switched off (#1499).
            if not open_for_cover(car) or not all(map(live, sellers)):
                raise HTTPException(409, "This vehicle is no longer open for covers, so covers can't be given or changed.")
            if payload.cover_revision != car.get("cover_revision", 0):
                raise HTTPException(409, "Vehicle condition changed. Reopen this vehicle and check the details before covering it.")
            # They want the car after all: a swipe left behind would hide it once this cover is declined or cancelled.
            if swipes:
                await db.cover_declines.delete_many({"agent_user_id": current["id"], "submission_id": sub_id}, join_transaction=True)
            # Stamp the version in the locked write order, even when requests waited for the lock.
            now_iso = now_utc()
            if existing:
                if existing.get("status") in ("accepted", "closed"):
                    raise HTTPException(409, "This car's outcome has been recorded, so your cover can't change.")
                # UPDATE path — push previous price to history, replace price/note. Covers have no timer (#454);
                # a cover the old sweep closed is reopened. Cover remains binding subject to inspection.
                was_declined = existing.get("status") == "declined"
                was_cancelled = existing.get("status") == "cancelled"
                prev_history = list(existing.get("history") or [])
                prev_history.append({
                    "price_zar": existing.get("price_zar"),
                    "note": existing.get("note"),
                    "at": existing.get("updated_at") or existing.get("created_at"),
                    # A price the owner declined stays on record as declined, by whom and when (#442, #443 review).
                    **({"event": "cancelled", "cancelled_at": existing.get("cancelled_at"),
                        "cancelled_reason": existing.get("cancelled_reason")} if was_cancelled else {}),
                    **({"event": "declined", "declined_at": existing.get("declined_at"),
                        "declined_by": existing.get("declined_by")} if was_declined else {}),
                })
                # ponytail: the newest COVER_HISTORY_CAP versions kept on the cover; an archive when the full record
                # is needed (#364).
                prev_history = prev_history[-COVER_HISTORY_CAP:]
                was_price = existing.get("price_zar")
                # A stored price may be a whole number or not. True is not a price.
                had_price = isinstance(was_price, (int, float)) and not isinstance(was_price, bool)
                activity = {}
                if not existing.get("original_price_zar") or not existing.get("last_price_change"):
                    placement, previous_change, _ = desk_offer_activity(existing)
                    if placement and placement["amount"] is not None:
                        activity["original_price_zar"] = placement["amount"]
                    if previous_change:
                        activity["last_price_change"] = previous_change
                if had_price and price != was_price:
                    activity["last_price_change"] = {"at": now_iso, "previous": was_price, "amount": price}
                # The dealership it is given for now: a group manager may price again for another branch (#1499).
                changed = {"price_zar": price, "note": note, "status": "active", "updated_at": now_iso,
                           "agent_dealership_id": current.get("dealership_id"), "history": prev_history, **activity}
                # A renewed cover is no longer expired (#232 review), nor a re-priced one declined (#442).
                over = dict.fromkeys(("expired_at", "declined_at", "declined_by", "cancelled_at", "cancelled_reason"), "")
                res = await db.cover_offers.update_one(
                    {"id": existing["id"], "updated_at": existing.get("updated_at"), "status": existing.get("status")},
                    {"$set": changed, "$unset": over}, join_transaction=True)
                offer = {k: v for k, v in {**existing, **changed}.items() if k not in over}
                if not res.modified_count:
                    raise HTTPException(409, "Your cover was just changed. Refresh and try again.")
                moved = ("raised" if had_price and price > was_price
                         else "reduced" if had_price and price < was_price else "renewed")
                await business_events.emit(  # each name written out, so the call-site test sees all three (#326)
                    "cover.raised" if moved == "raised" else "cover.reduced" if moved == "reduced" else "cover.renewed",
                    f"Cover on {sub.get('reference') or sub_id} {moved}: "
                    f"{business_events.rand(was_price)} to {business_events.rand(price)}", "cover_offers", existing["id"],
                    dealership_id=current.get("dealership_id"), submission_id=sub_id, owner_dealership_id=sub.get("dealership_id"),
                    price_was=was_price, price_now=price, was_status=existing.get("status"))
                about = car.get("reference") or "your vehicle"
                if was_declined or was_cancelled:  # a new price after the owner's decline (#442)
                    news = (f"cover-repriced:{existing['id']}:{now_iso}",
                            "New cover after a condition change" if was_cancelled else "New price on a cover you declined",
                            f"{who} gave a new cover of R{price:,} on {about}", "cover")
                elif had_price and price != was_price:
                    # Every price change is told (#1130 part C). A binding cover that drops is news too (#161): the
                    # owner may be relying on the higher figure.
                    news = (f"cover-changed:{existing['id']}:{now_iso}", f"Cover {moved}",
                            f"A cover on {about} was {moved} from R{was_price:,} to R{price:,}",
                            "up" if moved == "raised" else "down")
                # The owner's email, queued in this transaction (review of PR 1138): it exists only if the cover
                # does, and its key is the cover's locked version, so a retry never sends a second one. A renewal
                # after a decline or a cancellation is a new offer, even at the same price; otherwise a changed price.
                if was_declined or was_cancelled:
                    await notifications.email("cover_offer_received", user_id=car.get("dealer_id"),
                                              dealership_id=car.get("dealership_id"),
                                              key=f"cover-repriced:{existing['id']}:{now_iso}",
                                              data={"who": who, "amount": f"R{price:,}",
                                                    "car": _car_title(car), "path": f"/vehicle/{sub_id}"})
                elif had_price and price != was_price:
                    await notifications.email("cover_changed", user_id=car.get("dealer_id"),
                                              dealership_id=car.get("dealership_id"),
                                              key=f"cover-changed:{existing['id']}:{now_iso}",
                                              data={"who": who, "was": f"R{was_price:,}",
                                                    "amount": f"R{price:,}", "car": _car_title(car),
                                                    "direction": "raised" if price > was_price else "reduced",
                                                    "path": f"/vehicle/{sub_id}"})
            else:
                cover_id = str(uuid.uuid4())
                offer = {
                    "id": cover_id,
                    "submission_id": sub_id,
                    "agent_user_id": current["id"],
                    "agent_dealership_id": current.get("dealership_id"),
                    "price_zar": price,
                    "original_price_zar": price,
                    "note": note,
                    "status": "active",
                    "created_at": now_iso,
                    "updated_at": now_iso,
                    "history": [],
                    "binding_caveat": (
                        "Cover is binding subject to physical inspection of the vehicle "
                        "and confirmation that all details in the submission (mileage, "
                        "condition, service history, accident/claim status, warranty and "
                        "reconditioning) are accurate."
                    ),
                }
                await db.cover_offers.insert_one(offer, join_transaction=True)
                await business_events.emit(
                    "cover.placed", f"Cover of {business_events.rand(price)} placed on {sub.get('reference') or sub_id}",
                    "cover_offers", cover_id, dealership_id=current.get("dealership_id"), submission_id=sub_id,
                    owner_dealership_id=sub.get("dealership_id"), price_now=price)
                await notifications.email("cover_offer_received", user_id=car.get("dealer_id"),
                                          dealership_id=car.get("dealership_id"), key=f"cover-new:{cover_id}",
                                          data={"who": who, "amount": f"R{price:,}",
                                                "car": _car_title(car), "path": f"/vehicle/{sub_id}"})
                news = (f"cover-new:{cover_id}", "New Cover Offer",
                        f"{who} placed a cover of R{price:,} on {car.get('reference') or 'your vehicle'}", "cover")
            if news and car.get("dealer_id"):
                # Queued with the change (#443 review, review of #1522): the alert is stored with the cover, the push
                # is sent once by the outbox, and the owner's "cover offers" switch applies when it is sent.
                from core import notify_outbox
                key, title, message, kind = news
                await notify_outbox.enqueue(key, "push", [car["dealer_id"]], {
                    "title": title, "message": message, "action_url": f"/vehicle/{sub_id}", "pref": "cover_offer_received",
                    "kind": kind, "dealership_id": car.get("dealership_id")})
    except DuplicateKeyError:  # a second tap raced the first: one cover per agent per car (RTE-10)
        raise HTTPException(409, "Your cover on this vehicle was just saved. Refresh to update it.")
    offer.pop("_id", None)  # the cover as committed, so the app can refresh without another read
    owner = {f"d:{sub.get('dealership_id')}"}  # the car's owner sees the cover, once committed (#332)
    docstore.after_commit(lambda: live_changes.bump(owner))
    return {"ok": True, "cover": offer}


def _agent_label(agent: dict, dealership: Optional[str]) -> str:
    """"Thabo · Sandton Motors": the covering dealer, as the car's owner sees them (covers are not blind to the owner)."""
    first = (agent.get("dealer_info") or {}).get("first_name") or "A dealer"
    company = dealership or (agent.get("company_info") or {}).get("company_name") or ""
    return first + (f" · {company}" if company else "")


# Home and Recent activity display identity, plate, mileage, amount and date. Keep the same agent allowlist.
_ACTIVITY_IDENTITY = ("id", "reference", "make_name", "model_name", "derivative_name",
                      "year_registered", "year_of_production", "mileage")
_ACTIVITY_CAR = {"_id": 0, **dict.fromkeys((*_ACTIVITY_IDENTITY, *PLATE_INPUT_FIELDS), 1)}
_DASHBOARD_IDENTITY = (*_ACTIVITY_IDENTITY, "vin", "created_at", "submitted_at")
_DASHBOARD_FIELDS = {**_MEMBERSHIP_FIELDS, **_ACTIVITY_CAR, "vin": 1}
_ACTIVITY_OFFER = {"_id": 0, "id": 1, "submission_id": 1, "price_zar": 1, "created_at": 1}


async def _history_page(agent: str, offset: int, limit: int, fields: dict, car_fields: dict) -> tuple[list, list]:
    """A page of the covers this agent gave, newest first, with one more to show that another page follows, and the
    page's cars: one statement, so one snapshot. Values only Python can order take the transaction below, as before."""
    from query_indexes import HISTORY_AGENT, HISTORY_LEGACY, HISTORY_ORDER

    await docstore.prepare(db, ["cover_offers", "submissions"])
    coll, sort = db.cover_offers, [("created_at", -1), ("id", -1)]
    async with docstore._acquire(await db.client._pool.get()) as conn:
        if isinstance(agent, str) and agent and "\x00" not in agent and offset <= 2**63 - 1:
            args = [agent]
            scope = f"{HISTORY_AGENT} = $1::text AND jsonb_typeof(doc -> 'agent_user_id') = 'string'"
            col = docstore._read_col(fields, {"agent_user_id": agent, "submission_id": None}, sort, args, coll._flags_tbl)
            args += [limit + 1, offset]
            offers = (f"SELECT {col}, seq, doc ->> 'submission_id' AS car FROM {coll._tbl} WHERE {scope} "
                      f"ORDER BY {HISTORY_ORDER} LIMIT ${len(args) - 1} OFFSET ${len(args)}")
            cars = _car_sql(car_fields, None, args, "ARRAY(SELECT car FROM page)")
            rows = await conn.fetch(
                f"WITH page AS MATERIALIZED ({offers}) SELECT -1 AS part, 0 AS seq, NULL AS raw WHERE EXISTS "
                f"(SELECT 1 FROM {coll._tbl} WHERE {scope} AND {HISTORY_LEGACY}) UNION ALL SELECT 0, seq, raw FROM page "
                f"UNION ALL SELECT 1, seq, raw FROM ({cars}) cars ORDER BY part, seq", *args)
            if not rows or rows[0]["part"] == 0:
                given = docstore._sorted([docstore._load(r["raw"]) for r in rows if r["part"] == 0], sort)
                given = [docstore._project(d, fields) for d in given if d.get("agent_user_id") == agent]
                wanted = {sid for c in given[:limit] if isinstance((sid := c.get("submission_id")), str) and sid}
                return given, _project_cars([r for r in rows if r["part"] == 1], wanted, car_fields, None)
        async with conn.transaction(isolation="repeatable_read", readonly=True):
            given = await _history_offers(conn, agent, offset, limit + 1, fields)
            return given, await _history_cars(conn, given[:limit], car_fields)


async def _given_cars(agent: str, ids: list, fields: dict) -> list:
    """Those of these cars this agent gave a cover on, by the history's rule, in one statement: an agent or car ID kept
    in a list grants nothing, nor does an ID two cars share."""
    ids = [sid for sid in dict.fromkeys(ids) if "\x00" not in sid]
    if not ids or not isinstance(agent, str) or "\x00" in agent:
        return []
    coll, car, args = db.cover_offers, string_key("submission_id"), [ids, agent]
    keys = {"_id": 0, "agent_user_id": 1, "submission_id": 1}
    async with docstore.read_connection(db, ("cover_offers", "submissions")) as conn:
        col = docstore._read_col(keys, {"agent_user_id": agent, "submission_id": None}, None, args, coll._flags_tbl)
        offers = (f"SELECT {col}, seq, doc ->> 'submission_id' AS car FROM {coll._tbl} WHERE {car} = ANY($1::text[]) "
                  f"AND jsonb_typeof(doc -> 'submission_id') = 'string' AND doc ->> 'agent_user_id' = $2::text "
                  "AND jsonb_typeof(doc -> 'agent_user_id') = 'string'")
        cars = _car_sql(fields, None, args, "ARRAY(SELECT car FROM given)")
        rows = await conn.fetch(f"WITH given AS MATERIALIZED ({offers}) SELECT 0 AS part, seq, raw FROM given "
                                f"UNION ALL SELECT 1, seq, raw FROM ({cars}) cars", *args)
    # JSONB drops NULs, so the stored text decides: another agent's ID must not read as this one's.
    given = [docstore._load(r["raw"]) for r in rows if r["part"] == 0]
    wanted = {c["submission_id"] for c in given if c.get("agent_user_id") == agent and c.get("submission_id") in ids}
    return _project_cars([r for r in rows if r["part"] == 1], wanted, fields, None)


async def _history_offers(conn, agent: str, offset: int, count: int, fields: dict) -> list:
    """Page the exact scalar owner in PostgreSQL. Only unusual sort values in that scope need Mongo ordering."""
    from query_indexes import HISTORY_AGENT, HISTORY_LEGACY, HISTORY_ORDER

    if not isinstance(agent, str) or not agent or "\x00" in agent or offset > 2**63 - 1:
        return []
    coll = db.cover_offers
    scope = f"{HISTORY_AGENT} = $1::text AND jsonb_typeof(doc -> 'agent_user_id') = 'string'"
    args = [agent]
    sort = [("created_at", -1), ("id", -1)]
    col = docstore._read_col(fields, {"agent_user_id": agent}, sort, args, coll._flags_tbl)
    legacy = await conn.fetchval(f"SELECT 1 FROM {coll._tbl} WHERE {scope} AND {HISTORY_LEGACY} LIMIT 1", agent)
    base = f"SELECT {col} FROM {coll._tbl} WHERE {scope}"
    if legacy:
        # JSONB strips NULs. Compare the lossless value before slicing so a different agent never consumes a slot.
        rows = await conn.fetch(f"{base} ORDER BY seq", *args)
        exact = [d for d in (docstore._load(r["raw"]) for r in rows) if d.get("agent_user_id") == agent]
        page = docstore._sorted(exact, sort)[offset:offset + count]
    else:
        rows = await conn.fetch(f"{base} ORDER BY {HISTORY_ORDER} LIMIT ${len(args) + 1} OFFSET ${len(args) + 2}",
                                *args, count, offset)
        page = [docstore._load(r["raw"]) for r in rows]
    return [docstore._project(d, fields) for d in page if d.get("agent_user_id") == agent]


def _car_sql(fields, preview_id, args, ids="$1::text[]"):
    """`ids`: SQL for the candidate IDs, by default the first parameter. Duplicate IDs authorize nothing."""
    cars = db.submissions
    col = docstore._read_col(fields, {"id": None}, None, args, cars._flags_tbl, left_out=cars._light)
    if preview_id is not None:
        # Use the requested ID, never the first surviving row. The two expressions
        # share the same lossless fallback. No other card requests image bytes.
        preview_fields = _WINDOW_PREVIEW if fields is _WINDOW_FIELDS else _LIST_FIELDS
        preview = docstore._read_col(preview_fields, {"id": None}, None, args, cars._flags_tbl, left_out=cars._light)
        args.append(preview_id)
        col = (f"CASE WHEN doc #>> '{{id}}' = ${len(args)}::text THEN (SELECT {preview}) "
               f"ELSE (SELECT {col}) END AS raw")
    # Match the exact partial expression of the required uniqueness index. Group only the selected candidates
    # for older stores without that constraint. Array ids never qualify, even if one element matches.
    return (f"SELECT {col}, seq, doc->>'dealership_id' AS seller "
            f"FROM (SELECT *, count(*) OVER (PARTITION BY doc #>> '{{id}}') AS copies "
            f"FROM {cars._light_tbl} WHERE jsonb_typeof(doc #> '{{id}}') = 'string' AND doc #>> '{{id}}' = ANY({ids})) s "
            "WHERE copies = 1")


async def _history_cars(conn, offers: list, fields: dict, *, preview_id: str | None = None) -> list:
    """One bounded lookup using submissions.uniq_id. A non-scalar or duplicated id cannot identify a car."""
    wanted = {sid for c in offers if isinstance((sid := c.get("submission_id")), str) and sid and "\x00" not in sid}
    if not wanted:
        return []
    args = [sorted(wanted)]
    rows = await conn.fetch("SELECT raw FROM (" + _car_sql(fields, preview_id, args) + ") cars", *args)
    return _project_cars(rows, wanted, fields, preview_id)


async def cars_with(ids: list, fields: dict) -> list:
    """The cars with these IDs, none for an ID kept in a list or shared by two cars. The caller checks who may see them."""
    async with docstore.read_connection(db, ("submissions",)) as conn:
        return await _history_cars(conn, [{"submission_id": sid} for sid in ids], fields)


def _project_cars(rows, wanted, fields, preview_id):
    result = []
    preview = None
    for row in rows:
        car = docstore._load(row["raw"])
        sid = car.get("id")
        if isinstance(sid, str) and sid in wanted:
            picture = sid == preview_id and _small_preview(car.get("thumbnail"))
            if picture:
                preview = len(result)
            result.append(car)
    projected = docstore._project_many(result, fields)
    if preview is not None:
        preview_fields = _WINDOW_PREVIEW if fields is _WINDOW_FIELDS else _LIST_FIELDS
        projected[preview] = docstore._project(result[preview], preview_fields)
    return projected


def _activity_cards(cars: list) -> dict:
    cards = {}
    for car in cars:
        # Plate extraction may need private disc inputs. Never copy them into the response.
        identity = {k: car[k] for k in _ACTIVITY_IDENTITY if k in car}
        cards[car["id"]] = {**cover_view.for_cover_agent(identity), **_plate_for_cover(car)}
    return cards


@router.get("/cover/mine")
async def list_my_placed_covers(all: bool = False, page: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=200),
                                 current: dict = Depends(require_pricing_agent), activity: bool = False,
                                 accept: str | None = Header(None), window: WindowSize = None,
                                 start: WindowStart = 0, browse: BrowseOptions = None, dashboard: bool = False,
                                 pictures: bool = True, request: Request = None):
    """List this pricing agent's covers that still stand (#461), newest first: open (`active`, or a legacy cover with
    no status) on a car whose deal is still open (core.deals.deal_open: no outcome recorded, not retracted, archived
    or re-submitting). Not the 14-day feed window: a standing cover stays after day 14 (#454). A declined one is back
    in Waiting (#460); accepted, closed and expired ones are history. `all=1` lists every cover the agent gave, the
    full history (#464 review), a page at a time (`page`, `limit` up to 200, newest first; `has_more` says another
    page follows); the app shows it as "Covers I gave" on History, and each car's detail opens for the agent who
    covered it. With all=1 and activity=1, Home reads only identity and cover activity, without vehicle media.
    `pictures=0` (#1444): rows say `thumbnail_pending`, and the app asks for the photos on screen (/cover/given/photos).

    Response shape mirrors GET /cover/submissions exactly —
    `{submissions: [{...sub, my_cover: {...}}]}` — so the frontend can
    reuse the same CoverItem renderer for both the "Available to
    cover" and "Cover given" tabs.
    """
    version = await live_changes.read_version(current)
    mine = {"agent_user_id": current["id"]}
    if all:  # the history: one page, newest first, id breaking ties so a page boundary never repeats or skips one
        rows, cars = await _history_page(current["id"], page * limit, limit, _ACTIVITY_OFFER if activity else {"_id": 0},
                                         _ACTIVITY_CAR if activity else _LIST_FIELDS if pictures else _LATER_FIELDS)
        cards = _activity_cards(cars) if activity else await _list_cards(cars)
        for car in () if activity or pictures else cars:
            cards[car["id"]].update(photo_later(car))
        page_out = [{**cards[sid], "my_cover": c} for c in rows[:limit]
                    if isinstance((sid := c.get("submission_id")), str) and sid in cards]
        if not activity:
            reuse_thumbnails(page_out, "thumbnail", accept, current["id"])
        return {"submissions": page_out, "page": page, "limit": limit, "has_more": len(rows) > limit, "truncated": False,
                "change_version": version}
    if dashboard and window and not start and not activity and _plain_dashboard(browse):
        return {**await _dashboard_window(current, "given", window), "change_version": version}
    if window:
        hint = getattr(request.state, "cover_window", None) if request else None
        read = hint.bind(db, current, version) if hint else None
        result = await _window(current, "given", window, start, browse=browse, read=read,
                               probe=read.probe if read else None)
        result["change_version"] = version
        return _page_response(result) if request else result
    mine["status"] = {"$in": ["active", None]}  # None: a cover from before statuses
    my_covers = await db.cover_offers.find(mine, {"_id": 0}).sort("created_at", -1).limit(GIVEN_CAP + 1).to_text_page()
    truncated = len(my_covers) > GIVEN_CAP
    my_covers = my_covers[:GIVEN_CAP]
    given = await _given_rows(my_covers, standing_only=True, pictures=pictures)
    reuse_thumbnails(given, "thumbnail", accept, current["id"])
    return {"submissions": given, "truncated": truncated,
            "limit": GIVEN_CAP, "change_version": version}


async def _given_rows(my_covers: list, standing_only: bool, exclude_dealerships: frozenset = frozenset(),
                      pictures: bool = True) -> list:
    """Each cover with its car's allowlisted card (another dealership's car), newest first; a hard-deleted car is
    skipped. `standing_only`: also skip a car whose deal is no longer open (Given; the history keeps them)."""
    if not my_covers:
        return []
    sub_ids = [c["submission_id"] for c in my_covers if c.get("submission_id")]
    cards, standing = await read_pair(db, lambda: cards_of(
        sub_ids, _LIST_FIELDS if pictures else _LATER_FIELDS, lambda s: s.get("dealership_id") not in exclude_dealerships
        and (deal_open(s) or not standing_only)), lambda: _standing_counts(sub_ids))
    return [{**cards[sid], "open_cover_count": standing.get(sid, 0), "my_cover": c}
            for c in my_covers if (sid := c.get("submission_id")) in cards]


async def cards_of(ids: list, fields: dict, keep) -> dict:
    """The allowlisted cards, by id, of those of these cars that `keep` allows: the cars, their dealerships' provinces and
    whether each has a Trust Report, in one statement. With `_LATER_FIELDS` each says its photo comes later. An id kept in
    a list or shared by two cars has no card."""
    subs, dealers, reports = await docstore.read_together(db, [
        ("submissions", {"id": {"$in": ids}}), ("dealerships", {"id": docstore.Via(0, "dealership_id")}),
        ("stored_documents", {"submission_id": {"$in": ids}, "kind": {"$in": list(TRUST_REPORT_KINDS)}, "audience": "owner"})],
        projections=[fields, _SELLER_FIELDS, {"_id": 0, "submission_id": 1}])
    copies = Counter(s["id"] for s in subs if isinstance(s["id"], str))
    subs = [s for s in subs if isinstance(s["id"], str) and copies[s["id"]] == 1 and keep(s)]
    sellers = {s.get("dealership_id") for s in subs}
    cards = await _render_cards(subs, [d for d in dealers if d["id"] in sellers], reports, set(), None) if subs else {}
    for sub in subs if fields is _LATER_FIELDS else ():
        cards[sub["id"]].update(photo_later(sub))
    return cards


_DEADLINE_CARD = ("id", "reference", "make_name", "model_name", "derivative_name", "year_registered", "year_of_production",
                  "dealership_province", "created_at", "submitted_at", "open_until", "can_place_cover", "tu_values_trade",
                  "tu_values_retail", "value_estimate", "thumbnail", "thumbnail_pending", "thumbnail_rev")


async def deadline_page(current: dict, scope: dict, own, r: DeadlinePage) -> dict:
    version = await live_changes.read_version(current)
    rows, facts = await deadline_ids(db, scope, own, r)
    cards = await cards_of([row["car"] for row in rows], _LATER_FIELDS, lambda s: s.get("dealership_id") not in own) if rows else {}
    return {"submissions": [{**{k: cards[row["car"]].get(k) for k in _DEADLINE_CARD}, "my_cover": row["my_cover"], "group": row["grp"]}
                            for row in rows if row["car"] in cards], **facts, "change_version": version}


@router.post("/cover/deadlines")
async def cover_deadlines(r: DeadlinePage, current: dict = Depends(require_pricing_agent)):
    """Give cover's Cover deadlines, a page at a time (#1444): every cover the caller gave, the first to close first. The
    server finds and counts them. The desk's own is POST /trading-desk/deadlines. Photos come from /cover/given/photos."""
    return await deadline_page(current, {"agent_user_id": current["id"]}, (), r)


class CoverDeclineIn(BaseModel):
    model_config = ConfigDict(extra="ignore")
    # Required (#443 review): the cover's updated_at as the owner saw it, so a changed price is never declined unseen.
    expected_version: str = Field(min_length=1, max_length=64)


def _car_title(sub: dict) -> str:
    return car_name(sub.get("year"), sub.get("make_name"), sub.get("model_name")) or sub.get("reference") or "a vehicle"


@router.post("/submissions/{sub_id}/covers/{cover_id}/decline")
async def decline_cover_offer(sub_id: str, cover_id: str, payload: CoverDeclineIn,
                              current: dict = Depends(get_current_user)):
    """The car's owner declines one cover (owner, 7 December 2026, #442). Only the owning dealership (an admin can't
    decline for it, as an admin can't order its reports), only while the deal is open (deal_open: after the car leaves
    the live feed too, #454), only an open cover exactly as the owner saw it (`expected_version`, required). All of it
    is checked under the car's cover lock, like a sale and a renewal, with the car and the clock read after the lock.
    The cover becomes `declined`: never offered to sell to and not the highest. Its dealer is told by a durable push,
    queued in the same transaction, and may give another price while the car is open for covers (place_cover_offer
    reopens it)."""
    from core import notify_outbox
    from core.deals import deal_open
    from routes.submission_edits import cover_state_lock
    if current.get("role") == "admin":
        raise HTTPException(403, "Only the vehicle's dealership can decline its covers.")
    # A decline changes a binding commercial offer: managers only, as recording the deal is (#443 review).
    if not is_manager(current):
        raise HTTPException(403, "Only managers on this dealership can decline covers. Please ask your admin to "
                                 "enable manager access.")
    sub = await db.submissions.find_one({"id": sub_id}, _CAR_CHECK)
    if not sub:
        raise HTTPException(404, "Valuation not found")
    if not await owns(current, sub):
        raise HTTPException(403, "Only the vehicle's dealership can decline its covers.")
    await docstore.prepare(db, notifications.TABLES)  # the declined dealer's email joins the transaction (#1130)
    async with write_guard(sub.get("dealership_id"), current):
        await docstore.lock(cover_state_lock(sub_id))
        now = datetime.now(timezone.utc)
        sub = await db.submissions.find_one({"id": sub_id}, _CAR_CHECK)
        if not sub or not await owns(current, sub):  # the car as it is now: moved or deleted while waiting
            raise HTTPException(403, "Only the vehicle's dealership can decline its covers.")
        me = await db.users.find_one({"id": current["id"]}, {"_id": 0, "is_manager": 1, "is_pricing_agent": 1})
        if not me or not is_manager(me):  # manager access removed while this waited for the lock
            raise HTTPException(403, "Only managers on this dealership can decline covers. Please ask your admin to "
                                     "enable manager access.")
        if not deal_open(sub):
            raise HTTPException(409, "This vehicle's deal is closed, so its covers can't change.")
        cover = await db.cover_offers.find_one({"id": cover_id, "submission_id": sub_id}, {"_id": 0})
        if not cover:
            raise HTTPException(404, "Cover not found")
        version = cover.get("updated_at") or cover.get("created_at")
        if (cover.get("status") or "active") != "active":
            raise HTTPException(409, "That cover has closed. Refresh and try again.")
        if payload.expected_version != version:
            raise HTTPException(409, "That cover changed since you opened it. Refresh and try again.")
        res = await db.cover_offers.update_one(
            # An old cover has no status and is open too (#1499).
            {"id": cover_id, "status": cover.get("status"), "updated_at": cover.get("updated_at")},
            {"$set": {"status": "declined", "declined_at": now.isoformat(), "declined_by": current["id"]}})
        if not res.modified_count:
            raise HTTPException(409, "That cover changed since you opened it. Refresh and try again.")
        if cover.get("agent_user_id"):
            await notify_outbox.enqueue(f"cover-declined:{cover_id}:{version}", "push", [cover["agent_user_id"]], {
                "title": "Your cover was declined",
                "message": f"Your cover of R{cover.get('price_zar') or 0:,} on {_car_title(sub)} was declined. "
                           + ("You can give another price while it's open for covers." if open_for_cover(sub)
                              else "It is closed for covers, so its price can't change now."),
                "action_url": f"/cover/{sub_id}", "kind": "lost", "pref": "cover_lost",
                "dealership_id": cover.get("agent_dealership_id"),
            })
            await notifications.email("cover_declined", user_id=cover["agent_user_id"], dealership_id=cover.get("agent_dealership_id"),
                                      key=f"cover-declined:{cover_id}:{version}", data={
                "amount": f"R{cover.get('price_zar') or 0:,}", "car": _car_title(sub),
                "next": ("You can give another price while it's open for covers." if open_for_cover(sub)
                         else "It is closed for covers, so its price can't change now."),
                "path": f"/cover/{sub_id}"})
    scopes = {f"d:{sub.get('dealership_id')}", f"d:{cover.get('agent_dealership_id')}"}
    docstore.after_commit(lambda: live_changes.bump(scopes))
    return {"ok": True, "cover": await db.cover_offers.find_one({"id": cover_id}, {"_id": 0})}


@router.get("/submissions/{sub_id}/covers")
async def list_covers_for_submission(sub_id: str, current: dict = Depends(get_current_user), activity: bool = False):
    """List covers on a submission. Owners and admins can request activity=1 for submission-wide offer times.
    Visible to (a) the submission owner's
    dealership, (b) admins, (c) the pricing agent who placed each cover.
    Not visible to other pricing agents to prevent price scanning.
    """
    is_admin = current.get("role") == "admin"
    # Capture before reading offers so a concurrent write is visible at the next dealer check.
    version = None if is_admin else await live_changes.read_version(current, dealer_only=True)
    # One statement, so one snapshot, for the car, an ordinary book and its people. Nothing of it is used before the
    # access check below.
    cars, book, *people = await docstore.read_together(db, [
        ("submissions", {"id": sub_id}), ("cover_offers", {"submission_id": sub_id}),
        *_people_reads(docstore.Via(1, "agent_user_id"), docstore.Via(1, "agent_dealership_id"), 2)],
        projections=[{"_id": 0, "dealership_id": 1}, {"_id": 0}, *_PEOPLE_FIELDS], pages={1: (None, 101)})
    if not cars:
        raise HTTPException(404, "Valuation not found")
    sub = cars[0]
    is_owner = await owns(current, sub)
    if not (is_admin or is_owner):
        # Pricing agent: only their own cover on this sub.
        if is_cover_agent(current):
            own = await db.cover_offers.find_one(
                {"submission_id": sub_id, "agent_user_id": current["id"]},
                {"_id": 0},
            )
            return {"covers": [own] if own else []}
        raise HTTPException(403, "Not authorised.")
    if len(book) > 100:  # a large book: the desk gets its rows and times from one snapshot
        async with docstore.transaction(db, isolation="repeatable_read") if activity else nullcontext():
            covers, counts, activity_summary = await _cover_book(sub_id, activity)
        people = await docstore.read_together(
            db, _people_reads(*_named_in(covers), 0), projections=_PEOPLE_FIELDS)
    else:
        covers, counts, activity_summary = await _cover_book(sub_id, activity, book)
    # Enrich with agent name + WhatsApp phone from the user record.
    users, theirs, given, pictures = people
    # Each cover names the dealership it was given for; one from before that was stored, the dealer's own (#1499).
    given_for = lambda c: c.get("agent_dealership_id") or agents.get(c["agent_user_id"], {}).get("dealership_id")  # noqa: E731
    agents = {}
    for u in users:
        info = u.get("dealer_info") or {}
        agents[u["id"]] = {
            "name": (
                (info.get("first_name") or "") + " " + (info.get("last_name") or "")
            ).strip() or "Pricing agent",
            "phone": info.get("phone") or "",
            "dealership_id": u.get("dealership_id"),
            # Round profile pic rendered next to the agent's name in
            # the covers row so the receiving dealer instantly
            # recognises who placed the bind. Fall back to the
            # legacy `dealer_info.profile_photo` key just in case
            # older records still use it.
            "profile_pic": u.get("profile_pic") or info.get("profile_photo") or None,
        }
    dship_map: dict[str, dict] = {d["id"]: d for d in [*theirs, *given]}
    for c in covers:
        a = agents.get(c["agent_user_id"], {})
        d = dship_map.get(given_for(c)) or {}
        c["agent_name"] = a.get("name")
        c["agent_phone"] = a.get("phone")
        c["agent_dealership_name"] = d.get("name") or ""
        c["agent_dealership_province"] = d.get("province")  # the dealership's province (#211)
        c["agent_profile_pic"] = a.get("profile_pic")
    # Pictures moved to the photo store (#585): a cached link to the display copy, valid only with this car.
    from core.auth import sign_photo_grant
    sign = lambda p: sign_photo_grant(p, current.get("_session") or {}, current)  # noqa: E731
    pics = user_photos.cover_profiles([p for p in pictures if not agents.get(p["id"], {}).get("profile_pic")], sub_id, sign)
    for c in covers:
        c["agent_profile_pic"] = c["agent_profile_pic"] or pics.get(c["agent_user_id"])
    return {"covers": covers, "counts": counts, "change_version": version,
            **({"activity": activity_summary} if activity else {})}


_PEOPLE_FIELDS = [
    # An agent's picture is `profile_pic`, at the top of their record; `dealer_info.profile_photo` is a legacy key.
    {"_id": 0, "id": 1, "dealership_id": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1,
     "dealer_info.phone": 1, "dealer_info.profile_photo": 1, "profile_pic": 1},
    {"_id": 0, "id": 1, "name": 1, "province": 1},
    {"_id": 0, "id": 1, "name": 1, "province": 1},
    user_photos.PROFILE_FIELDS,
]


def _people_reads(agents, given_for, part: int) -> list:
    """read_together's reads, from number `part` on, of the covering agents, their own dealerships, the dealerships
    their covers were given for (a group manager acts for a branch, a dealer may have moved: #1499) and their pictures."""
    return [("users", {"id": agents}), ("dealerships", {"id": docstore.Via(part, "dealership_id")}),
            ("dealerships", {"id": given_for}), (user_photos.COLL, {"id": agents})]


def _named_in(covers: list) -> tuple:
    """The agents and the dealerships these covers name, for _people_reads."""
    return tuple({"$in": list({c.get(field) for c in covers} - {None, ""})} for field in ("agent_user_id", "agent_dealership_id"))


async def _cover_rows(sub_id: str, fields: dict) -> tuple[list, int]:
    """The first 100 covers: open first, then the accepted one (the sale's buyer is always listed, #1126 review), then
    the rest, highest within each group."""
    query = {"submission_id": sub_id}
    active = {**query, "status": {"$in": ["active", None, ""]}}
    covers = await db.cover_offers.find(active, fields).sort("price_zar", -1).limit(100).to_list(100)
    open_rows = len(covers)
    for status in ("accepted", {"$nin": ["active", None, "", "accepted"]}):
        if len(covers) >= 100:
            break
        # A cover may have closed between reads in the ordinary (non-snapshot) list.
        covers += await db.cover_offers.find({**query, "status": status, "id": {"$nin": [c["id"] for c in covers]}},
                                             fields).sort("price_zar", -1).limit(100 - len(covers)).to_list(100 - len(covers))
    return covers, open_rows


async def _cover_book(sub_id: str, activity: bool, book: list | None = None) -> tuple[list, dict, dict | None]:
    """`book`: every cover of the car, already read, when there are at most 100."""
    query = {"submission_id": sub_id}
    # Group an ordinary book stably, preserving price order within each group. Large books still select open and
    # accepted covers before the cap.
    if book is not None:
        covers = sorted(docstore._sorted(book, [("price_zar", -1)]),
                        key=lambda row: 0 if (row.get("status") or "active") == "active" else
                        1 if row.get("status") == "accepted" else 2)
        open_count = sum((c.get("status") or "active") == "active" for c in covers)
        total = len(covers)
    else:
        covers, open_count = await _cover_rows(sub_id, {"_id": 0})
        if open_count == 100:
            open_count = await db.cover_offers.count_documents({**query, "status": {"$in": ["active", None, ""]}})
        total = max(await db.cover_offers.count_documents(query), len(covers), open_count)
    counts = {"open": open_count, "all": total}
    if not activity:
        return covers, counts, None

    summary = cover_activity.ActivitySummary()
    for cover in covers:
        revision, uncertain = cover_activity.latest_revision(cover)
        cover["price_revision"] = revision
        cover["price_history_incomplete"] = uncertain
        summary.add(cover, revision, uncertain)
    truncated = counts["all"] > len(covers)
    if truncated:
        async for cover in db.cover_offers.find(
            {**query, "id": {"$nin": [c["id"] for c in covers]}}, cover_activity.PROJECTION,
        ):
            revision, uncertain = cover_activity.latest_revision(cover)
            summary.add(cover, revision, uncertain)
    return covers, counts, summary.result(truncated)




@router.get("/cover/received-batch")
async def received_cover_batch(ids: list[str] = Query(..., min_length=1, max_length=12),
                               current: dict = Depends(get_current_user)):
    """Compact received offers for up to twelve cars on the dealer's Home worklist."""
    from routes.submissions import my_submissions_scope
    if any(not sid or len(sid) > 128 for sid in ids):
        raise HTTPException(422, "Invalid submission id")
    scope = await my_submissions_scope(current)
    fields = {"_id": 0, "id": 1, "agent_user_id": 1, "agent_dealership_id": 1, "price_zar": 1, "status": 1, "created_at": 1}
    people_fields = [{"_id": 0, "id": 1, "dealership_id": 1, "dealer_info.first_name": 1, "dealer_info.last_name": 1},
                     *_PEOPLE_FIELDS[1:3]]
    # The cars this dealer owns, their offers and who made them, in one statement.
    cars, offers, *people = await docstore.read_together(db, [
        ("submissions", {**scope, "id": {"$in": ids}}), ("cover_offers", {"submission_id": docstore.Via(0, "id")}),
        *_people_reads(docstore.Via(1, "agent_user_id"), docstore.Via(1, "agent_dealership_id"), 2)[:3]],
        projections=[{"_id": 0, "id": 1}, {**fields, "submission_id": 1}, *people_fields], pages={1: (None, 101)})
    result = {car["id"]: [] for car in cars}
    if not result:
        return {"covers": {}}
    # Home's activity feed includes closed offers. Keep the book's open-first order and
    # per-car cap. Small books across the whole worklist fit in a single bounded query.
    failed = []
    if len(offers) <= 100 and all(isinstance(c.get("submission_id"), str) for c in offers):
        offers = docstore._sorted(offers, [("price_zar", -1)])
        for cover in sorted(offers, key=lambda c: (c.get("status") or "active") != "active"):
            result[cover.pop("submission_id")].append(cover)
    else:
        for sid in list(result):
            try:
                result[sid], _ = await _cover_rows(sid, fields)
            except Exception:
                logger.exception("Could not read received covers for a Home vehicle")
                del result[sid]
                failed.append(sid)
        covers = [c for rows in result.values() for c in rows]
        people = await docstore.read_together(db, _people_reads(*_named_in(covers), 0)[:3], projections=people_fields)
    users, *homes = people
    agents, dealers = {row["id"]: row for row in users}, {row["id"]: row for rows in homes for row in rows}
    for rows in result.values():
        for cover in rows:
            user = agents.get(cover.pop("agent_user_id", None), {})
            info = user.get("dealer_info") or {}
            # The dealership a cover was given for, or the dealer's own on a cover from before that was stored (#1499).
            dealer = dealers.get(cover.pop("agent_dealership_id", None) or user.get("dealership_id"), {})
            cover.update(agent_name=" ".join(filter(None, [info.get("first_name"), info.get("last_name")])) or None,
                         agent_dealership_name=dealer.get("name"), agent_dealership_province=dealer.get("province"))
    return {"covers": result, **({"failed": failed} if failed else {})}


class AdminCoverVehicle(BaseModel):
    year: Optional[int] = None
    make: Optional[str] = None
    model: Optional[str] = None


class AdminCoverHistoryItem(BaseModel):
    price_zar: float
    note: Optional[str] = None
    placed_at: Optional[str] = None


class AdminCoverRow(BaseModel):
    id: str
    submission_id: str
    submission_reference: Optional[str] = None
    vehicle: AdminCoverVehicle = Field(default_factory=AdminCoverVehicle)
    agent_user_id: str
    agent_name: Optional[str] = None
    agent_dealership_id: Optional[str] = None
    agent_dealership_name: Optional[str] = None
    price_zar: float
    note: Optional[str] = None
    status: str
    history: list[AdminCoverHistoryItem] = Field(default_factory=list)
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class AdminCoversResponse(BaseModel):
    covers: list[AdminCoverRow]
    total: int
    limit: int
    offset: int


def _agent_display_name(user: Optional[dict]) -> Optional[str]:
    """Mirror the convention used by `/admin/dealers`: prefer the dealer's
    first+last name, fall back to the user's email local-part."""
    if not user:
        return None
    info = user.get("dealer_info") or {}
    first = (info.get("first_name") or "").strip()
    last = (info.get("last_name") or "").strip()
    name = (first + " " + last).strip()
    if name:
        return name
    email = user.get("email") or ""
    return email.split("@", 1)[0] or None


@router.get("/admin/covers", response_model=AdminCoversResponse)
async def admin_list_covers(
    current: dict = Depends(require_admin),
    from_: Optional[str] = Query(default=None, alias="from"),
    to: Optional[str] = Query(default=None),
    agent_user_id: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
):
    """Platform-wide cover-offer ledger for the admin cockpit.

    Introduced 2026-10-20 to replace the Phase 4b client-side rebuild
    on `/admin/cover-history` (which was fetching `/admin/submissions`
    then firing `/submissions/{id}/covers` N+1). This endpoint pulls
    `cover_offers` directly, applies optional date / agent / status
    filters, and enriches each row with the submission reference +
    vehicle label, agent display name and dealership name — using
    batch lookups so there's no per-row round-trip.

    Response shape documented via Pydantic so OpenAPI finally sees it.
    """

    q: dict[str, Any] = {}
    if from_ or to:
        rng: dict[str, Any] = {}
        try:  # text that isn't a date failed the whole page, or quietly listed nothing (#1499)
            for value in (from_, to):
                if value:
                    datetime.fromisoformat(value) + timedelta(days=1)
        except (ValueError, OverflowError):
            raise HTTPException(400, "Use a date such as 2026-12-31.") from None
        if from_:
            rng["$gte"] = from_
        if to:
            # A bare date means "up to and including that day": stored times like 2026-11-30T08:00 sort after
            # "2026-11-30", so `$lte` dropped the whole last day (RTE-19..28).
            if len(to) == 10:
                from datetime import date as _date, timedelta as _td
                rng["$lt"] = (_date.fromisoformat(to) + _td(days=1)).isoformat()
            else:
                rng["$lte"] = to
        q["created_at"] = rng
    if agent_user_id:
        q["agent_user_id"] = agent_user_id
    if status:
        q["status"] = status

    total = await db.cover_offers.count_documents(q)
    rows = (
        await db.cover_offers.find(q, {"_id": 0})
        .sort("created_at", -1)
        .skip(offset)
        .limit(limit)
        .to_list(length=limit)
    )

    # Batch enrichment: resolve every agent user, agent dealership and
    # submission once, then stitch names onto each row. Avoids N+1.
    submission_ids = {r.get("submission_id") for r in rows if r.get("submission_id")}
    agent_ids = {r.get("agent_user_id") for r in rows if r.get("agent_user_id")}
    dealership_ids = {
        r.get("agent_dealership_id") for r in rows if r.get("agent_dealership_id")
    }

    sub_map: dict[str, dict] = {}
    user_map: dict[str, dict] = {}
    dship_map: dict[str, dict] = {}

    if submission_ids:
        async for s in db.submissions.find(
            {"id": {"$in": list(submission_ids)}},
            {
                "_id": 0,
                "id": 1,
                "reference": 1,
                "year": 1,
                "year_of_production": 1,
                "make_name": 1,
                "model_name": 1,
            },
        ):
            sub_map[s["id"]] = s
    if agent_ids:
        async for u in db.users.find(
            {"id": {"$in": list(agent_ids)}},
            {"_id": 0, "id": 1, "email": 1, "dealer_info": 1},
        ):
            user_map[u["id"]] = u
    if dealership_ids:
        async for d in db.dealerships.find(
            {"id": {"$in": list(dealership_ids)}}, {"_id": 0, "id": 1, "name": 1}
        ):
            dship_map[d["id"]] = d

    out: list[dict] = []
    for r in rows:
        sub = sub_map.get(r.get("submission_id")) or {}
        agent = user_map.get(r.get("agent_user_id"))
        dship = dship_map.get(r.get("agent_dealership_id") or "")
        vehicle = {
            "year": sub.get("year") or sub.get("year_of_production"),
            "make": sub.get("make_name"),
            "model": sub.get("model_name"),
        }
        out.append(
            {
                "id": r.get("id"),
                "submission_id": r.get("submission_id"),
                "submission_reference": sub.get("reference"),
                "vehicle": vehicle,
                "agent_user_id": r.get("agent_user_id"),
                "agent_name": _agent_display_name(agent),
                "agent_dealership_id": r.get("agent_dealership_id"),
                "agent_dealership_name": (dship or {}).get("name"),
                "price_zar": r.get("price_zar"),
                "note": r.get("note"),
                "status": r.get("status"),
                "history": r.get("history") or [],
                "created_at": r.get("created_at"),
                "updated_at": r.get("updated_at"),
            }
        )

    return {
        "covers": out,
        "total": total,
        "limit": limit,
        "offset": offset,
    }


__all__ = [
    "router",
    "_sanitise_sub_for_pricing_agent",
    "require_pricing_agent",
]
