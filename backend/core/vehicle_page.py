"""Dealer worklists. Only page IDs and facet totals cross the normal query boundary."""
import re
from datetime import datetime, timedelta, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator

import docstore
from core.car_name import car_name
from core.config import ARCHIVE_AFTER_DAYS, COVER_FEED_DAYS, MAX_FEED_DAYS
from core.cover_browse import _natural
from core.dealer_worklist import Outcome, WORKLIST_SIZE
from core.deals import listed_now
from core.regional import instant_sql


class ListPage(BaseModel):
    q: str = Field(default="", max_length=160, repr=False)
    direction: Literal[1, -1] = -1
    offset: int = Field(default=0, ge=0, le=2147483647)
    limit: int = Field(default=WORKLIST_SIZE, ge=1, le=200)  # more than a page: a scrolled list read again (#1444)

    @field_validator("q")
    @classmethod
    def clean_query(cls, value):
        if "\x00" in value:
            raise ValueError("Invalid search")
        return value.strip().lower()


class VehiclePage(ListPage):
    history: bool = False
    current: bool = False  # Get cover's Current valuations: found and sorted by what that list shows (#1444)
    outcome: Outcome = "all"
    start: datetime | None = None
    end: datetime | None = None
    sort: Literal["submitted", "car", "ref", "plate", "km", "status", "top", "val", "covers", "source", "feed",
                  "activity"] = "submitted"
    export: bool = False
    pictures: bool = True  # False: rows say `thumbnail_pending`; the app asks for the photos on screen (#1459)
    inline_small_page: bool = False  # Allow up to two small thumbnails on opening My Valuations.


class OutcomePage(ListPage):
    bucket: Literal["pending", "deal_done", "no_deal"] = "pending"
    sort: Literal["car", "ref", "plate", "km", "priced", "fig", "out"] | None = None
    snapshot: bool = False


def _scope(w, query):
    """Exact my_submissions_scope, or Deal outcomes' (the member's own cars of any dealership). No generic superset
    prefilter for private counts."""
    if "dealer_id" in query:
        return f"doc @> jsonb_build_object('dealer_id', {w.arg(query['dealer_id'])}::text)"
    branch, legacy = query["$or"]
    scope = branch["dealership_id"]
    ids = scope["$in"] if isinstance(scope, dict) else [scope]
    unplaced = "coalesce(doc->>'dealership_id','') = '' AND " if "dealership_id" in legacy else ""
    return f"""((jsonb_typeof(doc->'dealership_id') = 'string'
                  AND (doc->>'dealership_id') COLLATE "C" = ANY({w.arg(ids)}::text[]))
                OR ({unplaced}doc @> jsonb_build_object('dealer_id', {w.arg(legacy['dealer_id'])}::text)))"""


async def _names(cars, w, where, year):
    """Join the names people read (core.car_name), which Postgres can't work out, and their places in order. Call it
    while `where` holds every parameter so far."""
    key = f"concat({year}, chr(31), make_name, chr(31), model_name, chr(31), derivative_name)"
    async with docstore._acquire(await cars._conn_pool()) as conn:
        rows = await conn.fetch(f"""
            SELECT DISTINCT {key} AS key FROM {cars._light_tbl} CROSS JOIN LATERAL jsonb_to_record(doc) AS f(
              year_registered text, year text, make_name text, model_name text, derivative_name text)
            WHERE {where}""", *w.args)
    names = {row["key"]: car_name(*row["key"].split("\x1f", 3)).lower() for row in rows}
    ordered = [re.sub(r"\d+", lambda n: n[0].zfill(12), name) for name in names.values()]  # as the app's tables: 9 before 10
    place = {name: at for at, name in enumerate(sorted(set(ordered)))}
    places = [place[name] if name else None for name in ordered]
    return (f" LEFT JOIN unnest({w.arg(list(names))}::text[], {w.arg(list(names.values()))}::text[], {w.arg(places)}::int[])"
            f" names(name_key, name, place) ON name_key = {key}")


def _compact(plate):
    return f"nullif(regexp_replace(lower({plate}), '[[:space:]-]', '', 'g'),'')"


async def _plates(db, query):
    """Only legacy cars lacking the saved plate need the disc parser. Never search raw barcode text."""
    from services.kredo_support import PLATE_INPUT_FIELDS, _extract_plate_from_license_disk
    other = [k for k in PLATE_INPUT_FIELDS if k != "license_number"]
    flt = {"$and": [query, {"license_number": {"$in": [None, ""]}},
                    {"$or": [{k: {"$exists": True}} for k in other]}]}
    rows = await db.submissions.find(flt, {"_id": 0, "id": 1, **dict.fromkeys(other, 1)}).to_list(None)
    return {r["id"]: plate for r in rows if r.get("id") and (plate := _extract_plate_from_license_disk(r))}


async def _sources(db, query, value_fields):
    """This explicit sort alone needs the guide's exact freshness rule. Never fetch a new guide."""
    from core.value_estimate import estimate, latest_no_price, _price
    fields = {"_id": 0, **value_fields, **dict.fromkeys((
        "id", "tu_values_trade", "tu_values_retail", "year_of_production", "mileage", "mm_code",
        "make_name", "model_name", "derivative_name"), 1)}
    rows = await db.submissions.find(query, fields).to_list(None)
    result = {}
    for row in rows:
        if not row.get("id"):
            continue
        if estimate(row):
            result[row["id"]] = 1
        elif not latest_no_price(row) and (_price(row.get("tu_values_trade")) or _price(row.get("tu_values_retail"))):
            result[row["id"]] = 2
    return result


async def vehicle_ids(db, query: dict, request: VehiclePage, value_fields: dict):
    """Count the complete matching scope before the outcome filter. Sort ties by date and immutable ID."""
    r = request
    await docstore.prepare(db, ["submissions", "cover_offers"])
    cars = db.submissions
    w = cars._where()
    where = _scope(w, query)
    if not r.history:
        # Use the same indexed archive prefilter as /submissions/my. Unknown dates still get the exact check below.
        live = listed_now()
        if clause := w.filter(live):
            where = f"({where}) AND ({clause})"
        query = {"$and": [query, live]}  # bound the optional legacy plate and value reads too
    named = r.current and (r.q or r.sort == "car")
    joins = await _names(cars, w, where, "coalesce(year_registered,year)") if named else ""
    title = "lower(concat_ws(' ', coalesce(year_registered,year), make_name, model_name, derivative_name))"
    search = "true"
    plate = "license_number"
    if r.q or r.sort == "plate":
        plates = await _plates(db, query)
        if plates:
            joins += f" LEFT JOIN unnest({w.arg(list(plates))}::text[], {w.arg(list(plates.values()))}::text[]) p(pid, legacy) ON pid = id"
            plate = "coalesce(nullif(license_number,''), legacy)"
        plate = _compact(plate)
    if r.q:
        # Literal terms, including %, _ and backslash. A catalogue model can repeat part of the derivative.
        search = (f"strpos(concat(name, ' ', lower(reference), ' ', lower(vin)), {w.arg(r.q)}) > 0"
                  if r.current else f"""NOT EXISTS (SELECT FROM unnest({w.arg(r.q.split())}::text[]) word
                      WHERE strpos(concat_ws(' ', {title}, lower(reference), lower(vin)), word) = 0)""")
        compact = re.sub(r"[\s-]", "", r.q)
        if compact:
            search = f"({search} OR strpos({plate}, {w.arg(compact)}) > 0)"
    if r.sort == "source":
        sources = await _sources(db, query, value_fields)
        joins += f" LEFT JOIN unnest({w.arg(list(sources))}::text[], {w.arg(list(sources.values()))}::int[]) v(vid, source) ON vid = id"
    if r.sort in ("top", "covers", "activity"):
        joins += f""" LEFT JOIN (
             SELECT doc->>'submission_id' AS sid, count(*) AS covers,
                    count(*) FILTER (WHERE state = 'active') AS open_covers,
                    max(amount) FILTER (WHERE state = 'active') AS active,
                    max(amount) FILTER (WHERE state NOT IN ('declined','cancelled')) AS standing,
                    max({instant_sql('changed')}) AS changed
               FROM (SELECT doc, coalesce(nullif(doc->>'status',''),'active') AS state,
                            coalesce(CASE WHEN doc->>'status'='declined' THEN nullif(doc->>'declined_at','') END,
                                     nullif(doc->>'updated_at',''), doc->>'created_at') AS changed,
                            CASE WHEN jsonb_typeof(doc->'price_zar')='number' THEN (doc->>'price_zar')::numeric END AS amount
                     FROM {db.cover_offers._tbl}
                     WHERE doc->>'submission_id' IN (SELECT id FROM eligible)) offers GROUP BY 1
             ) stats ON sid = id"""
    live = "result='progress' AND status IS DISTINCT FROM 'declined'"
    top = "active" if r.current else "standing" if r.history else f"CASE WHEN {live} THEN active ELSE standing END"
    count = "open_covers" if r.current else "covers" if r.history else f"CASE WHEN {live} THEN open_covers ELSE covers END"
    order = {
        "submitted": "made", "car": "place" if r.current else title, "ref": "nullif(lower(trim(reference)),'')", "plate": plate,
        "km": "CASE WHEN jsonb_typeof(mileage)='number' THEN mileage::numeric END",
        "val": "CASE WHEN status='priced' AND jsonb_typeof(price)='number' THEN price::numeric END",
        "status": "CASE result WHEN 'done' THEN 1 WHEN 'progress' THEN 2 ELSE 3 END",
        "top": top, "covers": f"coalesce({count},0)", "source": "source",
        "activity": "changed",
        "feed": "feed_end" if r.current else """CASE WHEN result='progress' AND coalesce(status,'pending') IN ('pending','priced')
                 AND resubmit_in_progress IS DISTINCT FROM 'true'::jsonb AND feed_end > now() THEN feed_end END""",
    }[r.sort]
    filters = [search]
    for bound, op in ((r.start, ">="), (r.end, "<")):
        if bound:
            at = bound if bound.tzinfo else bound.replace(tzinfo=timezone.utc)
            filters.append(f"made {op} {w.arg(at)}::timestamptz")
    # Same anchors and relist extension as deals.archives_at. Pending and unreadable legacy dates never archive.
    if not r.history:
        filters.append(f"""(coalesce(status,'pending') NOT IN ('priced','declined') OR anchor IS NULL
                          OR anchor + interval '{ARCHIVE_AFTER_DAYS} days' >= now() OR feed_end >= now())""")
    limit = 500 if r.history and r.export else r.limit
    by = "ASC" if r.direction == 1 else "DESC"
    outcome = {"all": "true", "check": "attention", "done": "result='done'", "nodeal": "result='nodeal'",
               "progress": "result='progress'"}[r.outcome]
    stamp = "created_at" if r.history else "coalesce(created_at,submitted_at)"
    anchor = "coalesce(nullif(created_at,''),nullif(submitted_at,''),CASE WHEN status='declined' THEN declined_at ELSE priced_at END)"
    sql = f"""
      WITH eligible AS (
        SELECT f.*, CASE deal->'done' WHEN 'true'::jsonb THEN 'done' WHEN 'false'::jsonb THEN 'nodeal' ELSE 'progress' END AS result,
               {instant_sql(stamp)} AS made, {instant_sql(anchor)} AS anchor,
               coalesce({instant_sql('cover_relisted_at')}, {instant_sql("coalesce(created_at,submitted_at)")})
                 + interval '1 day' * CASE WHEN feed_days::text ~ '^[0-9]{{1,2}}$' THEN
                     CASE WHEN feed_days::int BETWEEN 1 AND {MAX_FEED_DAYS} THEN feed_days::int ELSE {COVER_FEED_DAYS} END
                     ELSE {COVER_FEED_DAYS} END AS feed_end
        FROM {cars._light_tbl} CROSS JOIN LATERAL jsonb_to_record(doc) AS f(
             id text, status text, retracted jsonb, deal jsonb, created_at text, submitted_at text, declined_at text,
             priced_at text, cover_relisted_at text, feed_days jsonb, resubmit_in_progress jsonb, year_registered text,
             year text, make_name text, model_name text, derivative_name text, reference text, vin text, license_number text,
             mileage jsonb, price jsonb)
        WHERE ({where}) AND f.retracted IS DISTINCT FROM 'true'::jsonb AND f.id <> ''
      ), matches AS MATERIALIZED (
        SELECT id, result, made, result='progress' AND status='declined' AS attention, {order} AS rank_key
        FROM eligible {joins} WHERE {' AND '.join(filters)}
      )
      SELECT count(*) AS total, count(*) FILTER (WHERE result='done') AS done,
             count(*) FILTER (WHERE result='nodeal') AS nodeal, count(*) FILTER (WHERE attention) AS attention,
             ARRAY(SELECT id FROM matches WHERE {outcome}
                   ORDER BY rank_key {by} NULLS LAST, made DESC NULLS LAST, id COLLATE "C"
                   LIMIT {w.arg(limit)} OFFSET {w.arg(r.offset)}) AS ids
      FROM matches"""
    async with docstore._acquire(await cars._conn_pool()) as conn:
        row = await conn.fetchrow(sql, *w.args)
    facets = {"all": row["total"], "progress": row["total"] - row["done"] - row["nodeal"],
              "done": row["done"], "nodeal": row["nodeal"], "check": row["attention"]}
    total = facets[r.outcome]
    end = r.offset + limit
    return row["ids"], {"facets": facets, "total": total, "offset": r.offset, "limit": limit,
                        "next_offset": end if end < total else None}


async def outcome_ids(db, scope: dict, since: str, r: OutcomePage):
    """Deal outcomes (routes/stats.py, which says which cars these are): a page of one bucket in the order the cars were
    loaded, or sorted, and every bucket's count. `due`: whether the expiry sweep may have a car to close."""
    await docstore.prepare(db, ["submissions"])
    cars = db.submissions
    w = cars._where()
    where = _scope(w, scope)
    joins = await _names(cars, w, where, "year") if r.q or r.sort == "car" else ""
    start, bucket, plate = w.arg(since), w.arg(r.bucket), _compact("license_number")
    archived = w.arg((datetime.now(timezone.utc) - timedelta(days=ARCHIVE_AFTER_DAYS)).isoformat())
    found = "true"
    if r.q:
        found = f"strpos(concat(name, ' ', lower(reference)), {w.arg(r.q)}) > 0"
        if compact := re.sub(r"[\s-]", "", r.q):
            found = f"({found} OR strpos({plate}, {w.arg(compact)}) > 0)"
    order = {
        None: "NULL::int", "car": "place", "km": "CASE WHEN jsonb_typeof(mileage)='number' THEN mileage::numeric END",
        "ref": f"({_natural('btrim(reference)')}) COLLATE \"C\"", "plate": f"({_natural(plate)}) COLLATE \"C\"",
        "priced": instant_sql("priced_at"), "fig": "CASE WHEN jsonb_typeof(price)='number' THEN price::numeric END",
        "out": "expired",
    }[r.sort]
    sql = f"""
      WITH cars AS MATERIALIZED (
        SELECT seq, f.*, coalesce(deal->'auto_expired' = 'true'::jsonb, false) AS expired,
               CASE deal->'done' WHEN 'true'::jsonb THEN 'deal_done' WHEN 'false'::jsonb THEN 'no_deal' ELSE 'pending' END AS bucket
        FROM {cars._light_tbl} CROSS JOIN LATERAL jsonb_to_record(doc) AS f(
             id text, status text, retracted jsonb, deal jsonb, created_at text, submitted_at text, priced_at text,
             reference text, license_number text, mileage jsonb, price jsonb, year text, make_name text, model_name text,
             derivative_name text)
        WHERE ({where}) AND f.retracted IS DISTINCT FROM 'true'::jsonb
          AND ((status IS DISTINCT FROM 'pending' AND priced_at COLLATE "C" >= {start})
               OR (deal->'done' IN ('true'::jsonb, 'false'::jsonb)
                   AND (submitted_at COLLATE "C" >= {start} OR created_at COLLATE "C" >= {start})))
      ), matches AS MATERIALIZED (
        SELECT id, seq, {order} AS rank_key FROM cars {joins} WHERE bucket = {bucket} AND {found}
      )
      SELECT count(*) FILTER (WHERE bucket = 'pending') AS pending, count(*) FILTER (WHERE bucket = 'deal_done') AS deal_done,
             count(*) FILTER (WHERE bucket = 'no_deal') AS no_deal,
             coalesce(bool_or(expired) FILTER (WHERE bucket = {bucket}), false) AS expired,
             count(*) FILTER (WHERE bucket = 'pending' AND status = 'priced' AND created_at COLLATE "C" < {archived}) AS due,
             (SELECT count(*) FROM matches) AS total,
             ARRAY(SELECT id FROM matches ORDER BY rank_key {"ASC" if r.direction == 1 else "DESC"} NULLS LAST, seq
                   LIMIT {w.arg(r.limit)} OFFSET {w.arg(r.offset)}) AS ids
      FROM cars"""
    async with docstore._acquire(await cars._conn_pool()) as conn:
        row = await conn.fetchrow(sql, *w.args)
    end = r.offset + r.limit
    return row["ids"], row["due"], {key: row[key] for key in ("pending", "deal_done", "no_deal")}, {
        "auto_expired": row["expired"], "total": row["total"], "offset": r.offset, "limit": r.limit,
        "next_offset": end if end < row["total"] else None}
