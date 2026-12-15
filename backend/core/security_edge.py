"""Read-only, hostname-scoped security analytics. Never return provider payloads or credentials."""
from __future__ import annotations

import asyncio
import hashlib
import os
import re
import time
from collections import Counter
from datetime import datetime, timezone

import httpx

_ENDPOINT = "https://api.cloudflare.com/client/v4/graphql"
_LIMIT = 1000
# Separate queries keep a missing entitlement or unsupported field from hiding the other feeds.
_QUERY = """query Security($zone: String!, $host: String!, $start: Time!, $end: Time!) {
 viewer { zones(filter: {zoneTag: $zone}) { rows: %s(
  filter: {datetime_geq: $start, datetime_lt: $end, clientRequestHTTPHost: $host %s}
  limit: 1000 orderBy: [%s]) { %s }
 } }
}"""
_HINTS = ('requestSource: "eyeball", OR: ['
          '{userAgent_like: "%GPTBot%"}, {userAgent_like: "%ClaudeBot%"}, '
          '{userAgent_like: "%PerplexityBot%"}, {userAgent_like: "%OAI-SearchBot%"}]')
_QUERIES = {
    "firewall": _QUERY % ("firewallEventsAdaptive", "", "datetime_DESC", "action source datetime"),
    "traffic": _QUERY % ("httpRequestsAdaptiveGroups", 'requestSource: "eyeball"', "datetimeMinute_DESC",
                         "count dimensions { datetimeMinute }"),
    "crawlers": _QUERY % ("httpRequestsAdaptiveGroups", _HINTS, "datetimeMinute_DESC",
                          "count dimensions { datetimeMinute edgeResponseStatus }"),
}
_cache: dict[bool, tuple[bytes, float, dict]] = {}
_lock = asyncio.Lock()


def _decode(kind, payload, lo, hi):
    if payload.get("errors"):
        raise ValueError("Analytics unavailable")
    rows = payload["data"]["viewer"]["zones"][0]["rows"]
    if not isinstance(rows, list):
        raise ValueError("Missing readings")
    buckets = Counter()
    for row in rows:
        firewall = kind == "firewall"
        raw = row["datetime"] if firewall else row["dimensions"]["datetimeMinute"]
        date = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if date.tzinfo is None or not lo <= date.timestamp() < hi:
            raise ValueError("Invalid interval")
        if firewall:
            action = row["action"].lower()
            source = row["source"].lower()
            key = "edge_block" if action == "block" else (
                "challenge" if action in {"challenge", "jschallenge", "managed_challenge", "managedchallenge"}
                else "other")
            if source in {"l7ddos", "ddos"}:
                buckets[int(date.timestamp() // 60) * 60, "ddos"] += 1
            n = 1
        else:
            n = row["count"]
            if type(n) is not int or not 0 <= n <= 2**53 - 1:
                raise ValueError("Invalid count")
            key = "requests"
            if kind == "crawlers":
                code = int(row["dimensions"]["edgeResponseStatus"])
                key = "crawler_denied" if code in (403, 429) else (
                    "crawler_ok" if 200 <= code < 400 else "crawler_other")
        buckets[int(date.timestamp() // 60) * 60, key] += n
    return {"status": "limited" if len(rows) >= _LIMIT else "sampled" if rows else "empty",
            "points": [[at, code, n] for (at, code), n in sorted(buckets.items())]}


async def _fetch(client, kind, params, lo, hi):
    try:
        r = await client.post(_ENDPOINT, json={"query": _QUERIES[kind], "variables": params},
                              extensions={"ops_analytics": True})
        r.raise_for_status()
        if len(r.content) > 512_000:
            raise ValueError("Response too large")
        return _decode(kind, r.json(), lo, hi)
    except (httpx.HTTPError, ValueError, LookupError, AttributeError, OverflowError, TypeError, OSError):
        return {"status": "unavailable", "points": []}


def _settings():
    zone = os.getenv("OPS_CF_ZONE_ID", "").strip()
    host = os.getenv("OPS_CF_SECURITY_HOST", "").strip().lower()
    token = os.getenv("OPS_CF_SECURITY_TOKEN", "").strip()
    return zone, host, token


def missing_inputs():
    return [label for label, value in zip(("zone", "host", "token"), _settings()) if not value]


def zone_unconfigured() -> bool:
    """Even one configured value means the operator intends to use the domain feed."""
    return not any(_settings())


async def read_edge(replay: bool, end: int) -> dict:
    zone, host, token = _settings()
    if not (host and zone and token):
        return {"status": "not_configured"}
    if not re.fullmatch(r"[a-fA-F0-9]{32}", zone) or not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,251}[a-z0-9]", host):
        return {"status": "invalid_configuration"}
    key = hashlib.sha256(f"{zone}/{host}/{token}".encode()).digest()
    async with _lock:
        existing = _cache.get(replay)
        if existing and key == existing[0] and time.monotonic() - existing[1] < 60:
            return existing[2]
        # Leave the provider its latest partial minute. Freeze the complete window for this read.
        hi = (end // 60) * 60
        lo = hi - (86400 if replay else 900)
        params = {"zone": zone, "host": host, "start": _iso(lo), "end": _iso(hi)}
        async with httpx.AsyncClient(headers={"Authorization": f"Bearer {token}"}, trust_env=False,
                                     follow_redirects=False, timeout=3) as client:
            rows = await asyncio.gather(*(_fetch(client, k, params, lo, hi) for k in _QUERIES))
        result = {"status": "connected", "start": lo, "end": hi, **dict(zip(_QUERIES, rows))}
        _cache[replay] = key, time.monotonic(), result
        return result


def _iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat().replace("+00:00", "Z")
