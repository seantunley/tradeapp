"""Vehicle market database (#345): every advert live listings read, kept once per advert, so prices and time on sale
can be followed per make, model and year.

- One record per advert in `market_listings`, keyed (source, listing_id): the site's own advert id, from the advert
  link live_listings has already validated. Reading it again updates it (upsert); unique_indexes enforces one.
- `first_seen_at` / `last_seen_at`; `price_history` and `mileage_history` get an entry only when the value changes.
- `status`: active, or gone once not seen for GONE_AFTER_DAYS (the sweep below).
- `fingerprint` links the same car advertised on two sites as "probably the same vehicle"; the adverts stay separate.
- Only vehicle facts and the area: never the seller's name or contact details (POPIA). Fields are an allowlist.

Stored on fresh site reads only (live_listings hands them over through `on_fresh_read`; cache hits store nothing),
in the background and bounded, so storage never slows or breaks the answer the dealer sees. A dealer opening live
listings for a car open for cover also leaves its search in `market_searches`; the re-check job below re-runs those
searches while the car stays open, adding new adverts and refreshing the rest. Nothing happens while
live_listings.enabled() is off.
"""
from __future__ import annotations

import asyncio
import logging
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlsplit

from core import economy, ops_jobs
from core.db import db
from core.deals import open_for_cover
from services import live_listings as ll
from services import live_listings_net as net

logger = logging.getLogger(__name__)

COLL = "market_listings"
SEARCHES = "market_searches"
JOB = "market_listings_recheck"
JOB_USER = "market-recheck"     # the job's own live-listings search budget (live_listings_net.USER_SEARCHES)
GONE_AFTER_DAYS = 14
RECHECK_EVERY_S = 24 * 3600     # daily; in economy mode on the shared six-hourly wake-up (core.economy.interval)
SEARCHES_PER_PASS = 18          # sequential, longest-unchecked first; inside the job's 20 fresh searches per 10 min
MAX_PENDING = 8                 # background stores at once; past that a read is not stored (logged), never queued
STORE_DEADLINE_S = 60
MILEAGE_BAND_KM = 20_000
# The site's advert id: the last part of the advert link's path.
_ID = {"autotrader": r"\d{1,15}", "webuycars": r"[A-Za-z0-9]{1,20}", "carscoza": r"\d{1,15}"}
# What a record keeps from a listing. No `seller`: it can name a private person.
_KEEP = ("url", "year", "variant", "price", "mileage_km", "colour", "location", "photo", "transmission", "fuel",
         "body", "note")
_HISTORY = (("price", "price_history"), ("mileage_km", "mileage_history"))
_SUB_FIELDS = {"_id": 0, "id": 1, "status": 1, "created_at": 1, "submitted_at": 1, "priced_at": 1, "retracted": 1,
               "deal": 1, "resubmit_in_progress": 1}
_pending: set = set()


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


async def store(source: str, make: str, model: str, c: "ll.Criteria", listings: list[dict],
                submission_id: Optional[str] = None, now: Optional[datetime] = None) -> int:
    """Upsert each listing as its advert's one record. Returns how many were stored."""
    at = (now or datetime.now(timezone.utc)).isoformat()
    search = {"make": make, "model": model, **c._asdict()}
    stored = 0
    for x in listings[:ll.MAX_ROWS]:
        lid = listing_id(source, x.get("url"))
        if not lid:
            continue
        key = {"source": source, "listing_id": lid}
        fields = {k: x.get(k) for k in _KEEP}
        for field, history in _HISTORY:  # a record that exists: history only when the value changed
            if fields[field] is not None:
                await db[COLL].update_one({**key, field: {"$ne": fields[field]}},
                                          {"$push": {history: {"at": at, field: fields[field]}}})
        update = {
            "$set": {**fields, "make": make, "model": model, "fingerprint": fingerprint(make, model, x),
                     "search": search, "last_seen_at": at, "status": "active"},
            "$setOnInsert": {"id": str(uuid.uuid4()), "first_seen_at": at, **{
                history: [{"at": at, field: fields[field]}] if fields[field] is not None else []
                for field, history in _HISTORY}},
        }
        if submission_id:
            update["$addToSet"] = {"submission_ids": submission_id}
        await db[COLL].update_one(key, update, upsert=True)
        stored += 1
    return stored


async def _store_logged(*args) -> None:
    try:
        await asyncio.wait_for(store(*args), STORE_DEADLINE_S)
    except Exception:
        logger.exception("Market listings: a %s read was not stored", args[0])


def store_soon(source: str, make: str, model: str, c: "ll.Criteria", listings: list[dict],
               submission_id: Optional[str] = None) -> None:
    """Store a fresh read in the background (live_listings.on_fresh_read). Never raises; when MAX_PENDING stores are
    already running the read is skipped, not queued, so storage can't pile up behind slow writes."""
    if not listings:
        return
    if len(_pending) >= MAX_PENDING:
        logger.warning("Market listings: storage is behind, a %s read was not stored", source)
        return
    task = asyncio.ensure_future(_store_logged(source, make, model, c, listings, submission_id))
    _pending.add(task)
    task.add_done_callback(_pending.discard)


async def drain() -> None:
    """Wait for the background stores under way."""
    await asyncio.gather(*list(_pending), return_exceptions=True)


async def remember_search(submission_id: str, source: str, make: str, model: str, c: "ll.Criteria",
                          derivative: str = "") -> None:
    """The search a dealer ran for a car open for cover, so the re-check job can run it again (with the site's own
    make and model names, as the app chose them)."""
    await db[SEARCHES].update_one(
        {"id": f"{submission_id}:{source}"},
        {"$set": {"submission_id": submission_id, "source": source, "make": make, "model": model,
                  "criteria": c._asdict(), "derivative": derivative[:120]},
         "$setOnInsert": {"created_at": datetime.now(timezone.utc).isoformat()}},
        upsert=True)


async def gone_sweep(now: Optional[datetime] = None) -> int:
    """Mark adverts not seen for GONE_AFTER_DAYS as gone. Seeing one again makes it active (store)."""
    cutoff = ((now or datetime.now(timezone.utc)) - timedelta(days=GONE_AFTER_DAYS)).isoformat()
    res = await db[COLL].update_many({"status": "active", "last_seen_at": {"$lt": cutoff}}, {"$set": {"status": "gone"}})
    return res.modified_count


async def recheck_pass(now: Optional[datetime] = None) -> dict:
    """One bounded pass: re-run the saved searches of cars open for cover (longest unchecked first, one at a time,
    through live_listings with its cache, failed-search pause, budgets and per-site limits), wait for their stores,
    then the gone sweep. Searches of cars no longer open are dropped. Nothing at all while live listings are off:
    unchecked adverts must not be marked gone."""
    if not ll.enabled():
        return {"searched": 0, "gone": 0}
    subs = await db.submissions.find({"status": {"$in": ["pending", "priced"]}}, _SUB_FIELDS).to_list(None)
    open_ids = [s["id"] for s in subs if open_for_cover(s)]
    await db[SEARCHES].delete_many({"submission_id": {"$nin": open_ids}})
    rows = await db[SEARCHES].find({"submission_id": {"$in": open_ids}}, {"_id": 0}).to_list(None)
    rows.sort(key=lambda r: r.get("checked_at") or "")
    searched = 0
    for r in rows[:SEARCHES_PER_PASS]:
        await ll.search(r["source"], r["make"], r["model"], ll.Criteria(**r["criteria"]), r.get("derivative") or "",
                        user_id=JOB_USER, submission_id=r["submission_id"])
        await db[SEARCHES].update_one({"id": r["id"]}, {"$set": {"checked_at": datetime.now(timezone.utc).isoformat()}})
        searched += 1
    await drain()
    return {"searched": searched, "gone": await gone_sweep(now)}


def start(background: set) -> asyncio.Task:
    """At start-up: fresh reads are stored from now on, and the re-check runs now and then every RECHECK_EVERY_S."""
    ll.on_fresh_read = store_soon

    async def run():
        while True:
            ops_jobs.start(JOB, RECHECK_EVERY_S)
            error = None
            try:
                done = await recheck_pass()
                if done["searched"] or done["gone"]:
                    logger.info("Market listings re-check: %d searches, %d adverts gone", done["searched"], done["gone"])
            except Exception as exc:
                error = type(exc).__name__
                logger.exception("Market listings re-check failed; it runs again at the next pass")
            wait = economy.interval(RECHECK_EVERY_S)
            ops_jobs.finish(JOB, wait, error=error)
            await asyncio.sleep(wait)
    task = asyncio.create_task(run(), name="market-listings-recheck")
    background.add(task)
    task.add_done_callback(background.discard)
    return task
