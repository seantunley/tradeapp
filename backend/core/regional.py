"""Regional read models. Only database-owned identifiers enter SQL, values are bound parameters."""
from __future__ import annotations

import json

import docstore
from fastapi import HTTPException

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


async def _network(db, user, *, count):
    """Resolve the current group before applying any direct or province grants."""
    groups, direct, provinces = grants(user)
    if not groups:
        return 0 if count else frozenset()
    await docstore.prepare(db, ("dealer_groups", "dealerships"))
    sql = f"""
        WITH granted(id) AS (
            SELECT jsonb_array_elements_text(doc->'dealership_ids')
            FROM {db.dealer_groups._tbl}
            WHERE (doc->>'id') COLLATE "C" = ($1::text[])[1]
              AND (($1::text[])[2] = '' OR (doc->'dealership_ids') ? ($1::text[])[2])
              AND coalesce(doc->>'archived_at', '') = '' AND coalesce(doc->>'deleted_at', '') = ''
        ), visible AS (
            SELECT DISTINCT doc->>'id' AS id FROM {db.dealerships._tbl}
            WHERE (doc->>'id') COLLATE "C" IN (SELECT id FROM granted)
              AND (($1::text[])[3] = 'group' OR (doc->>'id') COLLATE "C" = ANY($2::text[])
                   OR (doc->>'province') COLLATE "C" = ANY($3::text[]))
              AND doc->>'id' IS NOT NULL AND doc->'active' IS DISTINCT FROM 'false'::jsonb
              AND coalesce(doc->>'archived_at', '') = '' AND coalesce(doc->>'deleted_at', '') = ''
            LIMIT $4
        )
    """
    args = (groups, direct, provinces, REGIONAL_SCOPE_LIMIT + 1)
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


async def directory_page(db, scope, q, province, group_id, status, after, limit, reporting_group=None):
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
