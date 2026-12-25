"""Complete Give cover query. PostgreSQL returns facets and only the requested page of keys.

Full card projection and the exact per-user membership check still run in routes.cover.
All SQL fragments are fixed here. Filter values and limits are bound parameters.
"""
import json
import re
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal

from fastapi import HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, ValidationError

import docstore
from core import cover_pages, cover_picks, cover_view
from core.config import ARCHIVE_AFTER_DAYS, COVER_FEED_DAYS, MAX_FEED_DAYS
from core.stored_documents import TRUST_REPORT_KINDS
from query_indexes import OPEN_CARS
from core.tenancy import OFF_SQL


class Filters(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_max_length=240)
    q: str = ""
    make: list[Annotated[str, Field(max_length=80)]] = Field(default_factory=list, max_length=256)
    mil: list[Annotated[int, Field(ge=0, le=4)]] = Field(default_factory=list, max_length=5)
    body: str | None = None
    trans: str | None = None
    fuel: str | None = None
    cond: str | None = None
    prov: str | None = None
    y0: int | None = Field(None, ge=0, le=9999)
    y1: int | None = Field(None, ge=0, le=9999)
    newOnly: bool = False
    reports: Literal["with", "without"] | None = None


SortKey = Literal["created", "car", "ref", "plate", "prov", "km", "trade", "retail", "source", "covers", "left", "status"]


class Browse:
    def __init__(self, filters: Annotated[str, Query(max_length=8192)] = "{}", sort_key: SortKey | None = None,
                 sort_dir: int = 1, auto_sort: bool = False, since: datetime | None = None,
                 month: Annotated[str | None, Query(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")] = None,
                 car: Annotated[str | None, Query(min_length=1, max_length=128)] = None):
        try:
            self.f = Filters.model_validate_json(filters)
        except ValidationError:
            raise HTTPException(422, "Invalid Give cover filters.") from None
        if sort_dir not in (-1, 1) or "\\u0000" in filters.lower() or "\x00" in (car or ""):
            raise HTTPException(422, "Invalid Give cover options.")
        self.car = car  # only this car, when the same tab and filters still list it
        self.key = sort_key
        self.direction = "DESC" if sort_dir == -1 else "ASC"
        self.auto = auto_sort
        self.since = since.replace(tzinfo=timezone.utc) if since and not since.tzinfo else since
        month = month or datetime.now(timezone.utc).strftime("%Y-%m")
        self.year = int(month[:4]) + (int(month[5:]) - 1) / 12


def _number(path, low=0, high=100_000_000):
    return f"""CASE WHEN jsonb_typeof({path}) = 'number' THEN
        CASE WHEN ({path})::numeric BETWEEN {low} AND {high} THEN ({path})::numeric END END"""


def _date(text):
    # Legacy naive dates mean UTC. Reject malformed dates without failing another car's page.
    # The normal UTC writer needn't run both regexes. Keep the validity check
    # even for a matching shape (e.g. 31 February).
    return f"""CASE WHEN translate(({text}), '123456789', '000000000') = '0000-00-00T00:00:00.000000+00:00'
        THEN CASE WHEN pg_input_is_valid(({text}), 'timestamptz') THEN ({text})::timestamptz END
        WHEN ({text}) ~ '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}([T ][0-9:.]+(Z|[+-][0-9:]{{4,5}})?)?$'
        AND pg_input_is_valid(({text}), 'timestamptz')
        THEN CASE WHEN ({text}) ~ '(Z|[+-][0-9:]{{4,5}})$' THEN ({text})::timestamptz
                  ELSE ({text})::timestamp AT TIME ZONE 'UTC' END END"""


def _label(key, size):
    # Same public label boundaries as cover_view. Facets must never return arbitrary raw values.
    val = f"btrim(doc->>'{key}')"
    return rf"""CASE WHEN jsonb_typeof(doc->'{key}') = 'string' AND length({val}) BETWEEN 1 AND {size}
            AND position(chr(10) in {val}) = 0 THEN
        CASE WHEN position('@' in {val}) = 0 AND (length({val}) < 9 OR {val} !~ '[0-9]') THEN {val}
        ELSE regexp_replace(regexp_replace({val}, '[\w.+-]+@[\w.-]+\.[\w.-]+', '[hidden]', 'g'),
            '\+?[0-9]([[:space:].-]*[0-9]){{8,}}', '[hidden]', 'g') END END"""


def _code(key, size):
    return f"""CASE WHEN jsonb_typeof(doc->'{key}') = 'string'
        AND btrim(doc->>'{key}') ~ '^[A-Za-z0-9][A-Za-z0-9 ./_-]{{0,{size - 1}}}$'
        THEN btrim(doc->>'{key}') END"""


def _natural(expr):
    # Numeric runs sort as numbers (TA-2 before TA-10). Both fields have bounded lengths.
    return f"""(SELECT array_agg(CASE WHEN part[1] ~ '^[0-9]' THEN lpad(part[1], 30, '0')
        ELSE lower(part[1]) END ORDER BY n) FROM regexp_matches({expr}, '[0-9]+|[^0-9]+', 'g')
        WITH ORDINALITY AS parts(part,n))"""


def _condition():
    scores = ", ".join(f"({_number('doc->' + repr(kind + '_condition'), 0, 10)})"
                       for kind in ("mechanical", "cosmetic", "interior", "history"))
    return f"""CASE WHEN doc->>'overall_condition' IN ('Excellent','Very good','Good','Fair')
        THEN doc->>'overall_condition' ELSE (SELECT CASE WHEN avg(v) >= 8.5 THEN 'Excellent'
        WHEN avg(v) >= 6.5 THEN 'Very good' WHEN avg(v) >= 4.5 THEN 'Good'
        WHEN avg(v) >= 2.5 THEN 'Fair' WHEN avg(v) IS NOT NULL THEN 'Poor' END FROM (VALUES {scores}) scores(v)) END"""


def _plate():
    """Only the public registration is searchable. Never match against a disc or register number."""
    fields = []
    for key in ("license_number", "license_plate", "licence_no", "plate"):
        fields.append(f"CASE WHEN jsonb_typeof(doc->'{key}') = 'string' "
                      f"THEN replace(upper(btrim(doc->>'{key}')), ' ', '') END")
    # A typed plate without disc evidence needs no tokenisation or lateral candidate scan.
    return rf"""CASE WHEN jsonb_typeof(doc->'license_disk_data') IS DISTINCT FROM 'string'
        AND ({fields[0]}) ~ '^[A-Z0-9][A-Z0-9-]{{1,9}}$'
        THEN CASE WHEN replace(({fields[0]}), '-', '') !~ '^[0-9]{{9,}}$' THEN replace(({fields[0]}), '-', '') END
        ELSE (SELECT replace(p, '-', '') FROM (
        SELECT p FROM (
            SELECT CASE WHEN standard THEN CASE WHEN tokens[8] ~ '^[A-Z0-9]{{4,12}}$' THEN tokens[8] END
                     ELSE (SELECT btrim(t) FROM unnest(tokens) t WHERE btrim(t) ~ '^[A-Z]{{3}}[0-9]{{3}}[A-Z]$' LIMIT 1) END reg,
                   CASE WHEN standard THEN CASE WHEN tokens[7] ~ '^[A-Z0-9][A-Z0-9 -]{{1,11}}$'
                                                THEN replace(tokens[7], ' ', '') END
                        ELSE (SELECT replace(btrim(t), ' ', '') FROM unnest(tokens) t
                              WHERE btrim(t) !~ '^[A-Z]{{3}}[0-9]{{3}}[A-Z]$'
                                AND btrim(t) ~ '^([A-Z]{{2}}[0-9]{{2}}[A-Z]{{2}}GP|[A-Z]{{2,3}}[- ]?[0-9]{{3}}([- ]?[0-9]{{1,3}})?([- ]?[A-Z]{{1,3}})?)$'
                              LIMIT 1) END disc
            FROM (SELECT tokens, cardinality(tokens) = 16 AND tokens[1] = '' AND tokens[16] = ''
                         AND tokens[2] LIKE 'MVL1CC%' AND tokens[13] ~ '^[A-HJ-NPR-Z0-9]{{17}}$'
                         AND tokens[15] ~ '^[0-9]{{4}}[-/][0-9]{{2}}[-/][0-9]{{2}}$'
                         AND pg_input_is_valid(tokens[15], 'date') AS standard
                  FROM (SELECT string_to_array(upper(btrim(CASE WHEN jsonb_typeof(doc->'license_disk_data') = 'string'
                    THEN doc->>'license_disk_data' END)), '%') tokens) raw_disc) layout
        ) evidence CROSS JOIN LATERAL
        (VALUES (1,{fields[0]}),(2,disc),(3,{fields[1]}),(4,{fields[2]}),(5,{fields[3]})) choices(priority,p)
        WHERE p ~ '^[A-Z0-9][A-Z0-9-]{{1,9}}$' AND p IS DISTINCT FROM reg
          AND (priority <= 2 OR p !~ '^[A-Z]{{3}}[0-9]{{3}}[A-Z]$') ORDER BY priority LIMIT 1
    ) registration WHERE replace(p, '-', '') !~ '^[0-9]{{9,}}$') END"""


def _value(key):
    """The visible value only: suppress superseded prices and verify guide inputs before using an estimate."""
    def price(path):
        return f"nullif({_number(path)}, 0)"

    base_trade = price("doc->'tu_values_trade'")
    base_retail = price("doc->'tu_values_retail'")
    trade = price("guide->'trade_price_zar'")
    retail = price("guide->'retail_price_zar'")
    no_price = " AND ".join(f"{price('attempt->' + repr(k))} IS NULL" for k in ("trade", "retail", "list_price"))
    official = {"trade": base_trade, "retail": base_retail, "source": "1"}[key]
    estimate = {"trade": trade, "retail": retail,
                "source": f"CASE WHEN coalesce({trade},{retail}) IS NOT NULL THEN 0 END"}[key]
    return f"""(SELECT CASE
        WHEN coalesce({base_trade}, {base_retail}) IS NOT NULL AND NOT
            (coalesce(attempt->>'at', '') > coalesce(doc->>'tu_values_fetched_at','') AND {no_price})
        THEN {official}
        WHEN guide->>'status' = 'ok' AND code NOT IN ('','[]','0') AND btrim(guide->>'mm_code') = code
            AND CASE WHEN jsonb_typeof(guide->'inputs') = 'object' THEN
                guide->'inputs' = jsonb_build_object(
                  'make_name', lower(btrim(coalesce(doc->>'make_name',''))),
                  'model_name', lower(btrim(coalesce(doc->>'model_name',''))),
                  'derivative_name', lower(btrim(coalesce(doc->>'derivative_name',''))),
                  'year_of_production', doc->'year_of_production', 'mileage', coalesce(km,0), 'mm_code', code)
            ELSE guide->>'resolved_year' = doc->>'year_of_production'
              AND guide->>'input_mileage' = coalesce(km,0)::text END
        THEN {estimate} END FROM (SELECT doc->'tu_values_attempt' AS attempt, doc->'market_values' AS guide,
                                  btrim(doc->>'mm_code') AS code) source_values)"""


def _predicates(w, request):
    f = request.f
    where = [f"sid = {w.arg(request.car)}"] if request.car else []
    if f.q.strip():
        term = f.q.strip().lower()
        text = f"strpos(lower(concat_ws(' ', title, coalesce(ref,''), coalesce({_code('vin', 20)},''), coalesce(body,''))), {w.arg(term)}) > 0"
        part = re.sub(r"[\s-]", "", term).upper()
        if part:
            text += f" OR strpos(plate, {w.arg(part)}) > 0"
        where.append(f"({text})")
    if f.body:
        where.append(f"body = {w.arg(f.body)}")
    if f.prov:
        where.append(f"province = {w.arg(f.prov)}")
    if f.y0 is not None:
        where.append(f"yr >= {w.arg(f.y0)}::int")
    if f.y1 is not None:
        where.append(f"yr <= {w.arg(f.y1)}::int")
    if f.newOnly:
        where.append("fresh")
    if f.reports:
        where.append("reported IS " + ("NOT " if f.reports == "with" else "") + "NULL")
    if f.cond:
        where.append(f"({_condition()}) = {w.arg(f.cond)}")
    if f.trans:
        trans = _label("transmission", 30)
        where.append(f"""(CASE WHEN {trans} ~* 'auto|cvt|dct|dsg' THEN 'Automatic'
                            WHEN {trans} ~* 'manual' THEN 'Manual' ELSE {trans} END) = {w.arg(f.trans)}""")
    if f.fuel:
        fuel = _label("fuel_type", 30)
        where.append(f"""(CASE WHEN {fuel} ~* 'hybrid|petrol.?electric|diesel.?electric' THEN 'Hybrid'
                            WHEN {fuel} ~* 'electric' THEN 'Electric' WHEN {fuel} ~* 'diesel' THEN 'Diesel'
                            WHEN {fuel} ~* 'petrol' THEN 'Petrol' ELSE {fuel} END) = {w.arg(f.fuel)}""")
    if f.mil:
        age = f"greatest(0.5, {w.arg(request.year)}::float8 - yr::float8)"
        bands = " ".join(f"WHEN km < {threshold} * {age} THEN {i}"
                         for i, threshold in enumerate((10000, 15000, 20000, 25000)))
        where.append(f"(CASE WHEN yr IS NULL OR km IS NULL THEN 2 {bands} ELSE 4 END) = ANY({w.arg(f.mil)}::int[])")
    return " AND ".join(where) or "true"


def _sort(key):
    if key in ("trade", "retail", "source"):
        return _value(key)
    if key in ("ref", "plate"):
        return _natural(key)
    return {"created": "created", "car": 'lower(title) COLLATE "C"', "km": "km", "prov": 'province COLLATE "C"',
            "left": "deadline", "covers": "coalesce(standing_count,0)",
            "status": """CASE WHEN standing OR declined_offer THEN offered_price WHEN hidden IS NOT NULL THEN -2
                             WHEN seen IS NOT NULL THEN -1 ELSE 0 END""", None: "0"}[key]


def _seen(db, w, user_id, reach):
    return f"""SELECT doc->>'submission_id' AS seen FROM {db.cover_vehicle_views._tbl}
        WHERE doc @> {w.arg(json.dumps({'user_id': user_id}))}::jsonb
          AND doc->>'dealership_id' = ANY({w.arg(reach)}::text[])"""


def _facts(db, w, key, request, user_id, reach):
    # Expensive joins are needed only when the requested filter/order uses the corresponding fact.
    joins = fields = ""
    if key == "covers":
        joins += f""" LEFT JOIN (SELECT doc->>'submission_id' AS counted, count(*) AS standing_count
            FROM {db.cover_offers._tbl} WHERE coalesce(doc->>'status','active') = 'active' GROUP BY 1) counts
            ON counted = doc->>'id'"""
    if key == "status":
        fields += f", CASE WHEN sid IN ({_seen(db, w, user_id, reach)}) THEN sid END AS seen"
    if request.f.reports:
        fields += f""", CASE WHEN sid IN (SELECT doc->>'submission_id' FROM {db.stored_documents._tbl}
            WHERE doc->>'audience' = 'owner' AND doc->>'kind' = ANY({w.arg(list(TRUST_REPORT_KINDS))}::text[]))
            THEN sid END AS reported"""
    return fields, joins


def _waiting_stock(table, w):
    # Start from the open cars, by their own index (#1444): an answered car is never opened, so this grows with the
    # feed and not with every car ever loaded. An unanswered one closes by itself after the archive period.
    # Include an extra calendar day for ISO offsets and legacy naive times. The exact feed deadline below
    # still decides membership, including short feeds and newly relisted cars.
    # Postgres unpacks a compressed document again for every field read from it, so each is unpacked once here,
    # behind the fence. Copying a small document that isn't compressed costs more than keeping it.
    day = w.arg((datetime.now(timezone.utc) - timedelta(days=MAX_FEED_DAYS + 1)).date().isoformat())
    projected = """CASE WHEN pg_column_size(doc) <= 2048 AND pg_column_compression(doc) IS NULL THEN doc ELSE
                doc - ARRAY['thumbnail','photos','license_disk_photo','reports',
                'reconditioning_items','submitter_profile_pic','submitter_cover_photo'] END"""
    return f"""(SELECT seq, doc FROM (
                    SELECT seq, {projected} AS doc FROM {table}
                    WHERE {OPEN_CARS}
                      AND (coalesce(nullif(doc->>'created_at',''), doc->>'submitted_at') COLLATE "C" >= {day}
                           OR (doc->>'cover_relisted_at') COLLATE "C" >= {day}) OFFSET 0) recent
                WHERE (doc->'retracted') IS DISTINCT FROM 'true'::jsonb
                  AND coalesce(doc->>'resubmit_in_progress','') = '') stock"""


def _named_stock(table, ids):
    """The cars of these ids, by their index, each unpacked once (as in _waiting_stock). An id kept in a list, or shared
    by two cars in an older store, names no car (as in Cover History)."""
    return f"""(SELECT seq, doc || '{{}}'::jsonb AS doc FROM (
                    SELECT seq, doc, count(*) OVER (PARTITION BY doc #>> '{{id}}') AS copies FROM {table}
                    WHERE jsonb_typeof(doc #> '{{id}}') = 'string' AND doc #>> '{{id}}' = ANY({ids})) named
                WHERE copies = 1 OFFSET 0) stock"""


async def page(db, current, tab, start, size, scope, request, *, since, saved, reach, picks, learned,
               dashboard=False, totals=False, probe=None, read=None):
    """Apply scope, tab, filters and order before LIMIT. Keep the materialised set to scalar keys and facet values."""
    personalised = tab == "waiting" and bool(picks or learned)
    key = None if request.auto and personalised else request.key
    tables = ["submissions", "dealerships", "cover_offers", "cover_declines"]
    if request.f.reports:
        tables.append("stored_documents")
    if key == "status" or totals:
        tables.append("cover_vehicle_views")
    await docstore.prepare(db, tables)
    cars = db.submissions
    w = cars._where()
    owner = w.arg(json.dumps({"agent_user_id": current["id"]}))
    facts, joins = _facts(db, w, key, request, current["id"], reach)
    points, bonus = ("0", "0")
    if personalised and not key:
        points, bonus = cover_picks.rank_scores(w, picks or {}, learned)
    # Keep the indexable id expression intact on the sparse tabs. An old offer on a
    # closed deal is never eligible. Standing covers survive the feed deadline.
    waiting = "(hidden IS NULL AND NOT coalesce(placed,false))"
    declined = "(hidden IS NOT NULL AND NOT coalesce(placed,false))"
    # A switched-off dealership can't answer a cover, so its cars are out of the feed. A cover that already stands
    # stays under Given, as after the feed days.
    answering = "coalesce(doc->>'dealership_id','') NOT IN (SELECT dealer FROM sellers WHERE off AND dealer IS NOT NULL)"
    eligible = {"waiting": waiting, "declined": declined, "given": "standing",
                "saved": f"(standing OR (({waiting} OR {declined}) AND {answering}))"}[tab]
    live = "(doc->>'status' IN ('pending','priced') AND deadline > now())"
    if tab in ("given", "saved"):
        live = f"(standing OR {live})"
    title = (f"concat_ws(' ', yr::text, make, {_label('model_name',120)}, {_label('derivative_name',160)})"
             if request.f.q or key == "car" else "NULL::text")
    plate = _plate() if request.f.q or key == "plate" else "NULL::text"
    filters = _predicates(w, request)
    make_filter = f"make = ANY({w.arg(request.f.make)}::text[])" if request.f.make else "true"
    if key == "created":
        order = f"redo DESC, created {request.direction} NULLS LAST"
    elif key:
        order = f"sort_value {request.direction} NULLS LAST, redo DESC, created DESC NULLS LAST"
    elif tab == "given":
        order = "given_at DESC NULLS LAST"
    elif tab == "declined":
        order = "skipped_at DESC NULLS LAST"
    else:
        order = "redo DESC, score DESC NULLS LAST, affinity DESC, created DESC NULLS LAST"
    saved_ids = "ARRAY(SELECT sid FROM eligible)" if tab == "saved" else "ARRAY[]::text[]"
    # Waiting examines the whole feed; the other tabs name their cars.
    if tab == "waiting":
        source = _waiting_stock(cars._light_tbl, w)
    else:
        source = _named_stock(cars._light_tbl, {
            "given": "ARRAY(SELECT offered FROM mine WHERE standing)", "declined": "ARRAY(SELECT hidden FROM skipped)",
        }.get(tab) or f"{w.arg(saved)}::text[]")
    # _waiting_stock has already applied these checks before its projection.
    state = "true" if tab == "waiting" else """
        coalesce(doc->>'status','pending') IN ('pending','priced','')
        AND (doc->'retracted') IS DISTINCT FROM 'true'::jsonb
        AND coalesce(doc->>'resubmit_in_progress','') = ''
        AND doc #>> '{deal,done}' IS NULL"""
    # Waiting starts with the entire live inventory. JSON predicates can make
    # PostgreSQL estimate a single matching car and run each history aggregate
    # thousands of times. Use uncorrelated membership sets for that scan.
    decisions = "offered, hidden, standing, declined_offer, offered_price, given_at, skipped_at"
    decision_joins = """LEFT JOIN mine ON offered = doc #>> '{id}'
                        LEFT JOIN skipped ON hidden = doc #>> '{id}'"""
    if tab == "waiting":
        # NULL legacy IDs could poison NOT IN, but could never join a car.
        eligible = """doc->>'id' NOT IN (SELECT hidden FROM skipped WHERE hidden IS NOT NULL)
                  AND doc->>'id' NOT IN (SELECT offered FROM mine WHERE placed AND offered IS NOT NULL)
                  AND """ + answering
        decision_joins = ""
        # Only cancelled/declined offers can survive Waiting. Retain the prior
        # redo order and, only for Status sort, the agent's declined price.
        price = ("(SELECT jsonb_object_agg(offered, offered_price) FROM mine "
                 "WHERE declined_offer AND offered IS NOT NULL) ->> (doc->>'id')" if key == "status" else "NULL")
        decisions = f"""CASE WHEN doc->>'id' IN (SELECT offered FROM mine WHERE NOT placed)
                              THEN doc->>'id' END AS offered,
                        NULL::text AS hidden, false AS standing,
                        doc->>'id' IN (SELECT offered FROM mine WHERE declined_offer) AS declined_offer,
                        ({price})::numeric AS offered_price, NULL::text AS given_at, NULL::text AS skipped_at"""
    elif tab == "given":
        # A standing offer wins even if the agent previously hid the car.
        decision_joins = ""
        eligible = "true"  # _named_stock's cars
        price = ("(SELECT jsonb_object_agg(offered, offered_price) FROM mine "
                 "WHERE standing AND offered IS NOT NULL) ->> (doc->>'id')" if key == "status" else "NULL")
        decisions = f"""doc->>'id' AS offered, NULL::text AS hidden, true AS standing, false AS declined_offer,
                       ({price})::numeric AS offered_price, NULL::text AS skipped_at,
                       (SELECT jsonb_object_agg(offered, given_at) FROM mine WHERE standing AND offered IS NOT NULL)
                       ->> (doc->>'id') AS given_at"""
    elif tab == "declined":
        decision_joins = ""
        eligible = "doc->>'id' NOT IN (SELECT offered FROM mine WHERE placed AND offered IS NOT NULL) AND " + answering
        decisions = """NULL::text AS offered, doc->>'id' AS hidden, false AS standing, false AS declined_offer,
                       NULL::numeric AS offered_price, NULL::text AS given_at,
                       (SELECT jsonb_object_agg(hidden, skipped_at) FROM skipped WHERE hidden IS NOT NULL)
                       ->> (doc->>'id') AS skipped_at"""
    province = ("NULL::text" if dashboard else  # the car's own (#1558), or its dealership's
                "coalesce(doc->>'province', (SELECT jsonb_object_agg(dealer, province) FROM sellers WHERE dealer IS NOT NULL) "
                "->> (doc->>'dealership_id'))")
    sql = f"""
        WITH mine AS (
            SELECT doc->>'submission_id' AS offered,
                   bool_or(coalesce(doc->>'status','active') NOT IN ('declined','cancelled')) AS placed,
                   bool_or(coalesce(doc->>'status','active') = 'active') AS standing,
                   bool_or(doc->>'status' = 'declined') AS declined_offer,
                   max({_number("doc->'price_zar'")}) AS offered_price,
                   max(doc->>'created_at') AS given_at,
                   max(coalesce(nullif(doc->>'updated_at',''), doc->>'created_at') COLLATE "C") AS covered_at
              FROM {db.cover_offers._tbl} WHERE doc @> {owner}::jsonb GROUP BY 1
        ), skipped AS (
            -- A swipe counts until the agent covers the car after it (routes.cover._swipe_stands).
            SELECT hidden, skipped_at FROM (
                SELECT doc->>'submission_id' AS hidden, max(doc->>'declined_at' COLLATE "C") AS skipped_at
                  FROM {db.cover_declines._tbl} WHERE doc @> {owner}::jsonb GROUP BY 1) swipes
              LEFT JOIN mine ON offered = hidden WHERE covered_at IS NULL OR skipped_at > covered_at
        ), sellers AS (
            SELECT doc->>'id' AS dealer, bool_or({OFF_SQL}) AS off,
                   max(doc->>'province') FILTER (WHERE doc->>'province' = ANY({w.arg(list(cover_view.PROVINCES))}::text[])) AS province
              FROM {db.dealerships._tbl} GROUP BY 1
        ), candidates AS (
            SELECT doc, seq, doc->>'id' AS sid, {province} AS province, {decisions},
                   {_date("doc->>'created_at'")} AS created,
                   CASE WHEN length(doc->>'cover_relisted_at') > 10
                       THEN {_date("doc->>'cover_relisted_at'")} END AS relisted,
                   CASE WHEN doc->>'feed_days' ~ '^[0-9]{{1,3}}$' AND jsonb_typeof(doc->'feed_days') = 'number'
                     THEN CASE WHEN (doc->>'feed_days')::int BETWEEN 1 AND {MAX_FEED_DAYS}
                               THEN (doc->>'feed_days')::int END END AS days
            FROM {source}
            {decision_joins}
            WHERE jsonb_typeof(doc #> '{{id}}') = 'string' AND doc->>'id' <> ''
              AND jsonb_typeof(doc->'dealership_id') = 'string'
              AND NOT ((doc->>'dealership_id') = ANY({w.arg(scope)}::text[]))
              AND {state} AND {eligible}
            OFFSET 0
        ), dates AS (
            SELECT *, CASE WHEN coalesce(doc->>'created_at','') = ''
                THEN {_date("doc->>'submitted_at'")} ELSE created END AS made,
                coalesce(days,{COVER_FEED_DAYS}) * interval '24 hours' AS duration
            FROM candidates OFFSET 0
        ), live_cars AS (
            SELECT *, coalesce(relisted,made) + duration AS deadline,
                   coalesce(created > {w.arg(since)}::timestamptz,false) AS fresh,
                   coalesce({_number("doc->'year_registered'",1900,2100)},
                            {_number("doc->'year_of_production'",1900,2100)}) AS yr,
                   {_number("doc->'mileage'",0,3000000)} AS km, {_label("make_name",80)} AS make
            FROM dates
            WHERE doc->>'status' IS DISTINCT FROM 'priced' OR relisted + duration >= now()
               OR coalesce(made, {_date("doc->>'priced_at'")}, now()) + interval '{ARCHIVE_AFTER_DAYS * 24} hours' >= now()
            OFFSET 0
        )
    """
    # Waiting and Declined are bounded by the live feed. MAX_FEED_DAYS never exceeds
    # ARCHIVE_AFTER_DAYS, so a live car cannot archive before its deadline.
    # A saved or given standing cover can survive its feed. Its membership
    # ends only when the priced deal archives, including any relisting.
    # Preserve the feed deadline for sorting and the public card.
    membership_end = "deadline"
    if tab in ("saved", "given") and not dashboard:
        membership_end = f"""CASE WHEN standing THEN
            CASE WHEN doc->>'status' = 'priced' THEN greatest(relisted + duration,
              coalesce(made, {_date("doc->>'priced_at'")}, now()) + interval '{ARCHIVE_AFTER_DAYS * 24} hours')
            END ELSE deadline END"""
    indexed = MAX_FEED_DAYS <= ARCHIVE_AFTER_DAYS and (
        tab in ("waiting", "declined") or (not dashboard and tab in ("saved", "given")))
    bound = cover_pages.DASHBOARD_BOUNDARY if dashboard else cover_pages.BOUNDARY
    if indexed and not dashboard:
        bound = f"(SELECT {bound} FROM eligible)"
    stamp = (f"{cover_pages.STAMP} AS _stamp, {cover_pages.CLOCK} AS _start, {bound} AS _stop,"
             if indexed else "")
    if dashboard and totals:
        # Count the very same eligible keys as the preview. Keep the view join
        # personal and restricted to the currently visible dealership(s).
        views = _seen(db, w, current["id"], reach)
        sql += f"""
            , available AS MATERIALIZED (
                SELECT sid, seq, created, made, deadline,
                       (offered IS NOT NULL AND NOT standing) AS redo, 0 AS score, 0 AS affinity
                  FROM live_cars WHERE {live}
            )
            SELECT {stamp} count(*) AS available, count(*) FILTER (WHERE sid IN ({views})) AS viewed,
                   count(*) FILTER (WHERE deadline <= now() + interval '24 hours') AS "queueDue",
                   count(*) FILTER (WHERE (made AT TIME ZONE 'Africa/Johannesburg')::date =
                                           (SELECT (now() AT TIME ZONE 'Africa/Johannesburg')::date)) AS today,
                   ARRAY(SELECT sid FROM available ORDER BY {order}, seq LIMIT {w.arg(size)}) AS ids
              FROM available
        """
        counts = cover_pages.lookup(db, sql, w.args, probe) if indexed else None
        if counts is None:
            if read:
                read.rows = None
            async with docstore.read_connection(db, (), overlap_reset=True) as conn:
                counts = await cover_pages.read(db, conn, sql, w.args, waiting=indexed, checked=probe is not None)
        ids = counts.pop("ids")
        counts["unseen"] = counts["available"] - counts["viewed"]
        return ids, {"truncated": counts["available"] > size, "totals": counts}
    if dashboard:
        # Home requests only the first unfiltered, unranked Waiting or Given page.
        # Share the exact eligibility and order above. One extra key proves truncation
        # without materialising all matches for totals, makes, years and provinces.
        sql += f"""
            SELECT sid, (offered IS NOT NULL AND NOT standing) AS redo, 0 AS score, 0 AS affinity
              FROM live_cars WHERE {live}
             ORDER BY {order}, seq LIMIT {w.arg(size + 1)}
        """
        async with docstore._acquire(await cars._conn_pool()) as conn:
            rows = await conn.fetch(sql, *w.args)
        return [r["sid"] for r in rows[:size]], {"truncated": len(rows) > size}

    # Nearby pages share one ordered range. Preserve arbitrary offsets.
    span = size * 4 if indexed else size
    offset = start - start % span
    sql += f"""
        , labels AS (
            SELECT *, {title} AS title, {plate} AS plate, {_code("reference",30)} AS ref,
                CASE WHEN doc->>'body_type' IN ('Hatchback','Sedan','SUV','Bakkie') THEN doc->>'body_type' END AS body
                {facts}
              FROM live_cars WHERE {live} OFFSET 0
        ), eligible AS MATERIALIZED (
            SELECT sid, seq, make, province, yr, fresh, created, given_at, skipped_at, {membership_end} AS deadline,
                   (offered IS NOT NULL AND NOT standing AND hidden IS NULL) AS redo, ({points}) AS score, ({bonus or '0'}) AS affinity,
                   ({filters}) AS matches, ({_sort(key)}) AS sort_value
            FROM labels {joins}
        ), matching AS NOT MATERIALIZED (
            SELECT * FROM eligible WHERE matches AND {make_filter}
        )
        SELECT {stamp} (SELECT count(*) FROM eligible) AS unfiltered_total,
               count(*) AS total, count(*) FILTER (WHERE fresh) AS fresh_total,
               ARRAY(SELECT DISTINCT province FROM eligible WHERE province IS NOT NULL ORDER BY 1) AS provinces,
               ARRAY(SELECT DISTINCT yr::int FROM eligible WHERE yr IS NOT NULL ORDER BY 1) AS years,
               (SELECT json_agg(m ORDER BY make)::text FROM (
                    SELECT make, count(*) FILTER (WHERE matches) AS n FROM eligible
                    WHERE make IS NOT NULL GROUP BY make) m) AS makes,
               {saved_ids} AS saved,
               ARRAY(SELECT sid FROM matching ORDER BY {order}, seq LIMIT {w.arg(span + size - 1 if indexed else size)} OFFSET {w.arg(offset)}) AS ids
          FROM matching
    """
    row = cover_pages.lookup(db, sql, w.args, probe) if indexed else None
    if row is None:
        if read:
            # A later selection statement might see updated cars under the same IDs.
            read.rows = None
        async with docstore.read_connection(db, (), overlap_reset=True) as conn:
            row = await cover_pages.read(db, conn, sql, w.args, waiting=indexed, checked=probe is not None)
    row["makes"] = json.loads(row["makes"] or "[]")
    row["personalised"] = personalised
    available = set(row.pop("saved"))
    if tab == "saved":
        row["saved_total"] = row["unfiltered_total"]
        row["unavailable_saved_ids"] = [sid for sid in saved if sid not in available]
    return row.pop("ids")[start - offset:start - offset + size], row
