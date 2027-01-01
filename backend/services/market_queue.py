"""A bounded dispatcher for public market searches. Run with python -m services.market_queue.

Redis holds only public search criteria, hashed rate counters and a short-lived projection of
site observations. Private matching, catalogue access and result selection stay in the API.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import os
import re
import secrets
from datetime import date
from urllib.parse import urlsplit

from core.scale_store import close, enabled, key, redis_client, wake_client
from services import advert_details
from services import live_listings as ll
from services import live_listings_net as net

logger = logging.getLogger(__name__)
WAIT_MS = 65_000  # 200 jobs on one site at two concurrent half-second reads need at least 50s
LEASE_MS = 30_000  # exceeds the worker's entire site deadline (25s)
MAX_RESULT = 384 * 1024
# One version for every kept search result: here in Redis for 30 minutes and in market_snapshots for hours. Raise it
# whenever advert_features or its trim/attribute rules change, or a kept advert gains a field: results kept from before
# the release would go on without it. 2: WeBuyCars' condition (#1540). 3: power, seats and engine codes (#1582).
# 4: what a Cars.co.za advert says (#1607).
FEATURE_VERSION = 4
_FORMAT = f'D{{"v":{FEATURE_VERSION},'  # how a finished search of this version starts


def _key(name):
    return key("{market-v1}:" + name)


def _hash(value) -> str:
    return hashlib.sha256(json.dumps(value, separators=(",", ":")).encode()).hexdigest()


def _digest(source, make, model, criteria):
    return _hash([source, make.lower(), model.lower(), criteria.wire()])


def _advert_digest(path):
    return _hash(["advert", advert_details.advert_id(path)])


def _valid(source, make, model, criteria):
    def label(s):
        return (isinstance(s, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 .+&'/!-]{0,39}", s)
                and not re.search(r"(?i)\b[A-HJ-NPR-Z0-9]{17}\b|\d{9,}", s))

    return (source in ll.SOURCES and label(make) and label(model)
            and type(criteria.year_from) is int and type(criteria.year_to) is int
            and 1950 <= criteria.year_from <= criteria.year_to <= date.today().year + 1
            and criteria.year_to - criteria.year_from <= ll.MAX_YEARS
            and criteria.fuel in (None, "Petrol", "Diesel", "Hybrid", "Electric")
            and criteria.transmission in (None, "Automatic", "Manual")
            and type(criteria.rating) is int
            and criteria.rating in (ll.RATINGS if source == "autotrader" else (ll.DEFAULT_RATING,)))


# One server clock for all rolling windows. A hit, a join or a rejected enqueue spends nothing.
_CLOCK = """
local t = redis.call('TIME')
local now = tonumber(t[1])*1000 + math.floor(tonumber(t[2])/1000)
local function count(k, cutoff)
  redis.call('ZREMRANGEBYSCORE', k, '-inf', cutoff)
  return redis.call('ZCARD', k)
end
local function record(k, score, member, ttl)
  redis.call('ZADD', k, score, member)
  redis.call('PEXPIRE', k, ttl)
end
"""
# A finished result of another format (ARGV[15]) is read again, once: the first caller replaces it with the job and the
# others join that. When no read may start now, it is still better than nothing.
_ADMIT = _CLOCK + """
local prior = redis.call('GET', KEYS[1])
if prior and (string.sub(prior,1,1) ~= 'D' or string.sub(prior,1,#ARGV[15]) == ARGV[15]) then return prior end
if redis.call('PTTL', KEYS[2]) > 0 then return prior or 'paused' end
local pending = count(KEYS[3],now)
local by_user = count(KEYS[4],now)
if pending >= tonumber(ARGV[1]) or
   (pending >= tonumber(ARGV[2]) and by_user >= tonumber(ARGV[3])) then return prior or 'busy' end
if count(KEYS[5], now-tonumber(ARGV[5])) >= tonumber(ARGV[4]) then return prior or 'busy' end
if ARGV[8] == 'yes' and count(KEYS[6], now-tonumber(ARGV[7])) >= tonumber(ARGV[6]) then
  return prior or 'busy'
end
local wait = tonumber(ARGV[9])
local ttl = wait + tonumber(ARGV[10])
local digest = ARGV[11]
local nonce = ARGV[12]
record(KEYS[5],now,nonce,tonumber(ARGV[5]))
if ARGV[8] == 'yes' then record(KEYS[6],now,nonce,tonumber(ARGV[7])) end
record(KEYS[3],now+ttl,digest,ttl)
record(KEYS[4],now+ttl,nonce,ttl)
local waiting = count(KEYS[7],now)
record(KEYS[7],now+wait,digest,wait)
redis.call('SET',KEYS[1],'Q'..ARGV[13],'PX',wait)
-- Expiring wake hints, one per available slot at most. Never pop the actual jobs:
-- a consumer can disconnect at any time before its fenced claim.
record(KEYS[8],now,math.min(waiting+1,tonumber(ARGV[14])),wait)
return 'pending'
"""

# At most two leases per site. A lease covers all pages, including redirects. The grant is
# single-use, survives process death for a bounded time, and a stale owner cannot publish.
_CLAIM = _CLOCK + """
count(KEYS[1],now)
local expires = redis.call('ZSCORE',KEYS[1],ARGV[1])
if not expires or tonumber(expires) <= now then return nil end
if count(KEYS[2],now) >= tonumber(ARGV[2]) then return nil end
local job = redis.call('GET',KEYS[3])
if not job or string.sub(job,1,1) ~= 'Q' then return nil end
local lease = tonumber(ARGV[3])
redis.call('ZREM',KEYS[1],ARGV[1])
record(KEYS[2],now+lease,ARGV[4],lease)
redis.call('SET',KEYS[3],'R'..ARGV[4],'PX',lease)
return string.sub(job,2)
"""
_PUBLISH = _CLOCK + """
if redis.call('GET',KEYS[1]) ~= 'R'..ARGV[1] then return 0 end
redis.call('ZREM',KEYS[2],ARGV[1])
redis.call('ZREM',KEYS[3],ARGV[2])
redis.call('ZREM',KEYS[4],ARGV[3])
local ttl = tonumber(ARGV[5])
if ARGV[4] == 'L' then ttl = math.min(ttl, 86400000 - ((now + 7200000) % 86400000)) end
redis.call('SET',KEYS[1],ARGV[4],'PX',ttl)
return 1
"""
_HOP = _CLOCK + """
if redis.call('GET',KEYS[1]) ~= 'R'..ARGV[1] then return 0 end
if redis.call('PTTL',KEYS[2]) > 0 then return 0 end
if count(KEYS[3],now-3600000) >= tonumber(ARGV[2]) then return 0 end
record(KEYS[3],now,ARGV[3],3600000)
return 1
"""
_PAUSE = """
if redis.call('PTTL',KEYS[1]) < tonumber(ARGV[1]) then
  redis.call('SET',KEYS[1],'1','PX',ARGV[1])
end
return 1
"""


async def _eval(script, names, *args):
    if not enabled():
        raise RuntimeError("Shared market storage is unavailable")
    return await redis_client().eval(script, len(names), *(_key(name) for name in names), *args)


async def dispatch(source, make, model, criteria, user_id, dealership_id, *, poll=False, defer=False, dealer_search=False):
    """API readers return immediately. Internal comparables and daily rechecks wait on the same job."""
    if not _valid(source, make, model, criteria):
        return "unavailable", None
    digest = _digest(source, make, model, criteria)
    state_key = "state:" + digest
    paid = source == "carscoza" and ll.cars_provider() == "apify"
    if poll or (paid and not dealer_search):
        if not enabled():
            return "unavailable", None
        return _answer(await redis_client().get(_key(state_key)), source)
    owner = _hash(["user", user_id or "anonymous"])
    nonce = secrets.token_hex(16)
    fields = [source, make, model, criteria.wire(), owner, nonce]
    if paid:
        fields.append("dealer-search")
    job = json.dumps(fields, separators=(",", ":"))
    names = [state_key, "pause:" + source, "pending", "owned:" + owner, "user:" + owner,
             "dealer:" + _hash(["dealer", dealership_id]), "ready:" + source, "wake:" + source]
    state = await _eval(_ADMIT, names, ll.MAX_SEARCHES_IN_FLIGHT + ll.MAX_SEARCHES_WAITING,
                        ll.MAX_SEARCHES_IN_FLIGHT, ll.MAX_PENDING_PER_USER,
                        net.USER_SEARCHES[0], net.USER_SEARCHES[1] * 1000,
                        net.DEALERSHIP_SEARCHES[0], net.DEALERSHIP_SEARCHES[1] * 1000,
                        "yes" if dealership_id else "no", WAIT_MS, LEASE_MS, digest, nonce, job,
                        net.PER_SITE_CONCURRENCY, _FORMAT)
    joined = state and (state == "pending" or state[0] in ("Q", "R"))
    end = asyncio.get_running_loop().time() + ll.DEADLINE_S
    while state and (state == "pending" or state[0] in ("Q", "R")):
        if defer:
            return "pending", None
        if asyncio.get_running_loop().time() >= end:
            return "unavailable", None
        await asyncio.sleep(0.5)
        state = await redis_client().get(_key(state_key))
    status, data = _answer(state, source)
    if joined and data is not None:
        data["_fresh"] = True  # a daily recheck that waited for a fresh observation
    return status, data


async def adverts(paths, user_id, dealership_id, *, poll=False):
    """advert_details' reads through the same worker, leases, pause and hourly budget as searches (#1529), with their
    own allowances and a waiting list taken after theirs. {path: details, {} or None}; a path still being read is left out.
    Waits a moment while none of them is in yet."""
    if not enabled() or not paths:
        return dict.fromkeys(paths)
    owner = _hash(["user", user_id or "anonymous"])

    def told(state):
        if state and (state == "pending" or state[0] in ("Q", "R")):
            return "pending"
        return json.loads(state[1:]) if state and state[0] == "D" else None

    async def held():
        return [told(state) for state in await redis_client().mget([_key("state:" + _advert_digest(p)) for p in paths])]

    async def one(path):
        digest = _advert_digest(path)
        nonce = secrets.token_hex(16)
        job = json.dumps([advert_details.SITE, "", path, None, owner, nonce], separators=(",", ":"))
        names = ["state:" + digest, "pause:" + advert_details.SITE, "adverts", "adverts-owned:" + owner,
                 "advert-user:" + owner, "advert-dealer:" + _hash(["dealer", dealership_id]),
                 "adverts-ready:" + advert_details.SITE, "wake:" + advert_details.SITE]
        state = await _eval(_ADMIT, names, advert_details.MAX_IN_FLIGHT, advert_details.MAX_IN_FLIGHT, 1,
                            net.USER_ADVERTS[0], net.USER_ADVERTS[1] * 1000,
                            net.DEALERSHIP_ADVERTS[0], net.DEALERSHIP_ADVERTS[1] * 1000,
                            "yes" if dealership_id else "no", WAIT_MS, LEASE_MS, digest, nonce, job,
                            net.PER_SITE_CONCURRENCY, "D")
        return told(state)

    try:
        found = await held() if poll else await asyncio.gather(*(one(path) for path in paths))
        clock = asyncio.get_running_loop().time
        end = clock() + advert_details.WAIT_S
        while all(answer == "pending" for answer in found) and clock() < end:
            await asyncio.sleep(0.1)
            found = await held()
    except Exception as exc:
        logger.warning("Shared advert details unavailable (%s)", type(exc).__name__)
        return dict.fromkeys(paths)
    return {path: answer for path, answer in zip(paths, found) if answer != "pending"}


def _answer(state, source):
    if state == "L" and source == "carscoza":
        return "daily_limit", None
    if state and state[0] in ("Q", "R"):
        return "pending", None
    if state and state.startswith("D") and len(state) <= MAX_RESULT + 1:
        return "ok", _public(json.loads(state[1:]), source)
    return ("busy" if state == "busy" else "unavailable"), None


async def _permitted():
    # The API's local kill-switch state is not shared with a standalone worker. Read the
    # authoritative setting before each outbound request, failing closed on a DB error.
    from core import kill_switches
    from core.db import db
    row = await db.operations_settings.find_one({"id": kill_switches.ROW}, {"_id": 0, "engaged": 1})
    return ll.enabled() and "live_listings" not in ((row or {}).get("engaged") or {})


async def before_hop(site, hourly=None):
    lease = net.market_lease.get()
    if not lease or lease[0] != site or not await _permitted():
        raise net.Busy("Live listing searches are paused.")
    _, digest, token = lease
    if not await _eval(_HOP, ["state:" + digest, "pause:" + site, "hops"], token,
                       hourly or net.GLOBAL_PER_HOUR, secrets.token_hex(16)):
        raise net.Busy("Live listings are busy. Please try again shortly.")


async def pause(site, seconds):
    await _eval(_PAUSE, ["pause:" + site], math.ceil(seconds * 1000))


# Public facts only. The expiring results also carry a validated thumbnail link
# for the detailed view. The trends store uses its own, narrower allowlist.
_FIELDS = ("year", "variant", "price", "mileage_km", "colour", "location", "transmission", "fuel", "body", "verified")


def _thumbnail(value, source):
    url = net.safe_url(value, source, "image")
    if not url:
        return None
    link = url.partition("?")[0].partition("#")[0]
    if len(link) > 512 or "\\" in link or not link.isascii() or not link.isprintable():
        return None
    return link if urlsplit(link).path.strip("/") else None


def _public(data, source):
    rows = []
    invalid = data["left_out"].get("invalid_url", 0)
    for row in data["listings"][:ll.MAX_ROWS]:
        url = net.safe_url(row.get("url"), source, "page") if isinstance(row, dict) else None
        if not url:
            invalid += 1
            continue
        link = urlsplit(url)._replace(query="", fragment="").geturl()
        item = {**{k: row.get(k) for k in _FIELDS}, "url": link}
        if photo := _thumbnail(row.get("photo"), source):
            item["photo"] = photo
        if row.get("condition"):  # WeBuyCars' own inspection, built field by field by webuycars_condition
            item["condition"] = row["condition"]
        if row.get("advert"):  # Cars.co.za: carscoza_advert's fields, and a dealership's name (never a private seller's)
            item.update(advert=row["advert"], seller=row.get("seller"))
        rows.append(item)
    answer = {k: data[k] for k in ("total_on_site", "read", "fetched_at")}
    answer["left_out"] = {k: data["left_out"][k] for k in ("duplicate", "other_vehicle", "year", "fuel_or_gearbox")}
    if invalid:
        if not rows:
            raise ValueError("No safe advert links")
        answer["left_out"]["invalid_url"] = invalid
    return {**answer, "listings": rows}


def encode_result(data):
    """Optional thumbnails must never push an otherwise usable result over the cache limit."""
    body = json.dumps(data, separators=(",", ":"), allow_nan=False)
    if len(body) > MAX_RESULT and any("photo" in row for row in data["listings"]):
        rows = [{k: v for k, v in row.items() if k != "photo"} for row in data["listings"]]
        body = json.dumps({**data, "listings": rows}, separators=(",", ":"), allow_nan=False)
    return body


async def process_one(site):
    """Try one bounded claim per call. A stale or lost lease cannot fill the cache or write history."""
    if not enabled() or not net.queued():
        raise RuntimeError("Shared market queue is not enabled")
    token = secrets.token_hex(16)
    raw = None
    # Advert pages only when no search is waiting. Their own list also keeps them from a worker on an older build.
    for ready in ("ready:" + site, *(["adverts-ready:" + site] if site == advert_details.SITE else [])):
        # Consumers often wake simultaneously. If another won the first lease, try the
        # next key immediately instead of idling a slot for another polling interval.
        for digest in await redis_client().zrangebyscore(_key(ready), "-inf", "+inf", start=0,
                                                         num=net.PER_SITE_CONCURRENCY):
            if not re.fullmatch("[0-9a-f]{64}", digest):
                raise RuntimeError("Invalid market request")
            name = "state:" + digest
            raw = await _eval(_CLAIM, [ready, "active:" + site, name], digest,
                              net.PER_SITE_CONCURRENCY, LEASE_MS, token)
            if raw:
                break
        if raw:
            break
    if not raw:
        return False
    source, make, model, fields, owner, nonce, *intent = json.loads(raw)
    advert = fields is None  # an advert's own page: the job carries its path where a search has the model
    criteria = None if advert else ll.Criteria(*fields)
    if advert:
        path = advert_details.advert_path("https://www.autotrader.co.za" + str(model))
        good = source == advert_details.SITE and path == model and digest == _advert_digest(path)
    else:
        good = _valid(source, make, model, criteria) and digest == _digest(source, make, model, criteria)
    if (site != source or not good
            or not re.fullmatch("[0-9a-f]{64}", owner) or not re.fullmatch("[0-9a-f]{32}", nonce)):
        raise RuntimeError("Invalid market request")
    lease = net.market_lease.set((site, digest, token))
    data = None
    result, ttl = "F", ll.FAILED_TTL_S
    try:
        if not ll.enabled():
            raise net.Busy("Live listings are paused.")
        # Never convert an automatic job left by another release into a paid request.
        if source == "carscoza" and intent != (["dealer-search"] if ll.cars_provider() == "apify" else []):
            raise net.Busy("Market source changed. Open the search again.")
        async with asyncio.timeout(ll.DEADLINE_S):
            if advert:
                found = await advert_details.read(path)
            else:
                data = await ll._fetch(source, make, model, criteria, archive=False)
        if advert:
            result, ttl = "D" + json.dumps(found, separators=(",", ":")), advert_details.KEEP_S
        else:
            public = _public(data, site)
            # A partial observation can update the adverts we saw, never mark missing ones gone.
            complete = data["_complete"] and not public["left_out"].get("invalid_url")
            body = encode_result({"v": FEATURE_VERSION, **public})
            if len(body) > MAX_RESULT:
                raise ValueError("Oversized market result")
            result, ttl = "D" + body, ll.CACHE_TTL_S
    except net.DailyLimit:
        result = "L"  # The reservation script elects one worker to log this once per SAST day.
    except Exception as exc:
        # No provider text, URLs, job payload or request metadata in the log or failed result.
        logger.warning("Market worker could not complete a search (%s)", type(exc).__name__)
    finally:
        net.market_lease.reset(lease)
    waiting = ["adverts", "adverts-owned:" + owner] if advert else ["pending", "owned:" + owner]
    published = await _eval(_PUBLISH, [name, "active:" + site, *waiting],
                            token, digest, nonce, result, ttl * 1000)
    if (published and result.startswith("D") and data is not None
            and os.getenv("MARKET_LISTINGS_STORE", "").strip().lower() in ("1", "true", "yes")):
        from services import market_listings
        if market_listings.storing():
            if os.getenv("MARKET_LOCAL_READS") == "1":
                from services import market_snapshots
                try:
                    async with asyncio.timeout(2):
                        await market_snapshots.save(site, make, model, criteria, public)
                except Exception as exc:
                    market_snapshots.stats["write_error"] += 1
                    logger.warning("Market snapshot write deferred (%s)", type(exc).__name__)
            market_listings.store_soon(site, make, model, criteria, public["listings"],
                                       complete=complete, observed_at=data["fetched_at"])
    return True


async def _consume(site):
    from redis.exceptions import ResponseError

    blocking = True
    # A dependency can finish at the same time as cancellation. Never start new
    # work or enter another blocking wait once the worker has been asked to stop.
    worker = asyncio.current_task()
    while not worker.cancelling():
        try:
            if await process_one(site) or worker.cancelling():
                continue
            if not blocking:
                await asyncio.sleep(0.5)
                continue
            try:
                # A lost hint delays the next scan by at most one wait. Keep this
                # below the 65-second start deadline, even with a stale lease.
                await wake_client().bzpopmin([_key("wake:" + site)], timeout=20)
            except ResponseError:
                # Some Redis services disable blocking commands. Keep the bounded poll
                # there without repeatedly sending an unsupported command.
                blocking = False
                logger.warning("Market wake hints unavailable, using timed checks")
        except Exception as exc:
            logger.warning("Market worker coordination unavailable (%s)", type(exc).__name__)
            await asyncio.sleep(2)


async def main():
    from core.capacity import validate_capacity
    validate_capacity()
    if not net.queued() or not enabled():
        raise RuntimeError("Market worker requires shared storage and MARKET_QUEUE_ENABLED=1")
    import docstore
    import governance
    from core.db import db
    from core import config, standby, scale_store
    from core.keyrings import validate_keys
    validate_keys()
    if standby.enabled() or not await scale_store.available():
        raise RuntimeError("Market worker requires a writable deployment and shared coordination")
    if config._HOSTED and (not config.IS_PRODUCTION or not db._runtime_only or os.getenv("AUDIT_GUARD_REQUIRED") != "true"):
        raise RuntimeError("Hosted market worker needs production settings, restricted runtime mode and audit guards")
    net.enable_worker_diagnostics(governance.ConsoleRedaction())
    from core import ops_telemetry
    ops_telemetry.install_outbound()
    governance.use_database(db)
    try:
        # Install the normal audit hook before optional listing history can be written.
        await governance.run_script("market-worker", _run)
    finally:
        try:
            await docstore.close_loop_pools()
        finally:
            await close()


async def _run():
    import signal
    from core import scale_store
    from services import market_listings

    work = []
    try:
        stopping = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, stopping.set)
            except NotImplementedError:  # Windows uses asyncio.run's own interrupt handling
                break
        work = [asyncio.create_task(_consume(site)) for site in ll.SOURCES
                for _ in range(net.PER_SITE_CONCURRENCY)]
        work.append(asyncio.create_task(scale_store.heartbeat("market")))
        logger.info("Market worker listening")
        await stopping.wait()
    finally:
        from core import job_loop
        await job_loop.stop(work)
        await market_listings.shutdown()
        from core.running_costs import tokens
        await tokens.flush()
        await net.aclose()


if __name__ == "__main__":
    asyncio.run(main())
