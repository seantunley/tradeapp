"""Vehicle market database (#345): the adverts live listings read, kept once per advert, so prices and time on sale
can be followed per make, model and year.

- Its own switch: MARKET_LISTINGS_STORE, off unless set, and never on while live listings are off (`storing()`).
  Keeping the sites' data needs its own permission, separate from reading them on demand.
- One record per advert in `market_listings`, keyed (source, listing_id): the site's own advert id, from the advert
  link live_listings has already validated. unique_indexes enforces one record per advert.
- Each advert is written in its own transaction under a lock on that advert: read, merge, write. Concurrent reads of
  one advert queue; an observation older than the record's last_seen_at is ignored, so a newer one is never
  overwritten; a failure or cancellation rolls that advert back whole.
- `price_history` / `mileage_history` get an entry only when the value changes, capped at HISTORY_MAX entries;
  `submission_ids` keeps the last SUBMISSIONS_MAX cars.
- Only what trends need: vehicle facts, the area, and the advert link. No seller, no photo, no advert notes (POPIA).
- `last_seen_at` is the last successful observation. `gone` is set only when a complete, successful read of the
  advert's own search no longer shows it and it hasn't been seen for GONE_AFTER_DAYS. An advert nobody is searching for
  is "unobserved" (its last_seen_at says since when), never "gone".
- `fingerprint` links the same car advertised on two sites as "probably the same vehicle"; the adverts stay separate.
- Retention: records unseen for RETAIN_DAYS are deleted by the job, in batches, whatever the storage switch says.

Stored on fresh site reads only (live_listings hands them over through `on_fresh_read`; cache hits
store nothing), in the background and bounded, so storage never slows or breaks the answer the dealer sees. The
car's own dealership opening live listings for a car open for cover saves its search in `market_searches`; the
re-check job re-runs those searches while the car stays open, a bounded page at a time.
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
import uuid
from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlsplit

import docstore
from core import economy, ops_jobs
from core.db import db
from core.deals import deal_open
from services import live_listings as ll
from services import live_listings_net as net

logger = logging.getLogger(__name__)

COLL = "market_listings"
SEARCHES = "market_searches"
JOB = "market_listings_recheck"
JOB_USER = "market-recheck"     # the job's own live-listings search budget (live_listings_net.USER_SEARCHES)
GONE_AFTER_DAYS = 14
RETAIN_DAYS = 730               # records not seen for this long are deleted (owner to confirm, #345)
RECHECK_EVERY_S = 24 * 3600     # daily; in economy mode still daily, on a shared wake-up (core.economy.interval)
SEARCHES_PER_PASS = 18          # site searches per pass, one at a time; inside the job's 20 fresh searches per 10 min
EXAMINE_PER_PASS = 100          # saved searches looked at per pass (closed cars' are dropped as they are met)
PAGE = 25
DELETE_BATCH = 500              # expired records deleted per pass
MAX_PENDING = 2                 # background stores at once (each holds one connection while it writes)
STORE_DEADLINE_S = 60
HISTORY_MAX = 50
SUBMISSIONS_MAX = 20
MILEAGE_BAND_KM = 20_000
# The site's advert id: the last part of the advert link's path.
_ID = {"autotrader": r"\d{1,15}", "webuycars": r"[A-Za-z0-9]{1,20}", "carscoza": r"\d{1,15}"}
# What a record keeps from a listing: no seller (it can name a private person), photo or free-text note.
_KEEP = ("url", "year", "variant", "price", "mileage_km", "colour", "location", "transmission", "fuel", "body")
_HISTORY = (("price", "price_history"), ("mileage_km", "mileage_history"))
_SUB_FIELDS = {"_id": 0, "id": 1, "status": 1, "created_at": 1, "submitted_at": 1, "priced_at": 1, "retracted": 1,
               "deal": 1, "resubmit_in_progress": 1}
_pending: set = set()
stats: Counter = Counter()      # stored / skipped / failed / cancelled background stores, since start-up


def storing() -> bool:
    """Keep listings only when both switches are on: reading the sites (live_listings.enabled) and keeping them."""
    flag = os.environ.get("MARKET_LISTINGS_STORE", "").strip().lower() in ("1", "true", "yes")
    return flag and ll.enabled()


def _ts(when: Optional[datetime] = None) -> str:
    """A UTC time in one fixed format, so stored times compare correctly as strings."""
    return (when or datetime.now(timezone.utc)).astimezone(timezone.utc).isoformat(timespec="microseconds")


def listing_id(source: str, url) -> Optional[str]:
    """The site's advert id from an approved advert link, else None (such a listing isn't stored):
    AutoTrader /car-for-sale/<make>/<model>/<variant>/28870698, WeBuyCars /car-for-sale/<Make>/<Model>/376E14412,
    Cars.co.za /for-sale/used/<title>/11372294/."""
    safe = net.safe_url(url, source, "page")
    if not safe:
        return None
    last = urlsplit(safe).path.rstrip("/").rsplit("/", 1)[-1]
    return last if re.fullmatch(_ID[source], last) else None


def fingerprint(make: str, model: str, x: dict) -> Optional[str]:
    """"Probably the same vehicle": make, model, year, mileage band, colour and area. None without a year and a
    mileage, which would link unrelated cars."""
    # ponytail: exact match on these; a car near a band edge, or an area named differently by two sites (AutoTrader
    # gives the dealer's town and no colour, WeBuyCars the province), won't link. Fuzzy matching if trends need it.
    if not x.get("year") or x.get("mileage_km") is None:
        return None
    parts = (make, model, x["year"], x["mileage_km"] // MILEAGE_BAND_KM, x.get("colour") or "", x.get("location") or "")
    return "|".join(str(p).strip().lower() for p in parts)


def search_key(source: str, make: str, model: str, c: "ll.Criteria") -> str:
    return "|".join(str(v).lower() for v in (source, make, model, *c.wire()))


def _fields(c: "ll.Criteria") -> dict:
    """The criteria as kept: never the rating, which is one person's choice (#1604). Everything here is read at the
    default."""
    return {k: v for k, v in c._asdict().items() if k != "rating"}


def _append(history, field: str, value, at: str) -> list:
    history = list(history or [])
    if value is not None and (not history or history[-1].get(field) != value):
        history.append({"at": at, field: value})
    return history[-HISTORY_MAX:]


def _merged(cur: Optional[dict], x: dict, make: str, model: str, c: "ll.Criteria", key: str, at: str,
            submission_id: Optional[str]) -> dict:
    """The advert's record after this observation (cur: the record so far, or None)."""
    cur = cur or {}
    search = {"make": make, "model": model, **_fields(c)}
    was = cur.get("search") or {}
    if (was and all(was.get(k) == search[k] for k in ("make", "model", "fuel", "transmission"))
            and c.year_from <= was["year_from"] and was["year_to"] <= c.year_to):
        search, key = was, cur["search_key"]  # a wider look at the years around (#1603): its own search still vouches for it
    subs = [s for s in cur.get("submission_ids") or [] if s != submission_id] + ([submission_id] if submission_id else [])
    return {**{k: x.get(k) for k in _KEEP}, "make": make, "model": model, "fingerprint": fingerprint(make, model, x),
            "search": search, "search_key": key,
            "id": cur.get("id") or str(uuid.uuid4()), "first_seen_at": cur.get("first_seen_at") or at,
            "last_seen_at": at, "status": "active", "submission_ids": subs[-SUBMISSIONS_MAX:],
            **{history: _append(cur.get(history), field, x.get(field), at) for field, history in _HISTORY}}


async def store(source: str, make: str, model: str, c: "ll.Criteria", listings: list[dict],
                submission_id: Optional[str] = None, now: Optional[datetime] = None, complete: bool = False) -> int:
    """Record one successful read of a search. Each advert is merged in its own transaction (see the module notes).
    `now`: when the site was read (live_listings passes its fetch time). `complete`: live_listings has proof the read
    covered all the site's results (its own total, all read and parsed, none another vehicle), so an advert of this
    search missing from it really wasn't there: if also unseen for GONE_AFTER_DAYS, it is marked gone. Returns how
    many adverts were in the read."""
    at_time = now or datetime.now(timezone.utc)
    at, key = _ts(at_time), search_key(source, make, model, c)
    await docstore.prepare(db, [COLL])
    seen = []
    for x in listings[:ll.MAX_ROWS]:
        lid = listing_id(source, x.get("url"))
        if not lid or lid in seen:
            continue
        seen.append(lid)
        async with docstore.transaction(db):
            await docstore.lock(f"market_listing:{source}:{lid}")
            cur = await db[COLL].find_one({"source": source, "listing_id": lid}, {"_id": 0})
            if cur and (cur.get("last_seen_at") or "") > at:
                continue  # an older observation, arriving late: the record already says more
            doc = _merged(cur, x, make, model, c, key, at, submission_id)
            if cur:
                await db[COLL].update_one({"source": source, "listing_id": lid}, {"$set": doc})
            else:
                await db[COLL].insert_one({"source": source, "listing_id": lid, **doc})
    if complete:
        await db[COLL].update_many(
            {"search_key": key, "status": "active", "listing_id": {"$nin": seen},
             "last_seen_at": {"$lt": _ts(at_time - timedelta(days=GONE_AFTER_DAYS))}},
            {"$set": {"status": "gone"}})
    return len(seen)


async def _store_logged(*args, **kw) -> None:
    try:
        await asyncio.wait_for(store(*args, **kw), STORE_DEADLINE_S)
        stats["stored"] += 1
    except Exception:  # cancellation (shutdown) is not caught here: shutdown() counts it
        stats["failed"] += 1
        logger.exception("Market listings: a %s read was not stored", args[0])


def store_soon(source: str, make: str, model: str, c: "ll.Criteria", listings: list[dict],
               submission_id: Optional[str] = None, complete: bool = False,
               observed_at: Optional[float] = None) -> None:
    """Store a fresh read in the background (live_listings.on_fresh_read). `observed_at`: when the site answered (epoch
    seconds), recorded as the observation's time however late the store runs. Never raises; when MAX_PENDING stores
    are already running the read is skipped, not queued, so storage can't pile up behind slow writes."""
    if not storing() or c.rating != ll.DEFAULT_RATING:
        return  # a read at someone's own rating (#1604) isn't the market as we follow it
    if len(_pending) >= MAX_PENDING:
        stats["skipped"] += 1
        logger.warning("Market listings: storage is behind, a %s read was not stored", source)
        return
    now = datetime.fromtimestamp(observed_at, timezone.utc) if observed_at else None
    task = asyncio.ensure_future(_store_logged(source, make, model, c, listings, submission_id, now=now,
                                               complete=complete))
    _pending.add(task)
    task.add_done_callback(_pending.discard)


async def drain() -> None:
    """Wait for the background stores under way."""
    await asyncio.gather(*list(_pending), return_exceptions=True)


async def shutdown() -> None:
    """At server shutdown: cancel the stores under way and wait for them (each advert rolls back whole)."""
    tasks = list(_pending)
    for task in tasks:
        task.cancel()
    await drain()
    stats["cancelled"] += sum(1 for t in tasks if t.cancelled())  # also those cancelled before they started
    if stats:
        logger.info("Market listings stores since start-up: %s", dict(stats))


async def remember_search(submission_id: str, source: str, make: str, model: str, c: "ll.Criteria",
                          derivative: str = "") -> None:
    """The search the car's own dealership ran for it while it is open for cover, so the re-check job can run it
    again (with the site's own make and model names, as the app chose them)."""
    await db[SEARCHES].update_one(
        {"id": f"{submission_id}:{source}"},
        {"$set": {"submission_id": submission_id, "source": source, "make": make, "model": model,
                  "criteria": _fields(c), "derivative": derivative[:120], "opened_at": _ts()},
         "$setOnInsert": {"created_at": _ts(), "checked_at": ""}},  # "" sorts first: a new search is checked soonest
        upsert=True)
    if os.getenv("MARKET_LOCAL_READS") == "1":
        from services import market_snapshots
        await market_snapshots.note_activity()


def _retain_cutoff(now: Optional[datetime] = None) -> str:
    return _ts((now or datetime.now(timezone.utc)) - timedelta(days=RETAIN_DAYS))


async def _expired_ids(cutoff: str) -> list[str]:
    old = await db[COLL].find({"last_seen_at": {"$lt": cutoff}}, {"_id": 0, "id": 1},
                              limit=DELETE_BATCH).to_list(DELETE_BATCH)
    return [r["id"] for r in old]


async def _delete_expired(ids: list[str], cutoff: str) -> int:
    # The cutoff again: a record seen again between the selection and this delete is kept.
    return (await db[COLL].delete_many({"id": {"$in": ids}, "last_seen_at": {"$lt": cutoff}})).deleted_count


async def expire_old(now: Optional[datetime] = None) -> int:
    """Retention: delete records not seen for RETAIN_DAYS, at most DELETE_BATCH per pass. Runs whatever the storage
    switch says, so data kept while storing was on still ages out after it is switched off."""
    cutoff = _retain_cutoff(now)
    ids = await _expired_ids(cutoff)
    return await _delete_expired(ids, cutoff) if ids else 0


async def recheck_pass(now: Optional[datetime] = None) -> dict:
    """One bounded pass: saved searches, least recently checked first, a page at a time. A closed car's search
    is dropped; an open car's is run through live_listings.search, with its cache, failed-search
    pause, budgets and per-site limits. `checked_at` records each attempt; `observed_at` the time the site was actually
    read for the last successful answer (a cached answer's own fetch time, never moved back); `last_result` whether
    this attempt read the site ("fresh"), was answered from the cache ("cached"), or neither (its status). Then the
    stores are awaited. Nothing at all while storing() is off."""
    if not storing():
        return {"searched": 0, "dropped": 0}
    from services import market_snapshots
    local = market_snapshots.enabled()
    started = now or datetime.now(timezone.utc)
    query = {"checked_at": {"$lt": _ts(started)}}
    if local:
        # Slot timestamps avoid losing a whole cycle to millisecond scheduling jitter.
        query = {"checked_at": {"$lte": _ts(started - timedelta(seconds=market_snapshots.REFRESH_INTERVAL))},
                 "opened_at": {"$gt": _ts(started - timedelta(seconds=market_snapshots.RECENT_SECONDS))}}
    limit = market_snapshots.PASS_LIMIT if local else SEARCHES_PER_PASS
    attempted = set()
    searched = dropped = examined = 0
    while searched < limit and examined < EXAMINE_PER_PASS:
        page = await db[SEARCHES].find(query, {"_id": 0}, sort=[("checked_at", 1)],
                                       limit=PAGE).to_list(PAGE)
        if not page:
            break
        for r in page:
            if searched >= limit or examined >= EXAMINE_PER_PASS:
                break
            examined += 1
            sub = await db.submissions.find_one({"id": r.get("submission_id")}, _SUB_FIELDS)
            if not deal_open(sub):
                await db[SEARCHES].delete_one({"id": r["id"]})
                dropped += 1
                continue
            c = ll.Criteria(**r["criteria"])
            if local:
                # Only recheck authorised open-car criteria. Skip the local read path so
                # an older observation cannot suppress the job intended to refresh it.
                from services import market_queue
                key = search_key(r["source"], r["make"], r["model"], c)
                if key in attempted:
                    await db[SEARCHES].update_one({"id": r["id"]}, {"$set": {"checked_at": _ts(started), "last_result": "joined"}})
                    continue
                attempted.add(key)
                state, data = await market_queue.dispatch(r["source"], r["make"], r["model"], c, JOB_USER, None, defer=True)
                result = {"status": state, "cached": True, "fetched_at": (data or {}).get("fetched_at")}
            else:
                result = await ll.search(r["source"], r["make"], r["model"], c,
                                         r.get("derivative") or "", user_id=JOB_USER, submission_id=r["submission_id"])
            searched += 1
            ok = result.get("status") == "ok" and isinstance(result.get("fetched_at"), (int, float))
            done = {"checked_at": _ts(started) if local else _ts(), "last_result": ("cached" if result.get("cached") else "fresh") if ok
                    else result.get("status") or "unavailable"}
            if ok:
                done["observed_at"] = max(r.get("observed_at") or "",
                                          _ts(datetime.fromtimestamp(result["fetched_at"], timezone.utc)))
            await db[SEARCHES].update_one({"id": r["id"]}, {"$set": done})
    await drain()
    return {"searched": searched, "dropped": dropped}


async def run_pass(now: Optional[datetime] = None) -> dict:
    """Daily pass, including the longer-lived advert history."""
    return {**await recheck_pass(now), "expired": await expire_old(now)}


async def _indexed_pass(slot) -> dict:
    from services import market_snapshots
    daily, active = await market_snapshots.claim_slot(slot)
    if not daily and not active:
        return {}
    if not market_snapshots.enabled():
        return {"expired": await expire_old(slot)} if daily else {}
    done = await recheck_pass(slot) if active else {}
    if daily:
        done["expired"] = await expire_old(slot)
    try:
        await market_snapshots.expire()
    except Exception as exc:
        market_snapshots.stats["cleanup_error"] += 1
        logger.warning("Market snapshot cleanup failed (%s)", type(exc).__name__)
    return done


def _now():
    return datetime.now(timezone.utc)


def start(background: set) -> asyncio.Task:
    """At start-up: fresh reads are handed to storage from now on (stored only while storing() is on), and the
    original daily job keeps its shared economy wake-up. Indexed refreshes use SAST slots."""
    ll.on_fresh_read = store_soon

    async def run():
        from services import market_snapshots
        while True:
            local = os.getenv("MARKET_LOCAL_READS") == "1"
            interval = market_snapshots.REFRESH_INTERVAL if local else RECHECK_EVERY_S
            if local:
                slot, following = market_snapshots.schedule(_now())
            ops_jobs.start(JOB, interval)
            error = None
            try:
                if local:
                    async with asyncio.timeout(60):
                        done = await _indexed_pass(slot) if slot else {}
                else:
                    done = await run_pass()
                if any(done.values()):
                    logger.info("Market listings re-check: %s", done)
            except Exception as exc:
                error = type(exc).__name__
                logger.exception("Market listings re-check failed; it runs again at the next pass")
            wait = max(1, (following - _now()).total_seconds()) if local else economy.interval(interval)
            ops_jobs.finish(JOB, wait, error=error, backlog=len(_pending))
            await asyncio.sleep(wait)
    task = asyncio.create_task(run(), name="market-listings-recheck")
    background.add(task)
    task.add_done_callback(background.discard)
    return task


async def autotrader_history(make: str, model: str, criteria: ll.Criteria, derivative: str, car_model: str) -> list:
    """Only for a previously authorised vehicle after live failure. Never populate a live result or its cache."""
    if not storing() or criteria.year_from != criteria.year_to or criteria.rating != ll.DEFAULT_RATING:
        return []
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(hours=72)
    key = search_key("autotrader", make, model, criteria)
    fields = {k: 1 for k in ("url", "year", "variant", "price", "mileage_km", "fuel", "transmission",
                            "body", "last_seen_at")}
    async with asyncio.timeout(0.5):
        rows = await db[COLL].find({
            "source": "autotrader", "search_key": key, "status": "active",
            "last_seen_at": {"$gte": _ts(cutoff), "$lte": _ts(now)},
        }, {**fields, "_id": 0}, limit=ll.MAX_ROWS).sort("last_seen_at", -1).to_list(ll.MAX_ROWS)
    return _history_rows(rows, make, model, criteria, derivative, car_model, now)


def _history_rows(rows, make, model, criteria, derivative, car_model, now):
    car = ll.describe(derivative, make, model, car_model)
    found, seen = [], set()
    for row in rows[:ll.MAX_ROWS]:
        try:
            stamp = datetime.fromisoformat(row["last_seen_at"])
            if not timedelta(0) <= now - stamp < timedelta(hours=72):
                continue
            url = urlsplit(row["url"])._replace(query="", fragment="").geturl()
            ident = listing_id("autotrader", url)
            if (not ident or ident in seen or row.get("year") != criteria.year_from
                    or not isinstance(row.get("variant"), str) or not ll.criteria_verified(row, criteria)
                    or not ll.names_vehicle(url, make, model, row["variant"])):
                continue
            matched = ll.with_trim(row, make, model, car, criteria)
            price, km = row.get("price"), row.get("mileage_km")
            if type(price) is not int or price <= 0:
                continue
            found.append({"url": url, "year": row["year"], "variant": row["variant"][:120],
                          "price": price, "mileage_km": km if type(km) is int and km >= 0 else None,
                          "last_seen": stamp.timestamp(), "match": matched["match"]})
            seen.add(ident)
        except (KeyError, TypeError, ValueError, AttributeError):
            continue  # A malformed historical row must not hide other observations.
    return sorted(found, key=lambda r: {"exact": 0, "wider": 1}.get(r["match"], 2))
