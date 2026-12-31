"""Regional read models. Only database-owned identifiers enter SQL, values are bound parameters."""
from __future__ import annotations

import json
from datetime import timedelta

import docstore
from fastapi import HTTPException

from core.deals import counted_sql
from core.tenancy import REGIONAL_SCOPE_LIMIT, is_regional
from models.registration import PROVINCES


def reporting_identity(user):
    """Only directory/report handlers use this copy. Normal dealer tenancy never inherits it."""
    if user.get("role") == "admin" or is_regional(user):
        return user
    if user.get("role") == "dealer" and user.get("reporting_group_id") and user.get("reporting_mode") in ("province", "direct", "group"):
        home = user.get("home_dealership_id") or user.get("dealership_id")
        if home:
            return {**user, "role": "regional_manager", "reporting_home_id": home}
    raise HTTPException(403, "Dealer directory access required")


def grants(user):
    if not is_regional(user):
        raise HTTPException(403, "Regional account required")
    gid, mode = user.get("reporting_group_id"), user.get("reporting_mode")
    if not gid or mode not in ("province", "direct", "group"):
        return [], [], []
    direct = user.get("managed_dealership_ids") or [] if mode != "group" else []
    provinces = [p for p in user.get("managed_provinces") or [] if p in PROVINCES] if mode == "province" else []
    return [gid, user.get("reporting_home_id") or "", mode], direct, provinces


def _network_query(db, user):
    """The same live-grant predicate for reporting and directory access."""
    admin = user.get("role") == "admin"
    groups, direct, provinces = ([], [], []) if admin else grants(user)
    sql = f"""
        WITH granted(id) AS (
            SELECT jsonb_array_elements_text(doc->'dealership_ids')
            FROM {db.dealer_groups._tbl}
            WHERE (doc->>'id') COLLATE "C" = ($1::text[])[1]
              AND (($1::text[])[2] = '' OR (doc->'dealership_ids') ? ($1::text[])[2])
              AND coalesce(doc->>'archived_at', '') = '' AND coalesce(doc->>'deleted_at', '') = ''
        ), visible AS (
            SELECT (doc->>'id') COLLATE "C" AS id, doc->>'name' AS name FROM {db.dealerships._tbl}
            WHERE ($5::boolean OR (doc->>'id') COLLATE "C" IN (SELECT id FROM granted)
              AND (($1::text[])[3] = 'group' OR (doc->>'id') COLLATE "C" = ANY($2::text[])
                   OR (doc->>'province') COLLATE "C" = ANY($3::text[])))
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
        raise HTTPException(503, "Regional scope exceeds the current service limit. Contact TradeApp.")
    return result


async def network_ids(db, user) -> frozenset[str]:
    return await _network(db, user, count=False)


async def scope_size(db, user) -> int:
    return await _network(db, user, count=True)


def name_pattern(term: str) -> str:
    return "%" + term.strip().replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"


def read_cursor(value):
    if not value:
        return None, None
    try:
        pair = json.loads(value)
        if isinstance(pair, list) and len(pair) == 2 and all(isinstance(k, str) and "\x00" not in k for k in pair):
            for k in pair:
                k.encode("utf-8")
            return pair
    except (ValueError, RecursionError):
        pass
    raise HTTPException(422, "Invalid page. Refresh the list and try again.")


def next_cursor(rows, limit):
    return json.dumps([rows[limit - 1]["sort_key"], rows[limit - 1]["id"]], ensure_ascii=False) if len(rows) > limit else None


async def directory_page(db, scope, q, province, group_id, status, after, limit, reporting_group=None, dealership_id=""):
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
    if dealership_id:
        filters.append(f"""(doc->>'id') COLLATE "C" = {bind(dealership_id)}""")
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
        key, last = read_cursor(after)
        filters.append(f"""(lower(coalesce(doc->>'name','')), (doc->>'id') COLLATE "C") > ({bind(key)}, {bind(last)})""")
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
                   lower(coalesce(doc->>'name','')) AS sort_key,
                   doc->>'archived_at' AS archived_at, doc->'active' IS DISTINCT FROM 'false'::jsonb AS active
            FROM {db.dealerships._tbl} WHERE {' AND '.join(filters)}
            ORDER BY sort_key, id LIMIT {bind(limit + 1)}
        ), counts AS MATERIALIZED (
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
        FROM page p LEFT JOIN counts c USING (id) ORDER BY p.sort_key, p.id
    """
    async with docstore._acquire(await db.dealerships._conn_pool()) as conn:
        rows = await conn.fetch(sql, *args)
    page = {r["id"]: {**dict(r), "groups": []} for r in rows[:limit]}
    for entry in page.values():
        entry.pop("sort_key")
    if page:
        fields = {"_id": 0, "id": 1, "name": 1, "dealership_ids": 1}
        async for group in db.dealer_groups.find(
            {**({"id": reporting_group} if reporting_group else {}), "dealership_ids": {"$in": list(page)}, "deleted_at": None, "archived_at": None}, fields
        ):
            for key in group.get("dealership_ids") or []:
                if key in page:
                    page[key]["groups"].append({"id": group["id"], "name": group["name"]})
    return {"dealerships": list(page.values()), "next_after": next_cursor(rows, limit)}


def _metrics(row):
    metrics = {k: row[k] if row else 0 for k in ("submissions", "priced", "deals_done", "no_deal")}
    decisions = metrics["deals_done"] + metrics["no_deal"]
    return {**metrics, "unanswered": metrics["submissions"] - decisions,
            "conversion_pct": round(100 * metrics["deals_done"] / decisions, 1) if decisions else None}


# The report's cohort rules in one place, for the report and for the cars list that must agree with it (#1054): a car
# counts when it is not a draft, replaced, deleted or loaded by mistake (#1616), and its loading time (created_at, else submitted_at, as an instant:
# an offset is honoured, none means UTC, an unreadable stamp counts for nothing) is in the period.
def stamp_sql(doc: str = "doc") -> str:
    return f"coalesce(nullif({doc}->>'created_at',''), {doc}->>'submitted_at')"


def instant_sql(stamp: str) -> str:
    return f"""CASE WHEN right({stamp}, 6) = '+00:00' OR right({stamp}, 1) = 'Z'
                       OR {stamp} ~ '[+-][0-9][0-9]:?[0-9][0-9]$'
                 THEN CASE WHEN pg_input_is_valid({stamp}, 'timestamptz') THEN {stamp}::timestamptz END
                 WHEN pg_input_is_valid({stamp}, 'timestamp') THEN {stamp}::timestamp AT TIME ZONE 'UTC'
            END"""


def counted(sub: dict) -> bool:
    """The same rules for one car in code: not a draft, not replaced, not deleted. One loaded by mistake stays readable:
    only the figures and their list leave it out (#1616). A regional manager's car page and
    photo links are good only while this holds, so a link handed out before a car was retracted or deleted stops working."""
    return sub.get("status") != "draft" and sub.get("retracted") is not True and not sub.get("deleted_at")


OUTCOME_SQL = {  # as the report counts them: an automatic close is not an answer
    "all": "true",
    "deal": "done = 'true'::jsonb",
    "none": "(done = 'false'::jsonb AND NOT expired)",
    "open": "NOT (coalesce(done = 'true'::jsonb, false) OR coalesce(done = 'false'::jsonb AND NOT expired, false))",
}


async def cohort_ids(db, dealership_id: str, start, now, outcome: str, offset: int, limit: int) -> list[str]:
    """One page of the ids of a dealership's cars in the report's current cohort (loaded from `start` up to `now`),
    newest first. The same rules and the same date expression as performance_report, so the list and the report's count
    for a dealership can't differ. `limit` rows are read; the caller asks for one more than it shows."""
    await docstore.prepare(db, ("submissions",))
    date_key = f"""({stamp_sql('s.doc')} COLLATE "C")"""
    sql = f"""
    WITH candidates AS (
        SELECT f.id, {stamp_sql('s.doc')} AS stamp, f.deal->'done' AS done,
               f.deal->'auto_expired' IS NOT DISTINCT FROM 'true'::jsonb AS expired
        FROM {db.submissions._light_tbl} s CROSS JOIN LATERAL jsonb_to_record(s.doc) AS f(
             id text, dealership_id text, status text, retracted jsonb, deleted_at text, deal jsonb)
        WHERE (s.doc->>'dealership_id') COLLATE "C" = $1
          AND {date_key} >= $2 AND {date_key} < $3
          AND f.status IS DISTINCT FROM 'draft' AND f.retracted IS DISTINCT FROM 'true'::jsonb
          AND {counted_sql('f.deal')}
          AND coalesce(f.deleted_at,'') = ''
    ), instants AS (
        SELECT id, done, expired, {instant_sql('stamp')} AS created FROM candidates
    )
    SELECT id FROM instants
    WHERE created >= $4::timestamptz AND created < $5::timestamptz AND {OUTCOME_SQL[outcome]}
    ORDER BY created DESC, id DESC OFFSET $6 LIMIT $7
    """
    # The extra day on both sides lets the date index narrow the read despite stored UTC offsets; the instants decide.
    async with docstore._acquire(await db.submissions._conn_pool()) as conn:
        rows = await conn.fetch(sql, dealership_id, (start - timedelta(days=1)).isoformat(), (now + timedelta(days=1)).isoformat(),
                                start, now, offset, limit)
    return [r["id"] for r in rows]


async def performance_report(db, user, previous, start, now):
    """One snapshot. Only metadata, two totals and a bounded list of dealership summaries leave PostgreSQL."""
    await docstore.prepare(db, ("dealerships", "dealer_groups", "users", "submissions"))
    network, args = _network_query(db, user)
    # JSONB filters can make the planner estimate one visible dealership. Use
    # indexed lookups for small scopes and a hashed membership filter for large
    # ones, so a large network never repeats a full scan per dealership. The
    # one-time count conditions let PostgreSQL skip the unused UNION branch.
    lookup_limit = 128
    # Regional reporting lists every dealership of its group (200 at most, routes/dealer_groups); the admin report
    # covers the whole network and shows the busiest twenty.
    shown = 20 if user.get("role") == "admin" else 200
    # Matches the range and dealership-range indexes in query_indexes.
    date_key = f"""({stamp_sql()} COLLATE "C")"""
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
        SELECT doc FROM {db.submissions._light_tbl}
        WHERE (SELECT live_count FROM stats) BETWEEN 1 AND $12
          AND (doc->>'dealership_id') COLLATE "C" = ANY(ARRAY(SELECT id FROM visible))
          AND {date_key} >= $6 AND {date_key} < $7
        UNION ALL
        SELECT doc FROM {db.submissions._light_tbl}
        WHERE (SELECT live_count FROM stats) BETWEEN ($12 + 1) AND $11
          AND {date_key} >= $6 AND {date_key} < $7
    ), candidates AS (
        SELECT f.dealership_id COLLATE "C" AS id, coalesce(nullif(f.created_at,''), f.submitted_at) AS stamp,
               f.price IS NOT NULL AS priced, f.deal->'done' AS done,
               f.deal->'auto_expired' IS NOT DISTINCT FROM 'true'::jsonb AS expired
        FROM scoped s CROSS JOIN LATERAL jsonb_to_record(s.doc) AS f(
             dealership_id text, created_at text, submitted_at text, price jsonb, deal jsonb,
             status text, retracted jsonb, deleted_at text)
        WHERE ((f.dealership_id COLLATE "C" IN (SELECT id FROM visible)) IS TRUE)
          AND f.status IS DISTINCT FROM 'draft' AND f.retracted IS DISTINCT FROM 'true'::jsonb
          AND {counted_sql('f.deal')}
          AND coalesce(f.deleted_at,'') = ''
    ), instants AS MATERIALIZED (
        SELECT id, priced, done, expired, {instant_sql('stamp')} AS created
        FROM candidates
    ), cohorts AS (
        SELECT created >= $9::timestamptz AS recent, id, priced, done, expired
        FROM instants WHERE created >= $8::timestamptz AND created < $10::timestamptz
    ), totals AS (
        SELECT recent, id, count(*) AS submissions, count(*) FILTER (WHERE priced) AS priced,
               count(*) FILTER (WHERE done = 'true'::jsonb) AS deals_done,
               count(*) FILTER (WHERE done = 'false'::jsonb AND NOT expired) AS no_deal
        FROM cohorts GROUP BY GROUPING SETS ((recent), (recent, id))
    ), top AS (
        SELECT * FROM totals WHERE recent AND id IS NOT NULL ORDER BY submissions DESC, id LIMIT $13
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
        rows = await conn.fetch(sql, *args, lower, upper, previous, start, now, REGIONAL_SCOPE_LIMIT, lookup_limit, shown)
    info = rows[0]
    if info["live_count"] > REGIONAL_SCOPE_LIMIT:
        raise HTTPException(503, "Analytics scope exceeds the current service limit")
    totals = {r["recent"]: _metrics(r) for r in rows if r["id"] is None and r["recent"] is not None}
    return {"active_dealerships": info["live_count"], "active_users": info["active_users"],
            "dealerships_with_activity": info["activity"], "inactive_dealerships": info["live_count"] - info["activity"],
            "current": totals.get(True, _metrics(None)), "previous": totals.get(False, _metrics(None)),
            "dealerships": [{"id": r["id"], "name": r["name"] or r["id"], **_metrics(r)}
                            for r in rows if r["id"] is not None]}
