"""Daily order only. No vehicle, dealership, user or volume data leaves the aggregate."""
import json
import logging
from datetime import datetime, timedelta, timezone

import docstore
from core.cover_picks import ALIASES

_order: tuple[str, ...] = ()


def popular(choices: dict[str, str]) -> list[str]:
    return [choices[key] for key in _order if key in choices][:12]


async def measure(db) -> tuple[str, ...]:
    await docstore.prepare(db, ("submissions", "cover_offers", "cover_vehicle_views"))
    # One vote per vehicle per signal. Drop sparse cohorts before computing shares.
    since = (datetime.now(timezone.utc) - timedelta(days=90)).isoformat()
    sql = f"""
        WITH cars AS (
          SELECT doc->>'id' AS sid, lower(trim(doc->>'make_name')) AS raw_make,
                 doc->>'dealership_id' AS dealer, doc->'deal'->'done' = 'true'::jsonb AS sold
          FROM {db.submissions._light_tbl}
          WHERE doc->>'created_at' >= $1 AND doc->>'status' IS DISTINCT FROM 'draft'
            AND doc->>'retracted' IS DISTINCT FROM 'true'
            AND nullif(doc->>'dealership_id','') IS NOT NULL AND doc->>'id' IS NOT NULL
        ), covered AS (
          SELECT DISTINCT doc->>'submission_id' AS sid FROM {db.cover_offers._tbl}
          WHERE doc->>'created_at' >= $1 AND doc->>'status' IS DISTINCT FROM 'cancelled'
        ), viewed AS (
          SELECT DISTINCT doc->>'submission_id' AS sid FROM {db.cover_vehicle_views._tbl}
          WHERE doc->>'viewed_at' >= $1
        ), totals AS (
          SELECT coalesce($2::jsonb ->> raw_make, raw_make) AS make,
                 count(*) AS submitted, count(covered.sid) AS offers,
                 count(viewed.sid) AS views, count(*) FILTER (WHERE sold) AS deals
          FROM cars LEFT JOIN covered USING (sid) LEFT JOIN viewed USING (sid)
          WHERE raw_make <> '' GROUP BY make HAVING count(*) >= 10 AND count(DISTINCT dealer) >= 3
        )
        SELECT make FROM totals ORDER BY
            40.0 * offers / greatest(sum(offers) OVER (), 1)
          + 30.0 * submitted / sum(submitted) OVER ()
          + 15.0 * views / greatest(sum(views) OVER (), 1)
          + 15.0 * deals / greatest(sum(deals) OVER (), 1) DESC, make
        LIMIT 100
    """
    async with docstore._pooled(await db.submissions._conn_pool()) as conn:
        rows = await conn.fetch(sql, since, json.dumps(ALIASES), timeout=15)
    return tuple(row["make"] for row in rows)


def start(db, background: set) -> None:
    from core import job_loop

    async def once():
        global _order
        # Publish only a complete refresh. The tracked loop reports failures and schedules the next pass.
        _order = await measure(db)

    job_loop.start("make_popularity", 86400, once, background, logging.getLogger(__name__))
