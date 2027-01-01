"""Optional Cars.co.za feed for the shared Market worker. No credentials or run IDs reach the app."""
from __future__ import annotations

import json
import logging
import os
import re
from urllib.parse import urlsplit

import httpx

from core import scale_store
from services import live_listings as ll, live_listings_net as net

_SITE = "carscoza"
_API = "https://api.apify.com/v2"
_ACTOR = "ww6UE1sRF0vZHGwK1"  # davidcastro/cars-co-za-scraper
_BUILD = "0.1.7"  # Both development trials, 1 January 2027.
_LIMIT = ll.CARS_SAMPLE_SIZE
_FIELDS = ("id,make,model,variant,year,currency,price,mileageKm,colour,city,province,transmission,"
           "fuelType,bodyType,sellerType,dealerName,image,url")
_log = logging.getLogger(__name__)

# One atomic counter across workers. Redis time, calendar day in South Africa. A failed or
# ambiguous POST still consumes a reservation. Never replay a billable POST on timeout.
_RESERVE = """
local now = tonumber(redis.call('TIME')[1])
local midnight = now + 86400 - ((now + 7200) % 86400)
if tonumber(redis.call('GET', KEYS[1]) or '0') >= tonumber(ARGV[1]) then
    if redis.call('SETNX', KEYS[2], '1') == 1 then
        redis.call('EXPIREAT', KEYS[2], midnight)
        return -1
    end
    return 0
end
redis.call('INCR', KEYS[1])
redis.call('EXPIREAT', KEYS[1], midnight)
return 1
"""


async def _reserve(limit: int):
    result = await scale_store.redis_client().eval(_RESERVE, 2, scale_store.key("{market-v1}:cars-runs"),
                                                   scale_store.key("{market-v1}:cars-limit-reported"), limit)
    if result == -1:
        net._log.warning("market_apify daily_limit reached, resets at midnight SAST")
    if result != 1:
        raise net.DailyLimit()


async def _request(token, *, payload=None, dataset=None, budget=0, retry_read=True):
    from services import market_queue

    if payload is not None:
        method, url, expected = "POST", f"{_API}/actors/{_ACTOR}/runs", 201
        # The actor reserves time for shutdown. A 16s runtime made it stop before checking
        # any cars. Bound our wait separately, within the existing Market worker deadline.
        params = {"build": _BUILD, "timeout": 60, "waitForFinish": 18, "maxTotalChargeUsd": "0.20",
                  "restartOnError": "false", "forcePermissionLevel": "LIMITED_PERMISSIONS"}
    else:
        if not isinstance(dataset, str) or not re.fullmatch(r"[a-zA-Z0-9]{17}", dataset):
            raise net.SiteUnavailable("Invalid market dataset")
        method, url, expected = "GET", f"{_API}/datasets/{dataset}/items", 200
        params = {"format": "json", "limit": _LIMIT, "fields": _FIELDS}
    async with net._semaphore(_SITE):
        await market_queue.before_hop(_SITE)  # lease, kill switch, site pause and global budget on both requests
        if payload is not None:
            await _reserve(budget)
        status = None
        try:
            async with net.client().stream(
                method, url, params=params, json=payload, follow_redirects=False,
                headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
                timeout=httpx.Timeout(20 if payload is not None else 4, connect=3),
            ) as response:
                status = response.status_code
                raw = await net._body(_SITE, response, expected=expected)
            return json.loads(raw)
        except (httpx.HTTPError, ValueError, net.SiteUnavailable) as exc:
            _log.warning("market_apify operation=%s error=%s", method, type(exc).__name__)
            if (payload is not None or not retry_read or status not in (None, 200, 408, 500, 502, 504)
                    or (status == 200 and isinstance(exc, net.SiteUnavailable))):
                raise net.SiteUnavailable("Market provider request failed") from None
    # Release the slot and recheck the lease, pause and request budget before the free GET.
    return await _request(token, dataset=dataset, retry_read=False)


def _row(a, make, model, c):
    if not isinstance(a, dict) or a.get("currency") != "ZAR":
        return None
    def normalise(value):
        return re.sub("[^a-z0-9]", "", value.lower())

    if any(not isinstance(a.get(k), str) or not normalise(expected) or normalise(a[k]) != normalise(expected)
           for k, expected in (("make", make), ("model", model))):
        return None
    year = ll._year(a.get("year"))
    url = net.safe_url(a.get("url"), _SITE, "page")
    if not year or not c.year_from <= year <= c.year_to or not url or not ll.names_vehicle(url, make, model):
        return None
    path = urlsplit(url).path
    hit = re.fullmatch(r"/for-sale/(?:used|new|demo)/(\d{4})-[^/\\]+/([0-9]{1,15})/?", path)
    if not hit or int(hit[1]) != year or hit[2] != str(a.get("id")):
        return None
    # Retain only the canonical advert path and a public thumbnail. No tracking or signed query strings.
    photo = net.safe_url(a.get("image"), _SITE, "image")
    if photo:
        photo = urlsplit(photo)._replace(query="", fragment="").geturl()
    seller = a.get("dealerName") if str(a.get("sellerType")).strip().lower() in ("agent", "dealer") else None
    # Some Sport adverts spell the supercharger abbreviation S|C. Match the catalogue's
    # S/C without changing trim designations such as HSE Dynamic or SVR.
    variant = a.get("variant")
    if not isinstance(variant, str):
        return None
    variant = re.sub(r"\bS\|C\b", "S/C", variant, flags=re.I)
    row = ll._listing(site=_SITE, year=year, variant=variant, price=a.get("price"),
                      mileage=a.get("mileageKm"), colour=a.get("colour"), location=a.get("city") or a.get("province"),
                      url="https://www.cars.co.za" + path.rstrip("/") + "/", photo=photo,
                      transmission=a.get("transmission"), fuel=a.get("fuelType"), body=a.get("bodyType"), seller=seller)
    if not row or not row["variant"] or row["price"] is None:
        return None
    # Card-only runs have no condition grade, roadworthy declaration or seller's note.
    return {**row, "advert": ll.carscoza_advert({})}


async def listings(make, model, c):
    from services import market_queue

    token = os.getenv("APIFY_CARS_TOKEN", "").strip()
    dev = ll.aws_market_dev()
    limit = os.getenv("APIFY_CARS_DAILY_RUN_LIMIT", "10" if dev else "").strip()
    if not (net.queued() and token and re.fullmatch(r"[1-9][0-9]{0,4}", limit)
            and market_queue._valid(_SITE, make, model, c)):
        raise net.SiteUnavailable("Market worker settings or criteria unavailable")
    payload = {"make": make, "model": model, "minYear": c.year_from, "maxYear": c.year_to,
               "sort": "newest", "fetchDetails": False, "monitorMode": False, "maxListings": _LIMIT}
    if c.fuel:
        payload["fuelType"] = c.fuel
    if c.transmission:
        payload["transmission"] = c.transmission
    result = await _request(token, payload=payload, budget=min(10, int(limit)) if dev else int(limit))
    run = result.get("data") if isinstance(result, dict) else None
    if not isinstance(run, dict) or run.get("actId") != _ACTOR or run.get("status") != "SUCCEEDED":
        status = run.get("status") if isinstance(run, dict) else None
        _log.warning("market_apify run=%s", status if status in ("FAILED", "RUNNING", "ABORTED", "TIMED-OUT") else "invalid")
        raise net.SiteUnavailable("Market search did not finish")
    items = await _request(token, dataset=run.get("defaultDatasetId"))
    if not isinstance(items, list) or len(items) > _LIMIT:
        raise net.SiteUnavailable("Invalid market results")
    if items == [{}]:
        # The field projection strips provider error messages. Never treat an empty
        # projected record as a confirmed search with zero results.
        _log.warning("market_apify dataset=empty_record")
        raise net.SiteUnavailable("Missing market listing fields")
    delivered = re.search(r"\b([0-9]{1,6}) vehicles? delivered\b", str(run.get("statusMessage", "")), re.I)
    if (not items and not delivered) or (delivered and int(delivered[1]) != len(items)):
        raise net.SiteUnavailable("Unconfirmed market result count")
    by_id = {}
    for item in items:
        if row := _row(item, make, model, c):
            by_id.setdefault(str(item["id"]), row)
    if items and not by_id:
        raise net.SiteUnavailable("No valid market rows")
    return list(by_id.values())
