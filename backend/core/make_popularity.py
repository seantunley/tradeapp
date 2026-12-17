"""Daily order only. No vehicle, dealership, user or volume data leaves the aggregate."""
import asyncio
import logging
from datetime import datetime, timedelta, timezone

import docstore
from core.cover_picks import make_key

_order: tuple[str, ...] = ()


def popular(choices: dict[str, str]) -> list[str]:
    return [choices[key] for key in _order if key in choices][:12]


async def measure(db) -> tuple[str, ...]:
    await docstore.prepare(db, ("submissions", "cover_offers", "cover_vehicle_views"))
    # One vote per vehicle per signal. Drop sparse cohorts before computing shares.
    since = (datetime.now(timezone.utc) - timedelta(days=90)).isoformat()
    sql = f"""
        WITH cars AS (
          SELECT doc->>'id' AS sid, lower(trim(doc->>'make_name')) AS make,
                 doc->>'dealership_id' AS dealer, doc->'deal'->'done' = 'true'::jsonb AS sold
          FROM {db.submissions._tbl}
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
          SELECT make, count(*) AS submitted, count(covered.sid) AS offers,
                 count(viewed.sid) AS views, count(*) FILTER (WHERE sold) AS deals
          FROM cars LEFT JOIN covered USING (sid) LEFT JOIN viewed USING (sid)
          WHERE make <> '' GROUP BY make HAVING count(*) >= 10 AND count(DISTINCT dealer) >= 3
        )
        SELECT make FROM totals ORDER BY
            40.0 * offers / greatest(sum(offers) OVER (), 1)
          + 30.0 * submitted / sum(submitted) OVER ()
          + 15.0 * views / greatest(sum(views) OVER (), 1)
          + 15.0 * deals / greatest(sum(deals) OVER (), 1) DESC, make
        LIMIT 100
    """
    async with docstore._pooled(await db.submissions._conn_pool()) as conn:
        rows = await conn.fetch(sql, since, timeout=15)
    return tuple(dict.fromkeys(make_key(row["make"]) for row in rows))


async def _refresh(db):
    global _order
    await asyncio.sleep(30)  # let startup finish before competing for a connection
    while True:
        try:
            _order = await measure(db)
        except Exception:
            logging.exception("Make popularity unavailable, keeping previous order")
            await asyncio.sleep(3600)
        else:
            await asyncio.sleep(86400)


def start(db, tasks):
    task = asyncio.create_task(_refresh(db), name="make-popularity")
    tasks.add(task)
    task.add_done_callback(tasks.discard)
