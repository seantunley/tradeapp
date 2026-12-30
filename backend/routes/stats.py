"""Statistics: deal outcomes, covers in the last 30 days and the admin dashboard figures."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Header, HTTPException

import docstore

from core import live_changes
from core.auth import get_current_user, require_admin
from core.config import ARCHIVE_AFTER_DAYS
from core.db import db
from core.dealerships import _get_user_dealership_id
from core.tenancy import visible_dealerships
from core.deals import COUNTED, auto_expire_pending_deal_outcomes, counted_sql
from core.list_thumbnails import reuse_thumbnails
from core.report_catalog import REPORT_CATALOG
from core.util import SAST, parse_iso
from core.vehicle_page import OutcomePage, outcome_ids

router = APIRouter()


MIN_AGGREGATE = 10  # cars, before a cross-dealer total is shown


@router.get("/stats/covers-30d")
async def public_covers_last_30_days(current: dict = Depends(get_current_user)):
    """Sum of TradeAPP Cover Prices given to dealers in the last 30 days.

    Rendered on the home-page "Earn Rewards" flip banner so every user
    sees a live running figure of how much cover TradeAPP has issued
    recently. Uses `priced_at` and the dealer-facing offer amount
    (`price` / `offer_to_dealer_zar` / `admin_pricing.offer_to_dealer_zar`).
    Auth is required (uses `get_current_user`) so the number stays behind
    the login wall.
    """
    # Whole days before today, rounded to R10 000: the figure changes at most once a day, so watching it can't
    # reveal what one car was priced at (no differencing), on top of the minimum number of cars.
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    cutoff = today - timedelta(days=30)
    cutoff_iso = cutoff.isoformat()
    # The explicit `price` field (top-level, set when the admin priced the vehicle), else `offer_to_dealer_zar`, else the
    # nested `admin_pricing.offer_to_dealer_zar`. A re-submitted car counts once (CORE-16). Postgres adds up the numbers;
    # an amount stored as anything else comes back and is read here.
    cars = db.submissions
    async with docstore._acquire(await cars._conn_pool()) as conn:
        row = await conn.fetchrow(f"""
            SELECT count(*) FILTER (WHERE jsonb_typeof(amount) = 'number') AS cars,
                   sum(CASE WHEN jsonb_typeof(amount) = 'number' THEN amount::numeric END) AS total,
                   array_agg(amount::text) FILTER (WHERE jsonb_typeof(amount) <> 'number') AS other
              FROM (SELECT CASE WHEN doc->'price' <> ALL('{{"null",0,false,"\\"\\"",[],"{{}}"}}'::jsonb[]) THEN doc->'price'
                                ELSE coalesce(nullif(doc->'offer_to_dealer_zar', 'null'),
                                              nullif(doc #> '{{admin_pricing,offer_to_dealer_zar}}', 'null')) END AS amount
                      FROM (SELECT doc || '{{}}'::jsonb AS doc FROM {cars._light_tbl}
                             WHERE (doc->>'priced_at') COLLATE "C" >= $1 AND (doc->>'priced_at') COLLATE "C" < $2
                            OFFSET 0) cars
                     WHERE doc->>'status' = 'priced' AND doc->'retracted' IS DISTINCT FROM 'true'::jsonb) amounts""",
            cutoff_iso, today.isoformat())
    total, count = float(row["total"] or 0), row["cars"]
    for amount in row["other"] or ():
        try:
            total += float(json.loads(amount))
            count += 1
        except (TypeError, ValueError):
            continue
    # With only a few cars in it the total gives away individual dealers' prices, so it is hidden until it is a
    # real aggregate (tenancy). The app hides the figure when total_zar is null.
    if count < MIN_AGGREGATE:
        return {"total_zar": None, "count": count, "since": cutoff_iso}
    return {"total_zar": round(total, -4), "count": count, "since": cutoff_iso}


@router.get("/stats/deal-outcomes")
async def deal_outcomes_stats(current: dict = Depends(get_current_user)):
    """Roll-up of deal-tracking outcomes across the caller's visible
    submissions. Powers the Home-screen "Deal Outcomes" reporting tile.

    Scope:
      • Admin — all non-pending submissions across every dealership.
      • Pricing agent — same scope as an admin (they see their own
        dealership's submissions, and the Give Cover flow is separate).
      • Dealer — submissions owned by their DEALERSHIP (any teammate).

    Outcome buckets:
      • pending   — dealer hasn't answered "Did you do the deal?" yet
                     (deal is null OR deal.done is null/missing).
      • deal_done — dealer answered Yes (deal.done === true).
      • no_deal   — dealer answered No  (deal.done === false).

    Also returns `sold`: how many "deal_done" also have deal.sold === true. There is no profit figure: dealers no
    longer record a buy-in (#819, #833).

    We deliberately EXCLUDE `status == "pending"` submissions from every
    bucket because the deal-tracking UI is hidden until the vehicle is
    priced — nothing to record an outcome against yet.
    """
    role = current.get("role")
    # Build the mongo filter for submissions we should count.
    # Exclude retracted submissions (Aug 2026 Edit & Re-submit) — they've
    # been superseded by a `-vN` version and would double-count outcomes.
    #
    # Aug 2026 refinement: dealers can now mark deal-done / no-deal on
    # `pending` (still-un-priced) submissions too, so those must
    # participate in the stats when they carry a real outcome. The
    # query therefore includes ANY non-retracted submission that is
    # either priced OR has an explicit deal.done value.
    scope: dict = {}
    if role != "admin":
        my_dship = await _get_user_dealership_id(current)
        # Legacy submissions without dealership_id fall back to the ownership check.
        scope = {"$or": [{"dealership_id": await visible_dealerships(current)}, {"dealer_id": current.get("id")}]
                 } if my_dship else {"dealer_id": current.get("id")}

    cars = db.submissions
    pool = await cars._conn_pool()
    where = cars._where()
    mine = cars._filter_sql(where, scope) if scope else "true"
    if not mine or not where.exact:
        raise RuntimeError("the caller's cars can't be told in SQL")
    where.args.append((datetime.now(timezone.utc) - timedelta(days=ARCHIVE_AFTER_DAYS)).isoformat())
    async with docstore._acquire(pool) as conn:
        row = await conn.fetchrow(f"""
            SELECT count(*) FILTER (WHERE done = 'true') AS deal_done, count(*) FILTER (WHERE done = 'false') AS no_deal,
                   count(*) FILTER (WHERE done = 'true' AND doc #> '{{deal,sold}}' = 'true') AS sold, count(*) AS total,
                   array_agg(doc->>'id') FILTER (WHERE coalesce(done NOT IN ('true', 'false'), true)
                       AND doc->>'status' = 'priced' AND (doc->>'created_at') COLLATE "C" < ${len(where.args)}) AS unanswered
              FROM (SELECT doc, doc #> '{{deal,done}}' AS done
                      FROM (SELECT doc || '{{}}'::jsonb AS doc FROM {cars._light_tbl} WHERE {mine} OFFSET 0) cars) cars
             WHERE doc->'retracted' IS DISTINCT FROM 'true'::jsonb AND {counted_sql("(doc->'deal')")}
               AND (doc->>'status' IS DISTINCT FROM 'pending' OR done IN ('true', 'false'))""", *where.args)
    # Retroactively close any submission that expired without a dealer-recorded outcome, in the caller's scope only.
    swept = await auto_expire_pending_deal_outcomes({"id": {"$in": row["unanswered"]}}) if row["unanswered"] else 0
    return {
        "pending": row["total"] - row["deal_done"] - row["no_deal"] - swept,
        "deal_done": row["deal_done"],
        "no_deal": row["no_deal"] + swept,
        "sold": row["sold"],
        "total": row["total"],
    }


@router.get("/stats/deal-outcomes/list")
async def deal_outcomes_list(current: dict = Depends(get_current_user), snapshot: bool = False,
                             pictures: bool = True, accept: str | None = Header(None)):
    """Full deal-outcomes report — the list of dealership submissions
    (last 90 days) that have a TradeAPP offer recorded, grouped by
    outcome bucket. Powers the "Deal Outcomes" report screen.

    Filters:
      • Dealership-wide (not just the caller's own submissions).
      • Only submissions with `status != 'pending'` (dealer must have
        seen an offer before we can ask if they did the deal).
      • Only submissions priced within the last 90 days.

    `pictures=0`: rows come without their photo and say `thumbnail_pending`; the app asks for the ones on
    screen (/submissions/photos, #1459).

    Returns three lists + counts + percentages. Pending submissions do
    NOT count toward the deal-done / no-deal percentage split.
    """
    query, scope, _ = await _recent_outcomes(current)
    # Retroactively close any submission that expired without a
    # dealer-recorded outcome, so the report always reflects the
    # up-to-date bucketing. Copy the query so the sweep uses the same
    # scope (dealership / dealer_id) as the listing.
    if not snapshot:
        await auto_expire_pending_deal_outcomes(dict(query))
    version = await live_changes.read_version(current, dealer_only=True)

    projection = {**_OUTCOME_FIELDS, **({"thumbnail": 1} if pictures else _LATER)}
    pending_list, done_list, nod_list = [], [], []
    async for s in db.submissions.find(query, projection):
        done_val = (s.get("deal") or {}).get("done")
        row = _outcome_row(s, pictures)
        if done_val is True:
            done_list.append(row)
        elif done_val is False:
            nod_list.append(row)
        else:
            pending_list.append(row)

    # One bounded image budget across all three buckets, after the scoped read.
    if isinstance(accept, str) and accept.startswith("application/json; thumbs="):
        reuse_thumbnails(pending_list + done_list + nod_list, "front_photo", accept, current["id"])
    return {
        "change_version": version,
        **_outcome_summary({"pending": len(pending_list), "deal_done": len(done_list), "no_deal": len(nod_list)}),
        "pending": pending_list,
        "deal_done": done_list,
        "no_deal": nod_list,
    }


async def _recent_outcomes(current: dict) -> tuple[dict, dict, str]:
    """The cars of the last 90 days, as a filter; the caller's part of it; and the day it starts."""
    ninety_days_ago = (datetime.now(timezone.utc) - timedelta(days=90)).isoformat()
    # Aug 2026: include pending submissions that already carry a
    # dealer-recorded outcome (deal.done true/false). For those we use
    # `submitted_at` as the date proxy since they have no `priced_at`.
    query: dict = {
        "$and": [
            {
                "$or": [
                    {"status": {"$ne": "pending"}, "priced_at": {"$gte": ninety_days_ago}},
                    {"deal.done": {"$in": [True, False]}, "submitted_at": {"$gte": ninety_days_ago}},
                    {"deal.done": {"$in": [True, False]}, "created_at": {"$gte": ninety_days_ago}},
                ]
            },
            # Exclude retracted (Edit & Re-submit) originals — the -vN
            # replacement is what counts for outcomes.
            {"retracted": {"$ne": True}},
            COUNTED,
        ],
    }
    scope: dict = {}
    if current.get("role") != "admin":
        scope = {"dealer_id": current.get("id")}
        if await _get_user_dealership_id(current):
            scope = {"$or": [{"dealership_id": await visible_dealerships(current)}, scope]}
        query["$and"].append(scope)
    return query, scope, ninety_days_ago


_OUTCOME_FIELDS = {"_id": 0, **dict.fromkeys((
    "id", "reference", "license_number", "make_name", "model_name", "derivative_name", "year", "mileage", "colour",
    "price", "priced_at", "status", "deal", "dealer_offer_zar", "submitted_by_name"), 1)}
_LATER = {"updated_at": 1, "thumbnail_rev": 1}  # tell the app when a photo it kept may have changed


def _outcome_row(s: dict, pictures: bool) -> dict:
    deal = s.get("deal") or {}
    row = {
        "id": s.get("id"),
        "reference": s.get("reference"),
        "license_number": s.get("license_number"),
        "make_name": s.get("make_name"),
        "model_name": s.get("model_name"),
        "derivative_name": s.get("derivative_name"),
        "year": s.get("year"),
        "mileage": s.get("mileage"),
        "colour": s.get("colour"),
        "price": s.get("price"),
        "priced_at": s.get("priced_at"),
        # My offer as the car's page reads it: the deal's, else an older car's own field.
        "dealer_offer_zar": s.get("dealer_offer_zar") if deal.get("dealer_offer_zar") is None else deal["dealer_offer_zar"],
        "front_photo": s.get("thumbnail"),  # small JPEG made at submission time (#160)
        "sold": deal.get("sold") is True,
        "recon_cost_zar": deal.get("recon_cost_zar"),
        "sold_price_zar": deal.get("sale_price_zar"),  # the stored field is sale_price_zar (CORE-15)
        "submitted_by_name": s.get("submitted_by_name"),
        # Auto-expired rows are ones the system closed on the
        # dealer's behalf after ARCHIVE_AFTER_DAYS days without a
        # recorded outcome. Frontend badges these differently so
        # dealers know they can still override.
        "auto_expired": deal.get("auto_expired") is True,
        "expired_at": deal.get("expired_at"),
    }
    if not pictures:
        row.update(thumbnail_pending=True, updated_at=s.get("updated_at"), thumbnail_rev=s.get("thumbnail_rev"))
    return row


def _outcome_summary(counts: dict) -> dict:
    # Percentage of ANSWERED submissions that ended in a deal.
    # Pending are excluded from the denominator per product spec.
    answered = counts["deal_done"] + counts["no_deal"]
    return {"period_days": 90, "counts": counts,
            "percentages": {key: round((counts[key] / answered) * 100, 1) if answered else 0.0
                            for key in ("deal_done", "no_deal")}}


@router.post("/stats/deal-outcomes/page")
async def deal_outcomes_page(payload: OutcomePage, current: dict = Depends(get_current_user)):
    """A page of one bucket of the report above, for the dealers' screen (#1444): the same cars, rows and figures, found
    and sorted by the server. `snapshot` skips the expiry sweep. Search terms belong in the body only."""
    if current["role"] != "dealer":
        raise HTTPException(403, "Only dealers can view these lists")
    query, scope, since = await _recent_outcomes(current)
    version = await live_changes.read_version(current, dealer_only=True)
    ids, due, counts, page = await outcome_ids(db, scope, since, payload)
    if due and not payload.snapshot and await auto_expire_pending_deal_outcomes(dict(query)):
        version = await live_changes.read_version(current, dealer_only=True)
        ids, _, counts, page = await outcome_ids(db, scope, since, payload)
    rows = {s["id"]: _outcome_row(s, False) for s in await db.submissions.find(
        {"$and": [query, {"id": {"$in": ids}}]}, {**_OUTCOME_FIELDS, **_LATER}).to_list(None)} if ids else {}
    return {"change_version": version, **_outcome_summary(counts), **page,
            "submissions": [rows[sid] for sid in ids if sid in rows]}


@router.get("/admin/stats/deal-outcomes-by-dealer")
async def deal_outcomes_by_dealer(current: dict = Depends(require_admin)):
    """Per-dealership deal-outcomes roll-up for the Admin Cockpit home.

    Returns a list of dealerships (sorted with the most pending outcomes
    at the top so the admin can prioritise chasing them), each with
    pending / deal_done / no_deal counts, how many of the "deal done"
    submissions ultimately sold. Legacy
    submissions without a `dealership_id` are grouped under a synthetic
    dealership derived from the `dealer_name` snapshot.
    """
    # Build a dealer_id -> dealership_id map so we can bucket legacy
    # submissions (that only have `dealer_id` on them) into the right
    # dealership. Dealers with `dealership_id` on the user record fall
    # into their own dealership; the rest map to a "no dealership" catch
    # all so nothing is lost from the report.
    users_cursor = db.users.find(
        {"role": "dealer"},
        {"_id": 0, "id": 1, "dealership_id": 1, "dealer_info": 1, "email": 1},
    )
    dealer_to_dship: dict = {}
    dealer_display: dict = {}
    async for u in users_cursor:
        dealer_to_dship[u.get("id")] = u.get("dealership_id")
        info = u.get("dealer_info") or {}
        dealer_display[u.get("id")] = (
            f"{info.get('first_name','').strip()} {info.get('last_name','').strip()}".strip()
            or u.get("email")
            or "Unknown dealer"
        )

    dealerships_cursor = db.dealerships.find(
        {}, {"_id": 0, "id": 1, "name": 1, "trading_name": 1}
    )
    dship_name: dict = {}
    async for d in dealerships_cursor:
        dship_name[d.get("id")] = (
            d.get("trading_name") or d.get("name") or "Unnamed dealership"
        )

    # Aggregate submissions.
    buckets: dict = {}  # key -> stats dict

    # Retroactively close expired submissions with no recorded outcome
    # so the per-dealer roll-up reflects the up-to-date bucketing. Admin
    # scope: no dealer filter — sweep everything.
    await auto_expire_pending_deal_outcomes({"status": "priced"})

    def _b(key: str, name: str) -> dict:
        if key not in buckets:
            buckets[key] = {
                "dealership_id": key,
                "name": name,
                "pending": 0,
                "deal_done": 0,
                "no_deal": 0,
                "sold": 0,
                "total": 0,
            }
        return buckets[key]

    cursor = db.submissions.find(
        {"status": {"$ne": "pending"}, "retracted": {"$ne": True}, **COUNTED},  # same scope as the dealer view (CORE-16)
        {"_id": 0, "deal": 1, "dealership_id": 1, "dealer_id": 1, "dealer_name": 1, "company_name": 1},
    )
    async for s in cursor:
        dship_id = s.get("dealership_id") or dealer_to_dship.get(s.get("dealer_id"))
        if dship_id:
            key = f"dship:{dship_id}"
            name = dship_name.get(dship_id) or s.get("company_name") or "Unnamed dealership"
        else:
            # Legacy submission with no dealership — group by the dealer
            # user id so at least each seller shows up separately.
            did = s.get("dealer_id") or "unknown"
            key = f"user:{did}"
            name = (
                dealer_display.get(did)
                or s.get("dealer_name")
                or s.get("company_name")
                or "Legacy / unassigned"
            )
        b = _b(key, name)
        b["total"] += 1
        deal = s.get("deal") or {}
        done_val = deal.get("done")
        if done_val is True:
            b["deal_done"] += 1
            if deal.get("sold") is True:
                b["sold"] += 1
        elif done_val is False:
            b["no_deal"] += 1
        else:
            b["pending"] += 1

    # Sort: most-pending first, then by total desc, then name.
    dealers = sorted(
        buckets.values(),
        key=lambda x: (-x["pending"], -x["total"], x["name"].lower()),
    )
    return {"dealers": dealers, "dealership_count": len(dealers)}


@router.get("/admin/stats/home-mtd")
async def admin_home_mtd_stats(current: dict = Depends(require_admin)):
    """Month-to-date roll-up for the Admin Cockpit Home screen.

    Covers the window from the 1st of the current month through *now* and returns:
      - Evaluations priced this month.
      - Reports ordered (count, plus a per-type breakdown).
      - Cars covered by pricing agents (count + total cover value).
    """
    # The month starts at 00:00 SAST on the 1st (RPT-17..24: it used to start 2 h late, at UTC).
    now = datetime.now(timezone.utc)
    local_now = now.astimezone(SAST)
    start = datetime(local_now.year, local_now.month, 1, tzinfo=SAST).astimezone(timezone.utc)
    start_iso = start.isoformat()
    now_iso = now.isoformat()

    totals = await _month_totals(start_iso)
    if totals is None:
        totals = await _month_documents(start)
    priced_count, report_count, reports_by_type, covers_count, covers_total_zar = totals

    return {
        "period": {
            "start": start_iso,
            "end": now_iso,
            "month": local_now.strftime("%Y-%m"),
        },
        "evaluations": {"priced_count": priced_count},
        "reports": {"count": report_count, "by_type": reports_by_type},
        "covers": {"count": covers_count, "total_zar": covers_total_zar},
    }


async def _month_totals(start_iso: str):
    """Admin only. Keep counts, sums and the last label per type in a single snapshot.
    The original report uses lexical dates, with an additional ISO parse for priced cars.
    Defer nonstandard documents to its lossless path. No totals are cached.
    """
    if not isinstance(db.submissions, docstore.Collection):
        return None
    async with docstore.read_connection(db, ("submissions", "report_orders", "cover_offers")) as conn:
        cars, orders, offers = db.submissions, db.report_orders, db.cover_offers
        where = cars._where()
        where.arg(start_iso)

        # The date's index narrows the read and each document is unpacked once (#1444). A string range never matches a
        # missing date. Arrays may contain a matching value.
        def since(coll, table, field):
            near = coll._filter_sql(where, {field: {"$gte": start_iso}})
            lossy = docstore._read_whole_sql(coll._flags_tbl, where.args)
            return f"""(SELECT seq, doc || '{{}}'::jsonb AS doc, {lossy} AS lossy FROM {table} WHERE {near} OFFSET 0) month
                       WHERE (jsonb_typeof(doc->'{field}') = 'array' OR
                              (jsonb_typeof(doc->'{field}') = 'string' AND doc->>'{field}' COLLATE "C" >= $1))"""

        rows = await conn.fetch(f"""
            WITH reports AS (
                SELECT coalesce(nullif(doc->>'type', ''), 'unknown') COLLATE "C" AS kind,
                       min(seq) AS first_seen, max(seq) AS last_seen, count(*) AS n,
                       bool_or(lossy OR jsonb_typeof(doc->'ordered_at') = 'array'
                               OR jsonb_typeof(doc->'type') NOT IN ('string','null')
                               OR jsonb_typeof(doc->'name') NOT IN ('string','null')) AS unusual
                  FROM {since(orders, orders._tbl, 'ordered_at')} GROUP BY 1
            )
            SELECT 'cars' AS category, count(*) AS n, NULL::text AS kind, NULL::text AS label,
                   NULL::numeric AS amount, NULL::bigint AS first_seen,
                   bool_or(lossy OR 'array' IN (jsonb_typeof(doc->'status'), jsonb_typeof(doc->'retracted'))
                           OR (right(stamp, 6) <> '+00:00' AND right(stamp, 1) <> 'Z')
                           OR translate(stamp, '123456789', '000000000') NOT IN
                               ('0000-00-00T00:00:00.000000+00:00', '0000-00-00T00:00:00+00:00',
                                '0000-00-00T00:00:00.000000Z', '0000-00-00T00:00:00Z')
                           OR substr(stamp, 12, 2) > '23' OR substr(stamp, 18, 2) > '59'
                           OR NOT pg_input_is_valid(stamp, 'timestamptz')) AS unusual
              FROM (SELECT *, doc->>'priced_at' AS stamp FROM {since(cars, cars._light_tbl, 'priced_at')}) cars
             WHERE (doc->>'status' = 'priced' OR jsonb_typeof(doc->'status') = 'array')
               AND doc->'retracted' IS DISTINCT FROM 'true'::jsonb  -- withdrawn: its edited version counts (#1499)
            UNION ALL
            SELECT 'covers', count(*), NULL, NULL,
                   sum(CASE WHEN jsonb_typeof(doc->'price_zar') = 'number'
                            THEN trunc((doc->>'price_zar')::numeric) END), NULL,
                   bool_or(lossy OR jsonb_typeof(doc->'created_at') = 'array'
                           OR jsonb_typeof(doc->'price_zar') NOT IN ('number','null'))
              FROM {since(offers, offers._tbl, 'created_at')}
            UNION ALL
            SELECT 'reports', r.n, r.kind, o.doc->>'name', NULL, r.first_seen, r.unusual
              FROM reports r JOIN {orders._tbl} o ON o.seq = r.last_seen
        """, *where.args)
    if any(row["unusual"] for row in rows):
        return None
    groups = {row["category"]: row for row in rows}
    reports = sorted((r for r in rows if r["category"] == "reports"), key=lambda r: (-r["n"], r["first_seen"]))
    breakdown = []
    for row in reports:
        kind = row["kind"]
        name = (REPORT_CATALOG.get(kind) or {}).get("name") or row["label"] or kind.replace("_", " ").title()
        breakdown.append({"type": kind, "name": name, "count": row["n"]})
    return (groups["cars"]["n"], sum(r["n"] for r in reports), breakdown,
            groups["covers"]["n"], int(groups["covers"]["amount"] or 0))


async def _month_documents(start: datetime):
    start_iso = start.isoformat()
    # --- 1) Evaluations (priced submissions) in the window ------------
    subs_cursor = db.submissions.find(
        {"status": "priced", "priced_at": {"$gte": start_iso}, "retracted": {"$ne": True}},
        {"_id": 0, "priced_at": 1, "created_at": 1, "status": 1},
    )
    priced_count = 0
    async for s in subs_cursor:
        priced_at = parse_iso(s.get("priced_at"))
        if priced_at and priced_at >= start:
            priced_count += 1

    # --- 2) Vehicle reports ordered in the window ---------------------
    reports_cursor = db.report_orders.find(
        {"ordered_at": {"$gte": start_iso}},
        {"_id": 0, "type": 1, "name": 1, "ordered_at": 1},
    )
    report_count = 0
    by_type_counts: dict = {}
    by_type_name: dict = {}
    async for r in reports_cursor:
        t = r.get("type") or "unknown"
        report_count += 1
        by_type_counts[t] = by_type_counts.get(t, 0) + 1
        # Prefer catalog name → order-level name → raw type key
        by_type_name[t] = (
            (REPORT_CATALOG.get(t) or {}).get("name")
            or r.get("name")
            or t.replace("_", " ").title()
        )

    reports_by_type = [
        {"type": t, "name": by_type_name.get(t, t), "count": by_type_counts[t]}
        for t in sorted(by_type_counts.keys(), key=lambda k: by_type_counts[k], reverse=True)
    ]

    # --- 3) Cars covered (cover_offers created in the window) ---------
    covers_cursor = db.cover_offers.find(
        {"created_at": {"$gte": start_iso}},
        {"_id": 0, "price_zar": 1, "created_at": 1},
    )
    covers_count = 0
    covers_total_zar = 0
    async for c in covers_cursor:
        covers_count += 1
        try:
            covers_total_zar += int(c.get("price_zar") or 0)
        except (TypeError, ValueError):
            continue

    return priced_count, report_count, reports_by_type, covers_count, covers_total_zar
