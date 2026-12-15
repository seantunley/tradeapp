"""Account-level Give cover preferences. Only rank the normal cover discovery query."""
import json
from collections import Counter
from datetime import datetime, timedelta, timezone
from itertools import product
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, StrictInt, StrictBool, Field, field_validator

import docstore

Key = Literal["bmw", "toyota", "volkswagen", "ford", "mercedes-benz", "hyundai", "suzuki",
              "nissan", "audi", "kia", "bakkie", "suv", "hatchback", "sedan",
              "km0", "km1", "km2", "km3", "km4"]


class CoverPicks(BaseModel):
    model_config = ConfigDict(extra="forbid")
    picks: dict[Key, Annotated[StrictInt, Field(ge=-1, le=2)]]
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
ALIASES = {"vw": "volkswagen", "mercedes": "mercedes-benz", "mercedes benz": "mercedes-benz"}
BODIES = {"bakkie", "suv", "hatchback", "sedan"}


def category(key):
    return 2 if key.startswith("km") else 1 if key in BODIES else 0


def features(car):
    make = str(car.get("make_name") or "").strip().lower()
    body = str(car.get("body_type") or "").strip().lower()
    km = car.get("mileage")
    band = f"km{min(4, int(km // 50000))}" if type(km) in (int, float) and km >= 0 else ""
    return ALIASES.get(make, make), body, band


def rank(car, picks):
    return score([picks.get(k) if category(k) == i else None for i, k in enumerate(features(car))])


async def learn(db, user_id, dealers):
    """Only this user's distinct opened details and actual offers in the current reach.

    One narrow query. No history, amounts, notes, or other agents' data go to the client.
    A reopened detail never counts twice. A cover replaces a view of the same car.
    """
    if not dealers:
        return {}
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
        JOIN {cars._tbl} ON doc @> jsonb_build_object('id', sid)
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


async def ranked_window(db, flt, fields, picks, learned, need, user_id):
    """Use docstore's filter, projection and mandatory lossless Python recheck before enriching cards."""
    coll = db.submissions
    await docstore.prepare(db, ["cover_declines", "cover_offers", "submissions"])
    pool = await coll._conn_pool()
    w = coll._where()
    where = w.filter(flt)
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
    order = f"{points} DESC NULLS LAST, "
    if learned:
        weights = w.arg(json.dumps({**learned, **{"0:" + k: learned.get("0:" + v, 0) for k, v in ALIASES.items()}}))
        bonus = " + ".join(f"coalesce(({weights}::jsonb ->> ('{i}:' || {key}))::int, 0)" for i, key in enumerate(keys))
        order += f"({bonus}) DESC, "
    order += """(doc->>'created_at') COLLATE "C" DESC NULLS LAST"""
    # A high-scoring car already dealt with must not consume a slot ahead of a lower-scoring eligible car.
    owner = w.arg(json.dumps({"agent_user_id": user_id}))
    base = f"""FROM {coll._tbl} AS car WHERE ({where or 'true'})
        AND NOT EXISTS (SELECT 1 FROM {db.cover_declines._tbl} d WHERE d.doc @> {owner}::jsonb
                        AND d.doc->>'submission_id' = car.doc->>'id')
        AND NOT EXISTS (SELECT 1 FROM {db.cover_offers._tbl} o WHERE o.doc @> {owner}::jsonb
                        AND o.doc->>'submission_id' = car.doc->>'id'
                        AND coalesce(o.doc->>'status','') NOT IN ('declined','cancelled'))"""
    async with docstore._pooled(pool) as conn:
        rows = await coll._read_sorted(conn, flt, base, w.args, order, need, fields, tbl=coll._flags_tbl)
    return [docstore._project(row, fields) for row in rows]
