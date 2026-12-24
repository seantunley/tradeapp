"""Compact Home reads. Only aggregate make counts are ever shared across dealerships."""
import asyncio
import json
from collections import Counter, defaultdict
from datetime import timedelta
from statistics import median
from time import monotonic

import docstore
from anyio.lowlevel import RunVar
from core import scale_store
from core.read_pair import loop_lock, read_pair
from core.config import MAX_FEED_DAYS
from core.cover_activity import PROJECTION
from core.cover_versions import cover_time, latest_revision, valid_cover_price
from core.deals import LIST_UNTIL, _dashboard_cover_totals, compute_bucket, feed_days, listed_now
from core.sast import in_sast
from core.util import month_bounds

IDENTITY = ("id", "reference", "year", "year_registered", "year_of_production", "make_name", "model_name", "derivative_name")
DATES = ("created_at", "submitted_at", "deal.sold_at", "deal.purchased_at", "deal.updated_at")
CAR_FIELDS = {"_id": 0, **dict.fromkeys((*IDENTITY, *DATES, "deal.done", "deal.buyer.kind", "deal.auto_expired", "feed_days",
                                               "cover_relisted_at"), 1)}
ELIGIBLE = {"retracted": {"$ne": True}, "status": {"$ne": "draft"}}
CAR_LIMIT = 20000
COVER_LIMIT = 25000
MAKE_LIMIT = 50000
_make_cache = {}
_make_lock: RunVar[asyncio.Lock] = RunVar("home-make-lock")


def _window(start, stop):
    # Stored ISO strings may have offsets. Narrow by date in SQL, then compare actual instants.
    return {"$gte": (start - timedelta(days=2)).date().isoformat(),
            "$lt": (stop + timedelta(days=2)).date().isoformat()}


def _listed(car):
    return in_sast(car.get("created_at") or car.get("submitted_at"))


def _fed(car, listed):
    """When the car's time in the live feed began: its relist, else its loading (core.deals.feed_until)."""
    return in_sast(cover_time(car.get("cover_relisted_at"))) or listed


def _outcome_at(car):
    deal = car.get("deal") or {}
    sale = (deal.get("sold_at") or deal.get("purchased_at")) if deal.get("done") is True else None
    return in_sast(sale or deal.get("updated_at"))


def _identity(car):
    return {key: car[key] for key in IDENTITY if key in car}


def _periods(now, offset):
    year, month = divmod(now.year * 12 + now.month - 1 - offset, 12)
    start, end = month_bounds(year, month + 1)
    prior = start - timedelta(days=1)
    previous = prior.replace(day=1)
    if offset:
        return (start, end), (previous, start)
    # Compare elapsed time, including today's partial day. Clamp at the previous month's end.
    stop = now + timedelta(microseconds=1)
    return (start, stop), (previous, min(start, previous + (stop - start)))


async def _makes(db, start, stop):
    # Concurrent visits share only the existing aggregate. Never wait on another
    # connection while holding an enclosing transaction.
    if docstore._TX_CONN.get() is not None:
        return await _read_makes(db, start, stop)
    async with loop_lock(_make_lock):
        return await _read_makes(db, start, stop)


async def _make_rows(db, window):
    """Group repeated make/time pairs only. Python retains the exact SAST,
    case folding, first spelling, and count limits, including legacy inputs."""
    match = {**ELIGIBLE, "seeking_cover": True, "$or": [
        {"created_at": window}, {"created_at": None, "submitted_at": window}]}
    cars = db.submissions
    if isinstance(cars, docstore.Collection):
        pool = await cars._conn_pool()
        args = [window["$gte"], window["$lt"], MAKE_LIMIT + 1]
        whole = docstore._read_whole_sql(cars._flags_tbl, args)
        sql = f"""
            WITH candidates AS (
                SELECT seq, doc->>'make_name' COLLATE "C" AS make,
                       coalesce(doc->>'created_at', doc->>'submitted_at') COLLATE "C" AS stamp,
                       ({whole} OR jsonb_typeof(doc->'make_name') NOT IN ('string', 'null')
                         OR jsonb_typeof(doc->'created_at') = 'array'
                         OR jsonb_typeof(doc->'submitted_at') = 'array'
                         OR jsonb_typeof(doc->'seeking_cover') = 'array'
                         OR jsonb_typeof(doc->'retracted') = 'array'
                         OR jsonb_typeof(doc->'status') = 'array') AS unusual
                  FROM {cars._light_tbl}
                 WHERE (doc->'seeking_cover' = 'true'::jsonb OR jsonb_typeof(doc->'seeking_cover') = 'array')
                   AND (doc->'retracted') IS DISTINCT FROM 'true'::jsonb
                   AND ((doc->'status') IS DISTINCT FROM '"draft"'::jsonb OR {cars._nul})
                   AND ({cars._nul} OR jsonb_typeof(doc->'created_at') = 'array'
                        OR jsonb_typeof(doc->'submitted_at') = 'array'
                        OR ((jsonb_typeof(doc->'created_at') = 'string' OR
                            (doc->>'created_at' IS NULL AND jsonb_typeof(doc->'submitted_at') = 'string'))
                            AND coalesce(doc->>'created_at',doc->>'submitted_at') COLLATE "C" >= $1
                            AND coalesce(doc->>'created_at',doc->>'submitted_at') COLLATE "C" < $2))
                 LIMIT $3
            )
            SELECT make, stamp, count(*) AS n, bool_or(unusual) AS unusual
              FROM candidates GROUP BY make, stamp ORDER BY min(seq)"""
        async with docstore._acquire(pool) as conn:
            pairs = await conn.fetch(sql, *args)
        if not any(p["unusual"] for p in pairs):
            return sum(p["n"] for p in pairs), ((p["make"], p["stamp"], p["n"]) for p in pairs)
    rows = await cars.find(match, {"_id": 0, "make_name": 1, "created_at": 1,
                                  "submitted_at": 1}).limit(MAKE_LIMIT + 1).to_list(MAKE_LIMIT + 1)
    return len(rows), ((r.get("make_name"), r.get("created_at") or r.get("submitted_at"), 1) for r in rows)


async def _read_makes(db, start, stop):
    # No tenant data, names of people or individual vehicles enter the cache.
    key = (db, start.date())
    cached = _make_cache.get(key)
    if cached and cached[0] > monotonic():
        return cached[1]
    window = _window(start, stop)
    total, rows = await _make_rows(db, window)
    if total > MAKE_LIMIT:
        # Keep the same bounded lifetime for an unavailable ranking. A burst of
        # sign-ins should not each read the same 50,001 rows.
        _make_cache.clear()
        _make_cache[key] = (monotonic() + 120, None)
        return None
    names, counts = {}, Counter()
    for i, (make, stamp, n) in enumerate(rows):
        if i and i % 512 == 0:
            # A cold leaderboard can cover 50,000 cars on the single API event loop.
            await asyncio.sleep(0)
        at = in_sast(stamp)
        name = " ".join(str(make or "").split())
        if name and at and start <= at < stop:
            folded = name.casefold()
            counts[folded] += n
            names.setdefault(folded, name)
    result = [{"name": names[k], "count": counts[k]} for k in sorted(counts, key=lambda k: (-counts[k], k))[:5]]
    _make_cache.clear()
    _make_cache[key] = (monotonic() + 120, result)
    return result


def _performance(cars, covers, start, stop, include_deals, rolling_start=None):
    days = ((stop - timedelta(microseconds=1)).date() - start.date()).days + 1
    daily = [0] * days
    deals, earlier, waits = [], [], []
    detail_start = min(start, rolling_start) if rolling_start else start
    outcomes = vehicles = count = 0
    for car, listed, at in cars:
        deal = car.get("deal") or {}
        done = deal.get("done")
        if at and start <= at < stop and (done is True or (done is False and not deal.get("auto_expired"))):
            outcomes += 1
            if done is True:
                daily[at.day - 1] += 1
        if include_deals and done is True and at and detail_start <= at < stop:
            target = deals if at >= start else earlier
            target.append({**_identity(car), "deal": {"done": True, "updated_at": at.isoformat(),
                           "buyer": {"kind": (deal.get("buyer") or {}).get("kind")}}})
        if listed and start <= listed < stop:
            vehicles += 1
            times = [t for t in covers[car["id"]] if listed <= t < stop]
            count += len(times)
            if times:
                waits.append((min(times) - listed).total_seconds() / 60)
    result = {"daily": daily, "outcomes": outcomes, "vehicles": vehicles,
              "first_minutes": median(waits) if waits else None, "average": count / vehicles if vehicles else None}
    if include_deals:
        def newest(rows):
            return sorted(rows, key=lambda row: row["deal"]["updated_at"], reverse=True)

        result["deals"] = newest(deals)
        if rolling_start is not None:
            result["earlier_deals"] = newest(earlier)
    return result


def _changes(cover, today, now):
    # Each saved timestamp belongs to that version. A renewal at the same amount is not a change.
    placed = cover_time(cover.get("created_at"))
    updated = cover_time(cover.get("updated_at"))
    history = cover.get("history") or []
    versions = [(cover_time(v.get("at")), v.get("price_zar")) if isinstance(v, dict) else (None, None)
                for v in history] if isinstance(history, list) else []
    versions.append((updated, cover.get("price_zar")))
    first = versions[0][0]
    partial = not placed or not first or (first != placed and first >= today)
    events = {}
    for (earlier, before), (at, after) in zip(versions, versions[1:]):
        if not (at and earlier and placed and updated and placed <= earlier < at <= updated
                and valid_cover_price(before) and valid_cover_price(after)):
            partial = True
        elif today <= at <= now and before != after:
            events[at] = (before, after)
    # Explicit latest change can survive a tail of renewals beyond the retained version history.
    latest, _ = latest_revision(cover)
    if latest and today <= (at := cover_time(latest["at"])) <= now:
        events[at] = (latest["from_zar"], latest["to_zar"])
    return events, partial


async def dashboard_summary(db, scope, now, offset):
    # The caller has already authenticated the dealer and resolved their exact visibility.
    if not scale_store.enabled() or docstore._TX_CONN.get() is not None:
        return await _compute(db, scope, now, offset)
    from services.home_rollups import read
    return await read(db, scope, now, offset)


async def _metric_cars(db, scope, rule, limit, *, owner=False):
    """A bounded, scalar read of the scope's cars that `rule` allows. Recheck both even when SQL only narrowed them.
    The scope's index names the rows and each is unpacked once, before the many fields read from it (#1444).

    The generic projection walks every field of every object. Home knows these
    fields up front and can extract them directly. Fall back to docstore for
    unusual raw records or filters this projection cannot represent.
    """
    fields = {"id", "dealer_id", "dealership_id", "status", "retracted", "created_at",
              "submitted_at", "cover_relisted_at", "feed_days"}
    if owner:
        fields.update(("priced_at", "declined_at", "dealer_offer_zar", "resubmit_in_progress", LIST_UNTIL))
    else:
        fields.update(IDENTITY)
    deal = {"done", "dealer_offer_zar"} if owner else {"done", "sold_at", "purchased_at", "updated_at", "auto_expired"}
    projection = {**dict.fromkeys(fields, 1), **dict.fromkeys(("deal." + k for k in deal), 1), "_id": 0}
    cars = db.submissions
    match = {"$and": [scope, rule]}

    async def ordinary():
        return await cars.find(match, projection if owner else CAR_FIELDS).limit(limit).to_list(limit)

    if not isinstance(cars, docstore.Collection) or not docstore._filter_paths(match) <= set(projection):
        return await ordinary()
    pool = await cars._conn_pool()
    w = cars._where()
    mine, where = w.filter(scope), w.filter(rule)
    whole = docstore._read_whole_sql(cars._flags_tbl, w.args)
    # Only fixed source field names enter this expression. Preserve the
    # distinction between a cleared dealer offer and a missing one.
    # Fixed-order scalars avoid repeating every field name in thousands of rows.
    keys = sorted(fields)
    cols = [f"doc->'{k}'" for k in keys]
    nested = [f"'{k}', doc->'deal'->'{k}'" for k in sorted(deal)]
    if owner:
        cols.append("(doc->'deal' ? 'dealer_offer_zar')")
        keys.append("offer_set")
    else:
        nested.append("'buyer', json_build_object('kind', doc #> '{deal,buyer,kind}')")
    keys.append("deal")
    cols.append(f"CASE WHEN doc ? 'deal' THEN json_strip_nulls(json_build_object({','.join(nested)})) END")
    sql = f"""SELECT CASE WHEN {whole} THEN NULL ELSE
                     json_build_array({','.join(cols)})::text END AS item
                FROM (SELECT raw{', raw_only' if cars._flags_tbl else ''}, doc || '{{}}'::jsonb AS doc FROM {cars._light_tbl}
                       WHERE {mine or 'true'} OFFSET 0) mine WHERE {where or 'true'} LIMIT {w.arg(limit)}"""
    async with docstore._acquire(pool) as conn:
        rows = await conn.fetch(sql, *w.args)
    exact = docstore._for_recheck(match)
    out = []
    for i, row in enumerate(rows):
        if row["item"] is None:
            return await ordinary()
        if i and i % 512 == 0:
            await asyncio.sleep(0)
        car = {k: v for k, v in zip(keys, json.loads(row["item"]), strict=True) if v is not None}
        if car.pop("offer_set", False):
            car["deal"].setdefault("dealer_offer_zar", None)
        if docstore._match(car, exact):
            out.append(car)
    if len(rows) == limit and len(out) < limit:
        return await ordinary()
    return out


async def owner_totals(db, scope, now):
    """Count the entire scoped open set independently of Home's detail preview: the counts, the cars of the preview and
    the cover totals of every car counted."""
    # My Valuations lists every car until it archives, with an outcome or without.
    rule = {"$and": [listed_now(), {"retracted": {"$ne": True}, "deal.done": {"$in": [None, True, False]}}]}
    candidates = await _metric_cars(db, scope, rule, CAR_LIMIT + 1, owner=True)
    if len(candidates) > CAR_LIMIT:
        return None
    listed = [car for car in candidates if car.get("id") and compute_bucket(car) not in ("archived", "retracted")]
    cars = [car for car in listed if (car.get("deal") or {}).get("done") is None]
    amounts = await _dashboard_cover_totals([car["id"] for car in cars]) if cars else {}
    if amounts is None:
        return None
    result = dict(mine=len(cars), listed=len(listed), open=0, calls=0, hasCover=0, mineDue=0, waiting=0, gaps=0, gapTotal=0, oldest=0)
    picks = {"gaps": [], "waiting": [], "mineDue": []}
    day = timedelta(days=1)
    for i, car in enumerate(cars):
        if i and i % 512 == 0:
            await asyncio.sleep(0)
        sid = car["id"]
        total, opened, top = amounts.get(sid, (0, 0, None))
        if opened:
            result["hasCover"] += 1
            result["calls"] += car.get("status") == "priced"
            offer = (car.get("deal") or {}).get("dealer_offer_zar", car.get("dealer_offer_zar"))
            if type(offer) in (int, float) and type(top) in (int, float) and offer > top > 0:
                picks["gaps"].append((top - offer, sid))
                result["gapTotal"] += offer - top
        if car.get("resubmit_in_progress") or (car.get("status") or "pending") not in ("pending", "priced"):
            continue
        start = _listed(car)
        fed = _fed(car, start)
        if not fed or (deadline := fed + timedelta(days=feed_days(car))) <= now:
            continue
        result["open"] += 1  # still open for covers
        if deadline <= now + day:
            picks["mineDue"].append((deadline, sid))
        if not total and start and start <= now - day:
            picks["waiting"].append((start, sid))
            result["oldest"] = max(result["oldest"], int((now - start).total_seconds() * 1000))
    result["needsCover"] = result["mine"] - result["hasCover"]
    # The first screen and the most urgent follow-ups each have a bounded preview.
    ids = [car["id"] for car in sorted(cars, key=lambda c: str(c.get("created_at") or ""), reverse=True)[:40]]
    for key, items in picks.items():
        result[key] = len(items)
        ids.extend(sid for _, sid in sorted(items)[:25])
    return result, list(dict.fromkeys(ids)), amounts


async def _scope_offers(db, ids, remaining, *, updated=None):
    """Match only the authorised cars. A subquery lets PostgreSQL hash the ID set
    instead of comparing every offer against thousands of strings. Preserve the
    insertion order for capped revision details and the lossless legacy reader.
    """
    offers = db.cover_offers
    match = {"submission_id": {"$in": ids}}
    if updated:
        match["updated_at"] = updated
    projection = {**PROJECTION, "submission_id": 1} if updated else {"_id": 0, "submission_id": 1, "created_at": 1}

    async def ordinary():
        return await offers.find(match, projection).limit(remaining + 1).to_list(remaining + 1)

    if not isinstance(offers, docstore.Collection) or not all(isinstance(i, str) and "\x00" not in i for i in ids):
        return await ordinary()
    pool = await offers._conn_pool()
    args = [ids, remaining + 1]
    extra = ""
    if updated:
        args.extend((updated["$gte"], updated["$lt"]))
        extra = f"""AND (jsonb_typeof(doc->'updated_at') = 'array' OR
                      (jsonb_typeof(doc->'updated_at') = 'string' AND
                       ({docstore.NUL_ROWS} OR
                        (doc->>'updated_at' COLLATE "C" >= $3 AND doc->>'updated_at' COLLATE "C" < $4))))"""
        data = docstore._read_col(projection, match, None, args, offers._flags_tbl)
    else:
        data = "CASE WHEN jsonb_typeof(doc->'created_at') = 'string' THEN doc->>'created_at' END AS stamp"
    sql = f"""
        SELECT doc->>'submission_id' AS sid,
               (jsonb_typeof(doc->'submission_id') <> 'string' OR {docstore.NUL_ROWS}) AS unusual, {data}
          FROM {offers._tbl}
         WHERE ((doc->>'submission_id' COLLATE "C" IN (SELECT unnest($1::text[]))
                 AND jsonb_typeof(doc->'submission_id') = 'string')
                OR (jsonb_typeof(doc->'submission_id') = 'array' AND (doc->'submission_id') ?| $1))
           {extra}
         ORDER BY seq + 0 LIMIT $2"""
    async with docstore._acquire(pool) as conn:
        rows = await conn.fetch(sql, *args)
    allowed = set(ids)
    if any(row["unusual"] or row["sid"] not in allowed for row in rows):
        return await ordinary()
    if not updated:
        return [{"submission_id": r["sid"], "created_at": r["stamp"]} for r in rows]
    out = []
    check = docstore._for_recheck(match)
    for i, row in enumerate(rows):
        if i and i % 128 == 0:
            await asyncio.sleep(0)
        doc = docstore._load(row["raw"])
        if not docstore._match(doc, check):
            return await ordinary()
        out.append(docstore._project(doc, projection))
    return out


async def _compute(db, scope, now, offset, *, expanded=False):
    car_limit = CAR_LIMIT
    offer_limit = 50000 if expanded else COVER_LIMIT
    selected, prior = _periods(now, offset)
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    # On 1 March a 30-day window can reach January. Reuse the same scoped read.
    rolling_start = None if offset else today - timedelta(days=29)
    window = _window(min(prior[0], rolling_start or prior[0]), selected[1])
    candidates = [{field: window} for field in DATES]
    # The follow-up always means today, even with a historical month selected.
    earliest = today - timedelta(days=MAX_FEED_DAYS)
    candidates.append({"cover_relisted_at": _window(earliest, now)})
    if prior[0] > earliest or offset:
        candidates.extend({field: _window(earliest, now)} for field in DATES[:2])

    async def read_cars():
        return await _metric_cars(db, scope, {**ELIGIBLE, "$or": candidates}, car_limit + 1)

    cars, makes = await read_pair(db, read_cars, lambda: _makes(db, today.replace(day=1), now + timedelta(microseconds=1)))
    cars = [car for car in cars if car.get("id")]
    result = {"day": today.date().isoformat(), "month": selected[0].strftime("%Y-%m"), "makes": makes}
    if len(cars) > car_limit:
        return {**result, "partial": True}
    # Decode each date once for both periods. The rest of last month after its comparison
    # cut-off contributes no placements, but relisted cars can still have changes today.
    dated = []
    for i, car in enumerate(cars):
        if i and i % 512 == 0:
            await asyncio.sleep(0)
        dated.append((car, _listed(car), _outcome_at(car)))
    by_id = {car["id"]: car for car in cars}
    ids = [car["id"] for car, at, _ in dated if at and (prior[0] <= at < prior[1] or selected[0] <= at < selected[1])]
    placements = defaultdict(list)

    async def read_placements():
        remaining = offer_limit
        # Bound the size of each IN predicate and keep the guard across the entire scope.
        for pos in range(0, len(ids), 5000):
            rows = await _scope_offers(db, ids[pos:pos + 5000], remaining)
            remaining -= len(rows)
            if remaining < 0:
                return False
            for i, row in enumerate(rows):
                if i and i % 512 == 0:
                    await asyncio.sleep(0)
                if at := cover_time(row.get("created_at")):
                    placements[row["submission_id"]].append(at)
        return True

    revisions, incomplete = [], False
    recent = [car["id"] for car, listed, _ in dated if (at := _fed(car, listed))
              and today - timedelta(days=feed_days(car)) <= at <= now]

    async def read_revisions():
        nonlocal incomplete
        remaining = COVER_LIMIT
        for pos in range(0, len(recent), 5000):
            rows = await _scope_offers(db, recent[pos:pos + 5000], remaining, updated=_window(today, now))
            for i, row in enumerate(rows[:remaining]):
                if i and i % 128 == 0:
                    await asyncio.sleep(0)  # each revision can contain up to 50 versions
                updated = cover_time(row.get("updated_at"))
                if not updated or not today <= updated <= now:
                    continue
                events, uncertain = _changes(row, today, now)
                incomplete |= uncertain
                for at, (before, after) in events.items():
                    revisions.append({**_identity(by_id[row["submission_id"]]), "at": at.isoformat(),
                                      "before": before, "after": after})
            remaining -= len(rows)
            if remaining < 0:
                incomplete = True
                break

    complete, _ = await read_pair(db, read_placements, read_revisions)
    if not complete:
        return {**result, "partial": True}
    return {**result, "partial": False, "revisions_partial": incomplete,
            "revisions": sorted(revisions, key=lambda r: r["at"], reverse=True),
            "current": _performance(dated, placements, *selected, True, rolling_start),
            "previous": _performance(dated, placements, *prior, False)}
