"""Outbound safety for live listings: who we call, how much, how big, and which links we hand to the app.

- Destinations: only the three sites' own hosts, over HTTPS; a redirect is followed only to an approved host of the
  same site (at most twice), anything else is treated as unavailable.
- Links and photos returned to the app must be HTTPS on an approved host for that site; anything else is dropped.
- Load: at most 2 requests in flight per site, a global budget of outbound requests per hour, a per-user budget of
  fresh searches, response bodies capped in size, and a site that answers 403/429/503 is left alone for a while
  (Retry-After honoured).
"""
from __future__ import annotations

import asyncio
import time
from collections import deque
from typing import Optional
from urllib.parse import urlsplit

import httpx

_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
HOSTS = {  # where each site's pages, data, adverts and photos live
    "autotrader": {"www.autotrader.co.za", "img.autotrader.co.za"},
    "webuycars": {"www.webuycars.co.za", "photos.webuycars.co.za", "appgateway.webuycars.co.za"},
    "carscoza": {"www.cars.co.za", "img-ik.cars.co.za"},
}
MAX_BYTES = 4 * 1024 * 1024       # a search page is ~1 MB; anything far bigger is not what we expect
PER_SITE_CONCURRENCY = 2
GLOBAL_PER_HOUR = 600             # outbound requests, all sites together
USER_SEARCHES = (20, 600)         # fresh (uncached) searches per user per 10 minutes
BACKOFF_S = 600                   # after 403/429/503 without Retry-After

# ponytail: budgets, backoff and semaphores are per process; with several replicas each enforces its own share.
_sems: dict[str, tuple[object, asyncio.Semaphore]] = {}
_global: deque = deque()
_users: dict[str, deque] = {}
_blocked_until: dict[str, float] = {}
_http: Optional[httpx.AsyncClient] = None


class SiteUnavailable(Exception):
    """The site refused us, is resting after refusing us, or answered with something we don't accept."""


class Busy(Exception):
    """A budget is used up: try again shortly (the app shows the link to the site meanwhile)."""


def client() -> httpx.AsyncClient:
    global _http
    if _http is None:
        _http = httpx.AsyncClient(timeout=httpx.Timeout(12.0, connect=5.0), follow_redirects=False,
                                  headers={"User-Agent": _UA, "Accept-Language": "en-ZA,en;q=0.9"})
    return _http


async def aclose() -> None:
    global _http
    if _http is not None:
        await _http.aclose()
        _http = None


def safe_url(url, site: str) -> Optional[str]:
    """The URL if it is HTTPS on one of the site's own hosts (no credentials, default port), else None."""
    if not isinstance(url, str) or len(url) > 2048:
        return None
    try:
        u = urlsplit(url.strip())
        port = u.port
    except ValueError:
        return None
    if u.scheme != "https" or u.username or u.password or port not in (None, 443) or u.hostname not in HOSTS[site]:
        return None
    return url.strip()


def _semaphore(site: str) -> asyncio.Semaphore:
    """One per site and event loop (a semaphore belongs to the loop it first waits on)."""
    loop = asyncio.get_running_loop()
    held = _sems.get(site)
    if held is None or held[0] is not loop:
        held = _sems[site] = (loop, asyncio.Semaphore(PER_SITE_CONCURRENCY))
    return held[1]


def _spend(q: deque, limit: int, window: float) -> bool:
    now = time.monotonic()
    while q and q[0] < now - window:
        q.popleft()
    if len(q) >= limit:
        return False
    q.append(now)
    return True


def charge_user(user_id: str) -> None:
    """A fresh search costs the user one from their budget (cached answers are free)."""
    limit, window = USER_SEARCHES
    if not _spend(_users.setdefault(user_id, deque()), limit, window):
        raise Busy("You've run many live-listing searches in a short time. Please try again in a few minutes.")


async def fetch(site: str, method: str, url: str, **kw) -> bytes:
    """One outbound request to an approved host, within the budgets, with the body capped in size."""
    if not safe_url(url, site):
        raise SiteUnavailable("not an approved address")
    if _blocked_until.get(site, 0) > time.monotonic():
        raise SiteUnavailable("resting after the site asked us to slow down")
    if not _spend(_global, GLOBAL_PER_HOUR, 3600):
        raise Busy("Live listings are busy. Please try again shortly.")
    async with _semaphore(site):
        for _hop in range(3):  # a redirect is followed only to an approved host of the same site, at most twice
            async with client().stream(method, url, **kw) as r:
                if r.status_code in (301, 302, 303, 307, 308):
                    url = safe_url(str(httpx.URL(url).join(r.headers.get("location", ""))), site)
                    if url is None:
                        raise SiteUnavailable(f"the site answered {r.status_code} to an unapproved address")
                    continue
                return await _body(site, r)
        raise SiteUnavailable("the site answered with too many redirects")


async def _body(site: str, r: httpx.Response) -> bytes:
    """The response body, if the site said yes and it is a sensible size. A 403/429/503 rests the site."""
    if r.status_code in (403, 429, 503):
        retry = r.headers.get("retry-after", "")
        _blocked_until[site] = time.monotonic() + (int(retry) if retry.isdigit() else BACKOFF_S)
        raise SiteUnavailable(f"the site answered {r.status_code}")
    if r.status_code != 200:
        raise SiteUnavailable(f"the site answered {r.status_code}")
    body = bytearray()
    async for chunk in r.aiter_bytes():
        body += chunk
        if len(body) > MAX_BYTES:
            raise SiteUnavailable("the answer was far larger than a search page")
    return bytes(body)
