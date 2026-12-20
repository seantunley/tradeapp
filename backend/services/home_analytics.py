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
from core.config import MAX_FEED_DAYS
from core.cover_activity import PROJECTION
from core.cover_versions import cover_time, latest_revision, valid_cover_price
from core.deals import _dashboard_cover_totals, compute_bucket, feed_days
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
_overlap: RunVar[asyncio.Lock] = RunVar("home-read-overlap")


def _lock(slot):
    try:
        return slot.get()
    except LookupError:
        lock = asyncio.Lock()
        slot.set(lock)
        return lock


async def home_reads(db, first, second):
    """Overlap two independent Home reads only with warm capacity. Never queue for the extra slot.

    One additional read at most across Home and the activity feed per event loop. A transaction
    owns one connection, so the two queries must always run sequentially there.
    """
    lock = _lock(_overlap)
    if docstore._TX_CONN.get() is not None:
        return await first(), await second()
    pool = await db.client._pool.get()
    if lock.locked() or pool.get_idle_size() < 2:
        return await first(), await second()
    async with lock:
        other = asyncio.create_task(second())
        try:
            return await first(), await other
        finally:
            # Drain the other read if its sibling fails or the caller disconnects.
            if not other.done():
                other.cancel()
            await asyncio.gather(other, return_exceptions=True)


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
    async with _lock(_make_lock):
        return await _read_makes(db, start, stop)


async def _read_makes(db, start, stop):
    # No tenant data, names of people or individual vehicles enter the cache.
    key = (db, start.date())
    cached = _make_cache.get(key)
    if cached and cached[0] > monotonic():
        return cached[1]
    window = _window(start, stop)
    rows = await db.submissions.find({**ELIGIBLE, "seeking_cover": True, "$or": [
        {"created_at": window}, {"created_at": None, "submitted_at": window}]},
        {"_id": 0, "make_name": 1, "created_at": 1, "submitted_at": 1}).limit(MAKE_LIMIT + 1).to_list(MAKE_LIMIT + 1)
    if len(rows) > MAKE_LIMIT:
        # Keep the same bounded lifetime for an unavailable ranking. A burst of
        # sign-ins should not each read the same 50,001 rows.
        _make_cache.clear()
        _make_cache[key] = (monotonic() + 120, None)
        return None
    names, counts = {}, Counter()
    for i, row in enumerate(rows):
        if i and i % 512 == 0:
            # A cold leaderboard can cover 50,000 cars on the single API event loop.
            await asyncio.sleep(0)
        at = _listed(row)
        name = " ".join(str(row.get("make_name") or "").split())
        if name and at and start <= at < stop:
            folded = name.casefold()
            counts[folded] += 1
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


async def _metric_cars(db, match, limit, *, owner=False):
    """A bounded, scalar read. Recheck the exact scope even when SQL only narrowed it.

    The generic projection walks every field of every object. Home knows these
    fields up front and can extract them directly. Fall back to docstore for
    unusual raw records or filters this projection cannot represent.
    """
    fields = {"id", "dealer_id", "dealership_id", "status", "retracted", "created_at",
              "submitted_at", "cover_relisted_at", "feed_days"}
    if owner:
        fields.update(("priced_at", "declined_at", "dealer_offer_zar", "resubmit_in_progress"))
    else:
        fields.update(IDENTITY)
    deal = {"done", "dealer_offer_zar"} if owner else {"done", "sold_at", "purchased_at", "updated_at", "auto_expired"}
    projection = {**dict.fromkeys(fields, 1), **dict.fromkeys(("deal." + k for k in deal), 1), "_id": 0}
    cars = db.submissions

    async def ordinary():
        return await cars.find(match, projection if owner else CAR_FIELDS).limit(limit).to_list(limit)

    if not isinstance(cars, docstore.Collection) or not docstore._filter_paths(match) <= set(projection):
        return await ordinary()
    pool = await cars._conn_pool()
    w = cars._where()
    where = w.filter(match)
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
                FROM {cars._tbl} WHERE {where or 'true'} LIMIT {w.arg(limit)}"""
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
    """Count the entire scoped open set independently of Home's detail preview."""
    match = {"$and": [scope, {"retracted": {"$ne": True}, "deal.done": None}]}
    candidates = await _metric_cars(db, match, CAR_LIMIT + 1, owner=True)
    if len(candidates) > CAR_LIMIT:
        return None
    cars = [car for car in candidates if car.get("id") and compute_bucket(car) not in ("archived", "retracted")]
    amounts = await _dashboard_cover_totals([car["id"] for car in cars]) if cars else {}
    if amounts is None:
        return None
    result = dict(mine=len(cars), calls=0, hasCover=0, mineDue=0, waiting=0, gaps=0, gapTotal=0, oldest=0)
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
    return result, list(dict.fromkeys(ids))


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
        return await _metric_cars(db, {"$and": [scope, ELIGIBLE, {"$or": candidates}]}, car_limit + 1)

    cars, makes = await home_reads(db, read_cars, lambda: _makes(db, today.replace(day=1), now + timedelta(microseconds=1)))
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
    remaining = offer_limit
    # Bound the size of each IN predicate and keep the guard across the entire scope.
    for pos in range(0, len(ids), 5000):
        rows = await db.cover_offers.find({"submission_id": {"$in": ids[pos:pos + 5000]}},
            {"_id": 0, "submission_id": 1, "created_at": 1}).limit(remaining + 1).to_list(remaining + 1)
        remaining -= len(rows)
        if remaining < 0:
            return {**result, "partial": True}
        for i, row in enumerate(rows):
            if i and i % 512 == 0:
                await asyncio.sleep(0)
            if at := cover_time(row.get("created_at")):
                placements[row["submission_id"]].append(at)

    revisions, incomplete = [], False
    recent = [car["id"] for car, listed, _ in dated if (at := _fed(car, listed))
              and today - timedelta(days=feed_days(car)) <= at <= now]
    remaining = COVER_LIMIT
    for pos in range(0, len(recent), 5000):
        rows = await db.cover_offers.find({"submission_id": {"$in": recent[pos:pos + 5000]}, "updated_at": _window(today, now)},
            {**PROJECTION, "submission_id": 1}).limit(remaining + 1).to_list(remaining + 1)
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
    return {**result, "partial": False, "revisions_partial": incomplete,
            "revisions": sorted(revisions, key=lambda r: r["at"], reverse=True),
            "current": _performance(dated, placements, *selected, True, rolling_start),
            "previous": _performance(dated, placements, *prior, False)}
