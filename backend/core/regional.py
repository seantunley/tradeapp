"""Regional read models. Only database-owned identifiers enter SQL, values are bound parameters."""
from __future__ import annotations

from datetime import timedelta

import docstore
from fastapi import HTTPException

from core.tenancy import REGIONAL_SCOPE_LIMIT, is_regional
from models.registration import PROVINCES


def grants(user):
    if not is_regional(user):
        raise HTTPException(403, "Regional account required")
    return (user.get("managed_group_ids") or [], user.get("managed_dealership_ids") or [],
            [p for p in user.get("managed_provinces") or [] if p in PROVINCES])


def _network_query(db, user):
    """The same live-grant predicate for reporting and directory access."""
    admin = user.get("role") == "admin"
    groups, direct, provinces = ([], [], []) if admin else grants(user)
    sql = f"""
        WITH granted(id) AS (
            SELECT unnest($2::text[])
            UNION
            SELECT jsonb_array_elements_text(doc->'dealership_ids')
            FROM {db.dealer_groups._tbl}
            WHERE (doc->>'id') COLLATE "C" = ANY($1::text[])
              AND coalesce(doc->>'archived_at', '') = '' AND coalesce(doc->>'deleted_at', '') = ''
        ), visible AS (
            SELECT (doc->>'id') COLLATE "C" AS id, doc->>'name' AS name FROM {db.dealerships._tbl}
            WHERE ($5::boolean OR (doc->>'id') COLLATE "C" IN (SELECT id FROM granted)
                   OR (doc->>'province') COLLATE "C" = ANY($3::text[]))
              AND doc->>'id' IS NOT NULL AND doc->'active' IS DISTINCT FROM 'false'::jsonb
              AND coalesce(doc->>'archived_at', '') = '' AND coalesce(doc->>'deleted_at', '') = ''
            LIMIT $4
        )
    """
    return sql, (groups, direct, provinces, REGIONAL_SCOPE_LIMIT + 1, admin)


async def _network(db, user, *, count):
    if not any(grants(user)):
        return 0 if count else frozenset()
    await docstore.prepare(db, ("dealer_groups", "dealerships"))
    sql, args = _network_query(db, user)
    async with docstore._acquire(await db.dealerships._conn_pool()) as conn:
        if count:
            result = await conn.fetchval(sql + "SELECT count(*) FROM visible", *args)
            size = result
        else:
            rows = await conn.fetch(sql + "SELECT id FROM visible", *args)
            result = frozenset(row["id"] for row in rows)
            size = len(result)
    if size > REGIONAL_SCOPE_LIMIT:
        raise HTTPException(503, "Regional scope exceeds the current service limit. Contact TradeAPP.")
    return result


async def network_ids(db, user) -> frozenset[str]:
    return await _network(db, user, count=False)


async def scope_size(db, user) -> int:
    return await _network(db, user, count=True)


def name_pattern(term: str) -> str:
    return "%" + term.strip().replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"


async def directory_page(db, scope, q, province, group_id, status, after, limit):
    """Count only the dealerships on this page. Never transfer individual user records."""
    if scope == frozenset():
        return {"dealerships": [], "next_after": None}
    await docstore.prepare(db, ("dealerships", "users", "dealer_groups"))
    filters = ["coalesce(doc->>'deleted_at', '') = ''"]
    args = []

    def bind(value):
        args.append(value)
        return f"${len(args)}"

    if scope is not None:
        filters.append(f"""(doc->>'id') COLLATE "C" = ANY({bind(list(scope))}::text[])""")
    if province:
        filters.append(f"""(doc->>'province') COLLATE "C" = {bind(province)}""")
    if q.strip():
        filters.append(f"lower(doc->>'name') LIKE lower({bind(name_pattern(q))}::text) ESCAPE '!'")
    if group_id:
        filters.append(f"""doc->>'id' IN (
            SELECT jsonb_array_elements_text(doc->'dealership_ids') FROM {db.dealer_groups._tbl}
            WHERE (doc->>'id') COLLATE "C" = {bind(group_id)}
              AND coalesce(doc->>'deleted_at', '') = '' AND coalesce(doc->>'archived_at', '') = '')""")
    if after:
        filters.append(f"""(doc->>'id') COLLATE "C" > {bind(after)}""")
    if status == "with_archived_users":
        filters.append(f"""doc->>'id' IN (
            SELECT doc->>'dealership_id' FROM {db.users._tbl} WHERE doc->>'role' = 'dealer'
            AND coalesce(doc->>'archived_at', '') <> '' AND coalesce(doc->>'deleted_at', '') = '')""")
    elif status == "archived":
        filters.append("coalesce(doc->>'archived_at', '') <> ''")
    elif status != "all":
        filters.append("coalesce(doc->>'archived_at', '') = ''")
    if status == "active":
        filters.append("doc->'active' IS DISTINCT FROM 'false'::jsonb")
    elif status == "suspended":
        filters.append("doc->'active' = 'false'::jsonb")
    sql = f"""
        WITH page AS MATERIALIZED (
            SELECT (doc->>'id') COLLATE "C" AS id, doc->>'name' AS name, doc->>'province' AS province,
                   doc->>'archived_at' AS archived_at, doc->'active' IS DISTINCT FROM 'false'::jsonb AS active
            FROM {db.dealerships._tbl} WHERE {' AND '.join(filters)}
            ORDER BY id LIMIT {bind(limit + 1)}
        ), counts AS (
            SELECT (doc->>'dealership_id') COLLATE "C" AS id, count(*) AS users,
                   count(*) FILTER (WHERE coalesce(doc->>'archived_at', '') = ''
                       AND doc->'active' IS DISTINCT FROM 'false'::jsonb) AS active_users,
                   count(*) FILTER (WHERE coalesce(doc->>'archived_at', '') <> '') AS archived_users
            FROM {db.users._tbl}
            WHERE doc->>'role' = 'dealer' AND coalesce(doc->>'deleted_at', '') = ''
              AND (doc->>'dealership_id') COLLATE "C" IN (SELECT id FROM page)
            GROUP BY 1
        )
        SELECT p.*, coalesce(c.users,0) AS users, coalesce(c.active_users,0) AS active_users,
               coalesce(c.archived_users,0) AS archived_users
        FROM page p LEFT JOIN counts c USING (id) ORDER BY p.id
    """
    async with docstore._acquire(await db.dealerships._conn_pool()) as conn:
        rows = await conn.fetch(sql, *args)
    page = {r["id"]: {**dict(r), "groups": []} for r in rows[:limit]}
    if page:
        fields = {"_id": 0, "id": 1, "name": 1, "dealership_ids": 1}
        async for group in db.dealer_groups.find(
            {"dealership_ids": {"$in": list(page)}, "deleted_at": None, "archived_at": None}, fields
        ):
            for key in group.get("dealership_ids") or []:
                if key in page:
                    page[key]["groups"].append({"id": group["id"], "name": group["name"]})
    return {"dealerships": list(page.values()), "next_after": rows[limit - 1]["id"] if len(rows) > limit else None}


def _metrics(row):
    n = row["turnaround_samples"] if row else 0
    metrics = {k: row[k] if row else 0 for k in ("submissions", "priced", "deals_done", "no_deal", "sold")}
    decisions = metrics["deals_done"] + metrics["no_deal"]
    return {**metrics, "turnaround_samples": n,
            "conversion_pct": round(100 * metrics["deals_done"] / decisions, 1) if decisions else None,
            "average_turnaround_minutes": round(float(row["minutes"]), 1) if n else None}


async def performance_report(db, user, previous, start, now):
    """One snapshot. Only metadata, two totals and at most twenty group summaries leave PostgreSQL."""
    await docstore.prepare(db, ("dealerships", "dealer_groups", "users", "submissions"))
    network, args = _network_query(db, user)
    # JSONB filters can make the planner estimate one visible dealership. Use
    # indexed lookups for small scopes and a hashed membership filter for large
    # ones, so a large network never repeats a full scan per dealership. The
    # one-time count conditions let PostgreSQL skip the unused UNION branch.
    lookup_limit = 128
    # Use the existing created_at expression index to restrict the candidate window.
    # The extra day on both sides accommodates stored UTC offsets. Check instants exactly afterwards.
    sql = network + f"""
    , stats AS (
        SELECT count(*) AS live_count FROM visible
    ), members AS (
        SELECT count(*) AS active_users FROM {db.users._tbl} u
        WHERE (SELECT live_count FROM stats) BETWEEN 1 AND $11
          AND ((u.doc->>'dealership_id') COLLATE "C" IN (SELECT id FROM visible)) IS TRUE
          AND u.doc->>'role' = 'dealer' AND u.doc->'active' IS DISTINCT FROM 'false'::jsonb
          AND coalesce(u.doc->>'deleted_at','') = '' AND coalesce(u.doc->>'archived_at','') = ''
    ), scoped AS (
        SELECT doc FROM {db.submissions._tbl}
        WHERE (SELECT live_count FROM stats) BETWEEN 1 AND $12
          AND (doc->>'dealership_id') COLLATE "C" = ANY(ARRAY(SELECT id FROM visible))
        UNION ALL
        SELECT doc FROM {db.submissions._tbl}
        WHERE (SELECT live_count FROM stats) BETWEEN ($12 + 1) AND $11
          AND ((doc->>'dealership_id') COLLATE "C" IN (SELECT id FROM visible)) IS TRUE
    ), candidates AS (
        SELECT (s.doc->>'dealership_id') COLLATE "C" AS id, s.doc->>'created_at' AS submitted, s.doc->>'priced_at' AS priced_at,
               s.doc->>'status' = 'priced' AS priced, s.doc #> '{{deal,done}}' AS done,
               s.doc #> '{{deal,sold}}' = 'true'::jsonb AS sold
        FROM scoped s
        WHERE (s.doc->>'created_at') COLLATE "C" >= $6 AND (s.doc->>'created_at') COLLATE "C" < $7
          AND s.doc->>'status' IS DISTINCT FROM 'draft' AND s.doc->'retracted' IS DISTINCT FROM 'true'::jsonb
          AND coalesce(s.doc->>'deleted_at', '') = ''
    ), instants AS MATERIALIZED (
        SELECT id, priced, done, sold,
            CASE WHEN (right(submitted, 6) = '+00:00' OR right(submitted, 1) = 'Z'
                       OR submitted ~ '[+-][0-9][0-9]:?[0-9][0-9]$')
                      AND pg_input_is_valid(submitted, 'timestamptz')
                 THEN submitted::timestamptz END AS created,
            CASE WHEN priced AND (right(priced_at, 6) = '+00:00' OR right(priced_at, 1) = 'Z'
                                  OR priced_at ~ '[+-][0-9][0-9]:?[0-9][0-9]$')
                      AND pg_input_is_valid(priced_at, 'timestamptz')
                 THEN priced_at::timestamptz END AS finished
        FROM candidates
    ), cohorts AS (
        SELECT created >= $9::timestamptz AS recent, id, priced, done, sold,
               CASE WHEN finished >= created THEN extract(epoch FROM finished - created) / 60 END AS minutes
        FROM instants WHERE created >= $8::timestamptz AND created < $10::timestamptz
    ), totals AS (
        SELECT recent, id, count(*) AS submissions, count(*) FILTER (WHERE priced) AS priced,
               count(*) FILTER (WHERE done = 'true'::jsonb) AS deals_done,
               count(*) FILTER (WHERE done = 'false'::jsonb) AS no_deal,
               count(*) FILTER (WHERE done = 'true'::jsonb AND sold) AS sold,
               count(minutes) AS turnaround_samples, avg(minutes) AS minutes
        FROM cohorts GROUP BY GROUPING SETS ((recent), (recent, id))
    ), top AS (
        SELECT * FROM totals WHERE recent AND id IS NOT NULL ORDER BY submissions DESC, id LIMIT 20
    ), output AS (
        SELECT * FROM totals WHERE id IS NULL UNION ALL SELECT * FROM top
    )
    SELECT stats.live_count, members.active_users, o.*, v.name,
           (SELECT count(*) FROM totals WHERE recent AND id IS NOT NULL) AS activity
    FROM stats CROSS JOIN members LEFT JOIN output o ON true LEFT JOIN visible v ON v.id = o.id
    ORDER BY o.submissions DESC, o.id
    """
    lower = (previous - timedelta(days=1)).isoformat()
    upper = (now + timedelta(days=1)).isoformat()
    async with docstore._acquire(await db.submissions._conn_pool()) as conn:
        rows = await conn.fetch(sql, *args, lower, upper, previous, start, now, REGIONAL_SCOPE_LIMIT, lookup_limit)
    info = rows[0]
    if info["live_count"] > REGIONAL_SCOPE_LIMIT:
        raise HTTPException(503, "Analytics scope exceeds the current service limit")
    totals = {r["recent"]: _metrics(r) for r in rows if r["id"] is None and r["recent"] is not None}
    return {"active_dealerships": info["live_count"], "active_users": info["active_users"],
            "dealerships_with_activity": info["activity"], "inactive_dealerships": info["live_count"] - info["activity"],
            "current": totals.get(True, _metrics(None)), "previous": totals.get(False, _metrics(None)),
            "dealerships": [{"id": r["id"], "name": r["name"] or r["id"], **_metrics(r)}
                            for r in rows if r["id"] is not None]}
