"""Account-level Give cover preferences. Only rank the normal cover discovery query."""
import json
import time
from collections import Counter, OrderedDict
from datetime import datetime, timedelta, timezone
from itertools import product
from typing import Annotated

from pydantic import BaseModel, ConfigDict, StrictInt, StrictBool, Field, field_validator

import docstore

_CACHE_TTL = 45
_learned_cache = OrderedDict()
_window_cache = OrderedDict()


def _cached(cache, key):
    entry = cache.pop(key, None)
    if entry is not None and entry[0] > time.monotonic():
        cache[key] = entry
        return entry[1]
    return None


def _remember(cache, key, value, limit):
    cache.pop(key, None)
    cache[key] = (time.monotonic() + _CACHE_TTL, value)
    while len(cache) > limit:
        cache.popitem(last=False)

Key = Annotated[str, Field(min_length=1, max_length=128)]


class CoverPicks(BaseModel):
    model_config = ConfigDict(extra="forbid")
    picks: dict[Key, Annotated[StrictInt, Field(ge=-1, le=2)]] = Field(max_length=1024)
    learning: StrictBool = False

    @field_validator("picks")
    @classmethod
    def validate_votes(cls, picks):
        if 0 in picks.values():
            raise ValueError("Omit unselected choices.")
        return picks


def score(votes):
    favourites, likes, passes = votes.count(2), votes.count(1), votes.count(-1)
    if favourites:
        # Even a conflicting favourite beats all three likes (12), but loses to every clean favourite.
        return (16 if passes else 32) + 4 * favourites + likes - passes
    return 4 * likes - passes


# One source of truth for both the SQL window and separately fetched cars returned for another price.
SCORES = json.dumps({",".join(map(str, v)): score(v) for v in product((-1, 0, 1, 2), repeat=3)})
ALIASES = {"vw": "volkswagen", "mercedes": "mercedes-benz", "mercedes benz": "mercedes-benz",
           "citroën": "citroen"}
BODIES = {"bakkie", "suv", "hatchback", "sedan"}
BANDS = {f"km{i}" for i in range(5)}


def make_key(name):
    key = name.strip().lower()
    return ALIASES.get(key, key)


def make_choices(makes):
    """Use the catalogue spelling, preferring the full name if it also lists an alias."""
    choices = {}
    for name in makes:
        key = make_key(name)
        if not key or key in BODIES | BANDS | {"__proto__", "constructor", "prototype"}:
            continue
        if key not in choices or name.strip().lower() == key:
            choices[key] = name.strip()
    return choices


def category(key):
    return 2 if key in BANDS else 1 if key in BODIES else 0


def features(car):
    make = make_key(str(car.get("make_name") or ""))
    body = str(car.get("body_type") or "").strip().lower()
    km = car.get("mileage")
    band = f"km{min(4, int(km // 50000))}" if type(km) in (int, float) and km >= 0 else ""
    return make, body, band


def rank(car, picks):
    return score([picks.get(k) if category(k) == i else None for i, k in enumerate(features(car))])


async def learn(db, user_id, dealers, revision):
    """Only this user's distinct opened details and actual offers in the current reach.

    One narrow query. No history, amounts, notes, or other agents' data go to the client.
    A reopened detail never counts twice. A cover replaces a view of the same car.
    """
    if not dealers:
        return {}
    key = (db, user_id, tuple(sorted(dealers)), revision)
    if revision is not None and (cached := _cached(_learned_cache, key)) is not None:
        return cached
    learned = await _learn_from_history(db, user_id, dealers)
    if revision is not None:
        _remember(_learned_cache, key, learned, 128)
    return learned


async def _learn_from_history(db, user_id, dealers):
    views, offers, cars = db.cover_vehicle_views, db.cover_offers, db.submissions
    await docstore.prepare(db, ["cover_vehicle_views", "cover_offers", "submissions"])
    since = (datetime.now(timezone.utc) - timedelta(days=90)).isoformat()
    sql = f"""
        WITH recent AS (
          (SELECT doc->>'submission_id' AS sid, 1 AS weight FROM {views._tbl}
           WHERE doc @> $1::jsonb AND doc->>'dealership_id' = ANY($3::text[])
             AND doc->>'viewed_at' >= $4
           ORDER BY doc->>'viewed_at' DESC, seq DESC LIMIT 40)
          UNION ALL
          (SELECT doc->>'submission_id' AS sid, 4 AS weight FROM {offers._tbl}
           WHERE doc @> $2::jsonb AND doc->>'agent_dealership_id' = ANY($3::text[])
             AND doc->>'status' IS DISTINCT FROM 'cancelled'
             AND coalesce(doc->>'updated_at', doc->>'created_at') >= $4
           ORDER BY coalesce(doc->>'updated_at', doc->>'created_at') DESC, seq DESC LIMIT 40)
        )
        SELECT weight, doc->>'make_name' AS make_name, doc->>'body_type' AS body_type,
               CASE WHEN jsonb_typeof(doc->'mileage') = 'number' THEN (doc->>'mileage')::float8 END AS mileage
        FROM (SELECT sid, max(weight) AS weight FROM recent WHERE sid IS NOT NULL GROUP BY sid) AS signals
        JOIN {cars._light_tbl} ON doc @> jsonb_build_object('id', sid)
    """
    async with docstore._pooled(await cars._conn_pool()) as conn:
        rows = await conn.fetch(sql, json.dumps({"user_id": user_id}), json.dumps({"agent_user_id": user_id}),
                                dealers, since)
    counts = Counter()
    for row in rows:
        for i, key in enumerate(features(row)):
            if key:
                counts[f"{i}:{key}"] += row["weight"]
    return {k: n for k, n in counts.items() if n >= 2}


def affinity(car, learned):
    return sum(learned.get(f"{i}:{k}", 0) for i, k in enumerate(features(car)))


async def ranked_window(db, flt, fields, picks, learned, need, user_id, *, scope, version):
    """Use docstore's filter, projection and mandatory lossless Python recheck before enriching cards."""
    coll = db.submissions
    cache_key = None
    if version is not None and docstore.AUDIT_HOOK is not None:
        cache_key = (db, user_id, tuple(sorted(scope)), version, need,
                     tuple(sorted(picks.items())), tuple(sorted((learned or {}).items())))
        ids = _cached(_window_cache, cache_key)
        if ids is not None:
            # Reuse the order only. Fetch current rows with the full eligibility query.
            if not ids:
                return []
            rows = await coll.find({**flt, "id": {"$in": list(ids)}}, fields).to_list(len(ids))
            fresh = {row["id"]: row for row in rows}
            if len(fresh) == len(ids):
                return [fresh[sid] for sid in ids]
    await docstore.prepare(db, ["cover_declines", "cover_offers", "submissions"])
    pool = await coll._conn_pool()
    w = coll._where()
    where = coll._filter_sql(w, flt)
    source, left_out = coll._source(flt)  # the ranking reads only the make, body type and mileage
    order = _rank_order(w, picks, learned)
    # A high-scoring car already dealt with must not consume a slot ahead of a lower-scoring eligible car.
    owner = w.arg(json.dumps({"agent_user_id": user_id}))
    base = f"""FROM {source} AS car WHERE ({where or 'true'})
        AND NOT EXISTS (SELECT 1 FROM {db.cover_declines._tbl} d WHERE d.doc @> {owner}::jsonb
                        AND d.doc->>'submission_id' = car.doc->>'id')
        AND NOT EXISTS (SELECT 1 FROM {db.cover_offers._tbl} o WHERE o.doc @> {owner}::jsonb
                        AND o.doc->>'submission_id' = car.doc->>'id'
                        AND coalesce(o.doc->>'status','') NOT IN ('declined','cancelled'))"""
    async with docstore._pooled(pool) as conn:
        rows = await coll._read_sorted(conn, flt, base, w.args, order, need, fields, tbl=coll._flags_tbl, left_out=left_out)
    projected = [docstore._project(row, fields) for row in rows]
    if cache_key is not None:
        _remember(_window_cache, cache_key, tuple(row["id"] for row in projected), 64)
    return projected


def rank_scores(w, picks, learned):
    explicit = {f"{category(key)}:{key}": vote for key, vote in picks.items()}
    votes = w.arg(json.dumps({**explicit, **{"0:" + k: picks.get(v, 0) for k, v in ALIASES.items()}}))
    scores = w.arg(SCORES)
    # Use numeric only when the stored JSON value is numeric. Missing and negative readings are neutral.
    band = """CASE WHEN jsonb_typeof(doc->'mileage') = 'number' THEN
        CASE WHEN (doc->>'mileage')::numeric >= 0 THEN
        'km' || least(4, floor((doc->>'mileage')::numeric / 50000))::text END END"""
    keys = ["lower(btrim(doc->>'make_name'))", "lower(btrim(doc->>'body_type'))", band]
    values = ", ".join(f"coalesce({votes}::jsonb ->> ('{i}:' || {key}), '0')" for i, key in enumerate(keys))
    points = f"({scores}::jsonb ->> concat_ws(',', {values}))::int"
    bonus = None
    if learned:
        weights = w.arg(json.dumps({**learned, **{"0:" + k: learned.get("0:" + v, 0) for k, v in ALIASES.items()}}))
        bonus = " + ".join(f"coalesce(({weights}::jsonb ->> ('{i}:' || {key}))::int, 0)" for i, key in enumerate(keys))
    return points, bonus


def _rank_order(w, picks, learned):
    points, bonus = rank_scores(w, picks, learned)
    order = f"{points} DESC NULLS LAST, "
    if bonus:
        order += f"({bonus}) DESC, "
    order += """(doc->>'created_at') COLLATE "C" DESC NULLS LAST"""
    return order


async def page_ids(db, flt, user_id, tab, start, size, picks=None, learned=None):
    """Select only the keys of one page and one lookahead. Never sort photos or expose
    candidate rows. The route rechecks exact membership and eligibility on the selected cars.
    """
    await docstore.prepare(db, ["cover_declines", "cover_offers", "submissions"])
    cars = db.submissions
    w = cars._where()
    where = w.filter(flt)
    # The generic SQL prefilter intentionally leaves $nin and boolean $ne to Python.
    # Remove ineligible sellers and retractions before counting the lookahead as well.
    excluded = (flt.get("dealership_id") or {}).get("$nin")
    if excluded is not None:
        where = (f"({where or 'true'}) AND jsonb_typeof(doc->'dealership_id') = 'string' "
                 f"AND NOT ((doc->>'dealership_id') = ANY({w.arg(excluded)}::text[]))")
    if flt.get("retracted") == {"$ne": True}:
        where = f"({where or 'true'}) AND (doc->'retracted') IS DISTINCT FROM 'true'::jsonb"
    owner = w.arg(json.dumps({"agent_user_id": user_id}))
    # Collapse each agent's own events before joining against the live pool. Even legacy
    # duplicates must not displace a different car or repeat it across page boundaries.
    joined = f"""
        WITH mine AS (
            SELECT doc->>'submission_id' AS offered,
                   bool_or(coalesce(doc->>'status', 'active') NOT IN ('declined','cancelled')) AS placed,
                   bool_or(coalesce(doc->>'status', 'active') = 'active') AS standing,
                   max(doc->>'created_at') AS given_at
            FROM {db.cover_offers._tbl} WHERE doc @> {owner}::jsonb GROUP BY 1
        ), skipped AS (
            SELECT doc->>'submission_id' AS hidden, max(doc->>'declined_at') AS skipped_at
            FROM {db.cover_declines._tbl} WHERE doc @> {owner}::jsonb GROUP BY 1
        )
        SELECT doc #>> '{{id}}' AS sid FROM {cars._light_tbl}
        LEFT JOIN mine ON offered = doc #>> '{{id}}'
        LEFT JOIN skipped ON hidden = doc #>> '{{id}}'
    """
    if tab == "waiting":
        eligible = "hidden IS NULL AND NOT coalesce(placed, false)"
        rank_by = _rank_order(w, picks or {}, learned) if picks or learned else "(doc->>'created_at') DESC NULLS LAST"
        order = f"(offered IS NOT NULL) DESC, {rank_by}"
    elif tab == "given":
        eligible, order = "standing", "given_at DESC NULLS LAST"
    else:
        eligible, order = "hidden IS NOT NULL AND offered IS NULL", "skipped_at DESC NULLS LAST"
    # Match the submissions.uniq_id partial expression, particularly for sparse agent histories.
    sql = f"""{joined} WHERE ({where or 'true'}) AND {eligible} AND jsonb_typeof(doc #> '{{id}}') = 'string'
              ORDER BY {order}, seq LIMIT {w.arg(size + 1)} OFFSET {w.arg(start)}"""
    async with docstore._acquire(await cars._conn_pool()) as conn:
        rows = await conn.fetch(sql, *w.args)
    return [row["sid"] for row in rows]
