"""Compact Home reads. Only aggregate make counts are ever shared across dealerships."""
from collections import Counter, defaultdict
from datetime import timedelta
from statistics import median
from time import monotonic

from core.config import MAX_FEED_DAYS
from core.cover_activity import PROJECTION
from core.cover_versions import cover_time, latest_revision, valid_cover_price
from core.deals import feed_days
from core.sast import in_sast
from core.util import month_bounds

IDENTITY = ("id", "reference", "year", "year_registered", "year_of_production", "make_name", "model_name", "derivative_name")
DATES = ("created_at", "submitted_at", "deal.sold_at", "deal.purchased_at", "deal.updated_at")
CAR_FIELDS = {"_id": 0, **dict.fromkeys((*IDENTITY, *DATES, "deal.done", "deal.buyer.kind", "deal.auto_expired", "feed_days",
                                               "cover_relisted_at"), 1)}
ELIGIBLE = {"retracted": {"$ne": True}, "status": {"$ne": "draft"}}
CAR_LIMIT = 5000
COVER_LIMIT = 25000
MAKE_LIMIT = 50000
_make_cache = {}


def _window(start, stop):
    # Stored ISO strings may have offsets. Narrow by date in SQL, then compare actual instants.
    return {"$gte": (start - timedelta(days=2)).date().isoformat(),
            "$lt": (stop + timedelta(days=2)).date().isoformat()}


def _listed(car):
    return in_sast(car.get("created_at") or car.get("submitted_at"))


def _fed(car):
    """When the car's time in the live feed began: its relist, else its loading (core.deals.feed_until)."""
    return in_sast(cover_time(car.get("cover_relisted_at"))) or _listed(car)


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
    # No tenant data, names of people or individual vehicles enter the cache.
    key = start.date()
    cached = _make_cache.get(key)
    if cached and cached[0] > monotonic():
        return cached[1]
    window = _window(start, stop)
    rows = await db.submissions.find({**ELIGIBLE, "seeking_cover": True, "$or": [
        {"created_at": window}, {"created_at": None, "submitted_at": window}]},
        {"_id": 0, "make_name": 1, "created_at": 1, "submitted_at": 1}).limit(MAKE_LIMIT + 1).to_list(MAKE_LIMIT + 1)
    if len(rows) > MAKE_LIMIT:
        return None  # A partial leaderboard can give the wrong ranking.
    names, counts = {}, Counter()
    for row in rows:
        at = _listed(row)
        name = " ".join(str(row.get("make_name") or "").split())
        if name and at and start <= at < stop:
            counts[name.casefold()] += 1
            names.setdefault(name.casefold(), name)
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
    for car in cars:
        deal = car.get("deal") or {}
        done = deal.get("done")
        sale = deal.get("sold_at") or deal.get("purchased_at") if done is True else None
        at = in_sast(sale or deal.get("updated_at"))
        if at and start <= at < stop and (done is True or (done is False and not deal.get("auto_expired"))):
            outcomes += 1
            if done is True:
                daily[at.day - 1] += 1
        if include_deals and done is True and at and detail_start <= at < stop:
            target = deals if at >= start else earlier
            target.append({**_identity(car), "deal": {"done": True, "updated_at": at.isoformat(),
                           "buyer": {"kind": (deal.get("buyer") or {}).get("kind")}}})
        listed = _listed(car)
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
    cars = await db.submissions.find({"$and": [scope, ELIGIBLE, {"$or": candidates}]},
                                     CAR_FIELDS).limit(CAR_LIMIT + 1).to_list(CAR_LIMIT + 1)
    cars = [car for car in cars if car.get("id")]
    result = {"day": today.date().isoformat(), "month": selected[0].strftime("%Y-%m"),
              "makes": await _makes(db, today.replace(day=1), now + timedelta(microseconds=1))}
    if len(cars) > CAR_LIMIT:
        return {**result, "partial": True}
    by_id = {car["id"]: car for car in cars}
    ids = [key for key, car in by_id.items() if (at := _listed(car)) and prior[0] <= at < selected[1]]
    placements = defaultdict(list)
    if ids:
        rows = await db.cover_offers.find({"submission_id": {"$in": ids}},
            {"_id": 0, "submission_id": 1, "created_at": 1}).limit(COVER_LIMIT + 1).to_list(COVER_LIMIT + 1)
        if len(rows) > COVER_LIMIT:
            return {**result, "partial": True}
        for row in rows:
            if at := cover_time(row.get("created_at")):
                placements[row["submission_id"]].append(at)

    revisions, incomplete = [], False
    recent = [key for key, car in by_id.items() if (at := _fed(car)) and today - timedelta(days=feed_days(car)) <= at <= now]
    if recent:
        rows = await db.cover_offers.find({"submission_id": {"$in": recent}, "updated_at": _window(today, now)},
            {**PROJECTION, "submission_id": 1}).limit(COVER_LIMIT + 1).to_list(COVER_LIMIT + 1)
        incomplete = len(rows) > COVER_LIMIT
        for row in rows[:COVER_LIMIT]:
            updated = cover_time(row.get("updated_at"))
            if not updated or not today <= updated <= now:
                continue
            events, uncertain = _changes(row, today, now)
            incomplete |= uncertain
            for at, (before, after) in events.items():
                revisions.append({**_identity(by_id[row["submission_id"]]), "at": at.isoformat(),
                                  "before": before, "after": after})
    return {**result, "partial": False, "revisions_partial": incomplete,
            "revisions": sorted(revisions, key=lambda r: r["at"], reverse=True),
            "current": _performance(cars, placements, *selected, True, rolling_start),
            "previous": _performance(cars, placements, *prior, False)}
