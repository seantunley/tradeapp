"""Dealer worklists. Only page IDs and facet totals cross the normal query boundary."""
import re
from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator

import docstore
from core.config import ARCHIVE_AFTER_DAYS, COVER_FEED_DAYS, MAX_FEED_DAYS
from core.dealer_worklist import Outcome, WORKLIST_SIZE
from core.deals import listed_now
from core.regional import instant_sql


class VehiclePage(BaseModel):
    history: bool = False
    q: str = Field(default="", max_length=160, repr=False)
    outcome: Outcome = "all"
    start: datetime | None = None
    end: datetime | None = None
    offset: int = Field(default=0, ge=0, le=2147483647)
    sort: Literal["submitted", "car", "ref", "plate", "km", "status", "top", "val", "covers", "source", "feed"] = "submitted"
    direction: Literal[1, -1] = -1
    export: bool = False
    pictures: bool = True  # False: rows say `thumbnail_pending`; the app asks for the photos on screen (#1459)
    inline_small_page: bool = False  # Allow up to two small thumbnails on opening My Valuations.

    @field_validator("q")
    @classmethod
    def clean_query(cls, value):
        if "\x00" in value:
            raise ValueError("Invalid search")
        return value.strip().lower()


def _scope(w, query):
    """Exact my_submissions_scope. No generic superset prefilter for private counts."""
    if "dealer_id" in query:
        return f"doc @> jsonb_build_object('dealer_id', {w.arg(query['dealer_id'])}::text)"
    branch, legacy = query["$or"]
    scope = branch["dealership_id"]
    ids = scope["$in"] if isinstance(scope, dict) else [scope]
    return f"""((jsonb_typeof(doc->'dealership_id') = 'string'
                  AND (doc->>'dealership_id') COLLATE "C" = ANY({w.arg(ids)}::text[]))
                OR (coalesce(doc->>'dealership_id','') = ''
                    AND doc @> jsonb_build_object('dealer_id', {w.arg(legacy['dealer_id'])}::text)))"""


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
    title = "lower(concat_ws(' ', coalesce(year_registered,year), make_name, model_name, derivative_name))"
    search = "true"
    joins = ""
    plate = "license_number"
    if r.q or r.sort == "plate":
        plates = await _plates(db, query)
        if plates:
            joins += f" LEFT JOIN unnest({w.arg(list(plates))}::text[], {w.arg(list(plates.values()))}::text[]) p(pid, legacy) ON pid = id"
            plate = "coalesce(nullif(license_number,''), legacy)"
        plate = f"nullif(regexp_replace(lower({plate}), '[[:space:]-]', '', 'g'),'')"
    if r.q:
        # Literal terms, including %, _ and backslash. A catalogue model can repeat part of the derivative.
        words = w.arg(r.q.split())
        search = f"""NOT EXISTS (SELECT FROM unnest({words}::text[]) word
                      WHERE strpos(concat_ws(' ', {title}, lower(reference), lower(vin)), word) = 0)"""
        compact = re.sub(r"[\s-]", "", r.q)
        if compact:
            search = f"({search} OR strpos({plate}, {w.arg(compact)}) > 0)"
    if r.sort == "source":
        sources = await _sources(db, query, value_fields)
        joins += f" LEFT JOIN unnest({w.arg(list(sources))}::text[], {w.arg(list(sources.values()))}::int[]) v(vid, source) ON vid = id"
    if r.sort in ("top", "covers"):
        joins += f""" LEFT JOIN (
             SELECT doc->>'submission_id' AS sid, count(*) AS covers,
                    count(*) FILTER (WHERE state = 'active') AS open_covers,
                    max(amount) FILTER (WHERE state = 'active') AS active,
                    max(amount) FILTER (WHERE state NOT IN ('declined','cancelled')) AS standing
               FROM (SELECT doc, coalesce(nullif(doc->>'status',''),'active') AS state,
                            CASE WHEN jsonb_typeof(doc->'price_zar')='number' THEN (doc->>'price_zar')::numeric END AS amount
                     FROM {db.cover_offers._tbl}
                     WHERE doc->>'submission_id' IN (SELECT id FROM eligible)) offers GROUP BY 1
             ) stats ON sid = id"""
    live = "result='progress' AND status IS DISTINCT FROM 'declined'"
    top = "standing" if r.history else f"CASE WHEN {live} THEN active ELSE standing END"
    count = "covers" if r.history else f"CASE WHEN {live} THEN open_covers ELSE covers END"
    order = {
        "submitted": "made", "car": title, "ref": "nullif(lower(trim(reference)),'')", "plate": plate,
        "km": "CASE WHEN jsonb_typeof(mileage)='number' THEN mileage::numeric END",
        "val": "CASE WHEN status='priced' AND jsonb_typeof(price)='number' THEN price::numeric END",
        "status": "CASE result WHEN 'done' THEN 1 WHEN 'progress' THEN 2 ELSE 3 END",
        "top": top, "covers": f"coalesce({count},0)", "source": "source",
        "feed": """CASE WHEN result='progress' AND coalesce(status,'pending') IN ('pending','priced')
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
    limit = 500 if r.history and r.export else WORKLIST_SIZE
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
