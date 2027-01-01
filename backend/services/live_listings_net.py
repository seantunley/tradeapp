"""Outbound safety for live listings: who we call, how much, how big, and which links we hand to the app.

- Destinations: the sites' own hosts over HTTPS (and two fixed, non-redirecting Apify operations in cars_apify
  for the optional worker integration), and only the kind of host the use calls for (a search
  page or data service to fetch; the advert page for a link; the image host for a photo). A redirect is followed
  only to an approved host of the same site, at most twice; anything else is treated as unavailable. Proxy settings
  in the environment are ignored (trust_env=False): requests go straight to the approved hosts.
- Load, checked and charged on EVERY hop (a redirect is a request too), inside the per-site semaphore so queued work
  is checked when it actually runs: at most 2 requests in flight per site, a global hourly budget, and a site that
  answered 403/429/503 is left alone (its Retry-After honoured, in seconds or as a date, bounded to a day) with no
  further hop after the refusal. Fresh searches are budgeted per user and per dealership; inactive users are pruned.
- Response bodies are capped in size.
"""
from __future__ import annotations

import asyncio
import logging
import math
import os
import re
import time
from collections import Counter, deque
from contextvars import ContextVar
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Callable, Optional
from urllib.parse import urlsplit

import httpx

_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
PAGES = {"autotrader": {"www.autotrader.co.za"}, "webuycars": {"www.webuycars.co.za"}, "carscoza": {"www.cars.co.za"}}
IMAGES = {"autotrader": {"img.autotrader.co.za"}, "webuycars": {"photos.webuycars.co.za"},
          "carscoza": {"img-ik.cars.co.za"}}
FETCH = {**PAGES, "webuycars": PAGES["webuycars"] | {"appgateway.webuycars.co.za"}}  # WeBuyCars' own search service
HOSTS = {s: PAGES[s] | IMAGES[s] | FETCH[s] for s in PAGES}
MAX_BYTES = 4 * 1024 * 1024       # a search page is ~1 MB; anything far bigger is not what we expect
PER_SITE_CONCURRENCY = 2
GLOBAL_PER_HOUR = 600             # outbound requests, all sites together, redirects included
USER_SEARCHES = (30, 600)         # fresh (uncached) searches per user per 10 minutes: ten a site
DEALERSHIP_SEARCHES = (90, 600)   # ... and per dealership
ADVERT_PER_HOUR = GLOBAL_PER_HOUR // 2  # an advert's own page is read only while half the hour is left for searches
USER_ADVERTS = (100, 600)         # fresh advert pages per user per 10 minutes (#1529)
DEALERSHIP_ADVERTS = (200, 600)   # ... and per dealership
BACKOFF_S = 600                   # after 403/429/503 without Retry-After
MAX_BACKOFF_S = 24 * 3600         # the longest pause a site's Retry-After can ask for that we honour as given
_PAUSE_REASONS = {403: "forbidden", 429: "rate_limited", 503: "service_unavailable"}
_MAX_REDIRECTS = 2
MAX_TRACKED = 5000                # users or dealerships with a budget record; inactive ones are pruned past this

# The worker holds the shared lease for every page and redirect. Other callers have no lease.
market_lease: ContextVar[Optional[tuple]] = ContextVar("market_lease", default=None)


def queued() -> bool:
    return os.environ.get("MARKET_QUEUE_ENABLED", "").strip() == "1"


# Single-process mode keeps the original local controls.
_sems: dict[str, tuple[object, asyncio.Semaphore]] = {}
_global: deque = deque()
_budgets: dict[str, deque] = {}
_reserved: Counter = Counter()  # local queue entries, not yet charged
_blocked_until: dict[str, float] = {}
_http: Optional[httpx.AsyncClient] = None


class SiteUnavailable(Exception):
    """The site refused us, is resting after refusing us, or answered with something we don't accept."""


class Busy(Exception):
    """A budget is used up: try again shortly (the app shows the link to the site meanwhile)."""


class DailyLimit(Busy):
    """No more paid searches before the next SAST day."""


def client() -> httpx.AsyncClient:
    global _http
    if _http is None:
        # An open connection kept a minute (httpx: 5 seconds) saves its set-up on the next advert a dealer scrolls to.
        _http = httpx.AsyncClient(timeout=httpx.Timeout(12.0, connect=5.0), follow_redirects=False, trust_env=False,
                                  limits=httpx.Limits(max_connections=100, keepalive_expiry=60),
                                  headers={"User-Agent": _UA, "Accept-Language": "en-ZA,en;q=0.9"})
    return _http


async def aclose() -> None:
    global _http
    if _http is not None:
        await _http.aclose()
        _http = None


def safe_url(url, site: str, kind: str = "any") -> Optional[str]:
    """The URL if it is HTTPS on one of the site's own hosts of this `kind` ("page" for an advert link, "image" for
    a photo, "fetch" for what we request, "any"), with no credentials and the default port; else None."""
    if not isinstance(url, str) or len(url) > 2048:
        return None
    try:
        u = urlsplit(url.strip())
        port = u.port
    except ValueError:
        return None
    hosts = {"page": PAGES, "image": IMAGES, "fetch": FETCH, "any": HOSTS}[kind][site]
    if u.scheme != "https" or u.username or u.password or port not in (None, 443) or u.hostname not in hosts:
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


def _prune(window: float) -> None:
    if len(_budgets) <= MAX_TRACKED:
        return
    cutoff = time.monotonic() - window
    for key in [k for k, q in _budgets.items() if not q or q[-1] < cutoff]:
        del _budgets[key]


def _available(user_id: str, dealership_id: Optional[str], now: float) -> list[str]:
    checks = [(f"user:{user_id}", USER_SEARCHES, "You've")]
    if dealership_id:
        checks.append((f"dealership:{dealership_id}", DEALERSHIP_SEARCHES, "Your dealership has"))
    for key, (limit, window), who in checks:
        q = _budgets.get(key)
        while q and q[0] < now - window:
            q.popleft()
        if len(q or ()) + _reserved[key] >= limit:
            raise Busy(f"{who} run many live-listing searches in a short time. Please try again in a few minutes.")
    return [key for key, _, _ in checks]


def reserve_search(user_id: str, dealership_id: Optional[str]) -> Callable[[], None]:
    """Check before sharing the task. Two queued creators cannot promise the same last allowance."""
    keys = _available(user_id, dealership_id, time.monotonic())
    _reserved.update(keys)

    def release():
        # Idempotent: the done callback also covers cancellation before the task first runs.
        for key in keys:
            _reserved[key] -= 1
            if not _reserved[key]:
                del _reserved[key]
        keys.clear()

    return release


def charge_search(user_id: str, dealership_id: Optional[str]) -> None:
    """Charge both budgets at admission, or neither. Cache hits and joined reads are free."""
    now = time.monotonic()
    for key in _available(user_id, dealership_id, now):
        _budgets.setdefault(key, deque()).append(now)
    _prune(max(USER_SEARCHES[1], DEALERSHIP_SEARCHES[1]))


def charge_advert(user_id: str, dealership_id: Optional[str]) -> bool:
    """Charge one fresh advert page to both allowances, or neither. Apart from the search budgets, so details never
    cost a dealer a search."""
    now = time.monotonic()
    checks = [(f"advert:user:{user_id}", USER_ADVERTS)]
    if dealership_id:
        checks.append((f"advert:dealership:{dealership_id}", DEALERSHIP_ADVERTS))
    for key, (limit, window) in checks:
        q = _budgets.get(key)
        while q and q[0] < now - window:
            q.popleft()
        if len(q or ()) >= limit:
            return False
    for key, _ in checks:
        _budgets.setdefault(key, deque()).append(now)
    _prune(max(USER_ADVERTS[1], DEALERSHIP_ADVERTS[1]))
    return True


def retry_after(value: Optional[str]) -> float:
    """Seconds to rest from a Retry-After header: seconds or an HTTP date, bounded to [1 s, a day]; else BACKOFF_S."""
    value = (value or "").strip()
    try:
        seconds = float(int(value)) if value.isdigit() else \
            (parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()
    except (TypeError, ValueError, IndexError, OverflowError):
        return BACKOFF_S
    return min(MAX_BACKOFF_S, max(1.0, seconds))


_log = logging.getLogger(__name__)


def enable_worker_diagnostics(redaction: logging.Filter) -> None:
    """The standalone worker may have only governance's in-memory handler and no console."""
    if any(isinstance(h, logging.StreamHandler) for h in (*_log.handlers, *logging.getLogger().handlers)):
        return
    handler = logging.StreamHandler()
    handler.setLevel(logging.WARNING)
    handler.addFilter(redaction)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    _log.addHandler(handler)


def _report_http(site: str, r: httpx.Response, reason: Optional[str] = None, delay: Optional[float] = None) -> None:
    """Report a failure or an explicit challenge, including on an otherwise successful hop."""
    # Never include the request URL, response text, exception text or arbitrary headers.
    headers = r.headers
    signal = "none"
    if headers.get("cf-mitigated") == "challenge":
        signal = "cf_challenge"
    elif headers.get("x-amzn-waf-action") in ("captcha", "challenge"):
        signal = "waf_" + headers["x-amzn-waf-action"]
    if reason is None:
        if signal == "none":
            return
        reason = "provider_challenge"
    ray = headers.get("cf-ray", "")
    if not re.fullmatch(r"[a-fA-F0-9]{16,32}(?:-[A-Z]{3})?", ray):
        ray = "-"
    request_id = headers.get("x-request-id", "")
    if not re.fullmatch(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}", request_id):
        request_id = "-"
    _log.warning(
        "market_http provider=%s status=%d reason=%s signal=%s retry_after_present=%s "
        "pause_seconds=%d cf_ray=%s request_id=%s",
        site, r.status_code, reason, signal, "retry-after" in headers, math.ceil(delay or 0), ray, request_id,
    )


async def fetch(site: str, method: str, url: str, *, hourly: Optional[int] = None, **kw) -> bytes:
    """One request to an approved host, within the budgets, with the body capped in size. Every hop (redirects too)
    is checked against the site's rest period and charged to the global budget when it is about to be sent.
    `hourly`: a lower ceiling on that budget, for reads that must leave the rest to searches."""
    hourly = hourly or GLOBAL_PER_HOUR
    if not safe_url(url, site, "fetch"):
        raise SiteUnavailable("not an approved address")
    async with _semaphore(site):
        for hop in range(_MAX_REDIRECTS + 1):
            if queued():
                from services import market_queue
                await market_queue.before_hop(site, hourly)
            else:
                if _blocked_until.get(site, 0) > time.monotonic():
                    raise SiteUnavailable("resting after the site asked us to slow down")
                if not _spend(_global, hourly, 3600):
                    raise Busy("Live listings are busy. Please try again shortly.")
            try:
                async with client().stream(method, url, **kw) as r:
                    if r.status_code in (301, 302, 303, 307, 308):
                        url = safe_url(str(httpx.URL(url).join(r.headers.get("location", ""))), site, "fetch")
                        if url is None:
                            _report_http(site, r, "redirect_rejected")
                            raise SiteUnavailable(f"the site answered {r.status_code} to an unapproved address")
                        if hop == _MAX_REDIRECTS:
                            _report_http(site, r, "redirect_limit")
                            break
                        _report_http(site, r)
                        continue
                    return await _body(site, r)
            except httpx.TransportError as exc:
                _log.warning("market_transport provider=%s error=%s", site, type(exc).__name__)
                raise
        raise SiteUnavailable("the site answered with too many redirects")


async def _body(site: str, r: httpx.Response, *, expected: int = 200) -> bytes:
    """The response body, if the site said yes and it is a sensible size. A 403/429/503 rests the site."""
    pause_reason = _PAUSE_REASONS.get(r.status_code)
    if pause_reason:
        delay = retry_after(r.headers.get("retry-after"))
        _report_http(site, r, pause_reason, delay)
        if queued():
            from services import market_queue
            await market_queue.pause(site, delay)
        else:
            _blocked_until[site] = time.monotonic() + delay
        raise SiteUnavailable(f"the site answered {r.status_code}")
    _report_http(site, r, "http_error" if r.status_code != expected else None)
    if r.status_code != expected:
        raise SiteUnavailable(f"the site answered {r.status_code}")
    body = bytearray()
    async for chunk in r.aiter_bytes():
        body += chunk
        if len(body) > MAX_BYTES:
            raise SiteUnavailable("the answer was far larger than a search page")
    return bytes(body)
