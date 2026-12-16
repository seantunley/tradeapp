"""Development only. Read Worker aggregates without requesting event logs or a zone."""
from __future__ import annotations

import asyncio
import hashlib
import os
import re
import time
from datetime import datetime, timezone

import httpx

from core import config, security_edge
from core.ops_edge import worker_totals

_GRAPH = """query ($account: String!, $start: Time!, $end: Time!, $name: String!, $middle: Time!) {
  viewer { accounts(filter: {accountTag: $account}) {
    window: workersInvocationsAdaptive(limit: 1, filter: {
      scriptName: $name, datetime_geq: $middle, datetime_lt: $end
    }) { sum { requests errors subrequests } quantiles { cpuTimeP99 } }
    workersInvocationsAdaptive(limit: 31, filter: {
      scriptName: $name, datetime_geq: $start, datetime_lt: $end
    }) { dimensions { datetimeMinute } sum { requests errors subrequests } }
  } }
}"""
_KINDS = {"passed", "api", "auth", "sensitive", "screened", "unavailable", "proxy_missing", "ip_missing"}
_MAX_DECISIONS = 15 * len(_KINDS)
_DECISIONS = """SELECT toUnixTimestamp(toStartOfInterval(timestamp, INTERVAL '1' MINUTE)) AS minute_key,
       blob1 AS decision, SUM(_sample_interval) AS total, MAX(_sample_interval) AS weight
FROM tradeapp_test_decisions_v1
WHERE index1 = 'dev-v1' AND timestamp >= toDateTime('{start}') AND timestamp < toDateTime('{end}')
GROUP BY minute_key, decision LIMIT {limit} FORMAT JSON"""
_cache = None
_lock = asyncio.Lock()


def _count(value):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,13}", value):
        value = int(value)
    if type(value) not in (int, float) or not 0 <= value <= 10**12 or value != int(value):
        raise ValueError("Invalid counter")
    return int(value)


def _traffic(payload, end):
    if payload.get("errors"):
        raise ValueError("Incomplete Worker reading")
    account, = payload["data"]["viewer"]["accounts"]
    rows = account["workersInvocationsAdaptive"]
    window = account["window"]
    if not isinstance(rows, list) or len(rows) > 30 or not isinstance(window, list) or len(window) > 1:
        raise ValueError("Invalid Worker window")
    summary = worker_totals(window)
    minutes = {}
    for row in rows:
        instant = datetime.fromisoformat(row["dimensions"]["datetimeMinute"].replace("Z", "+00:00"))
        if instant.tzinfo is None or instant.microsecond:
            raise ValueError("Missing time zone or fractional minute")
        at = int(instant.timestamp())
        if not end - 1800 <= at < end or at % 60 or at in minutes:
            raise ValueError("Invalid minute")
        minutes[at] = [_count(row["sum"][k]) for k in ("requests", "errors")]
    if summary["status"] == "available":
        for key in ("requests", "errors", "subrequests"):
            summary[key] = _count(summary[key])
    if summary["status"] == "unavailable":
        raise ValueError("Invalid aggregate")
    return {**summary, "minutes": [[k, *minutes[k]] for k in sorted(minutes)]}


def _decisions(payload, end):
    rows = payload["data"]
    if (payload.get("errors") or not isinstance(rows, list) or len(rows) > _MAX_DECISIONS
            or _count(payload["rows"]) != len(rows)):
        raise ValueError("Invalid decision window")
    points = {}
    sampled = False
    for row in rows:
        at, kind = _count(row["minute_key"]), row["decision"]
        if kind not in _KINDS or not end - 900 <= at < end or at % 60 or (at, kind) in points:
            raise ValueError("Invalid decision bucket")
        weight, total = _count(row["weight"]), _count(row["total"])
        if not 1 <= weight <= total:
            raise ValueError("Invalid sampling weight")
        sampled |= weight > 1
        points[(at, kind)] = total
    return {"status": "available" if points else "no_data", "sampled": sampled,
            "points": [[at, kind, points[(at, kind)]] for at, kind in sorted(points)]}


async def _read(client, path, decode, end, **kwargs):
    try:
        async with asyncio.timeout(2.5):
            response = await client.post("https://api.cloudflare.com/client/v4/" + path,
                                         extensions={"ops_analytics": True}, **kwargs)
            response.raise_for_status()
            if len(response.content) > 65536:
                raise ValueError("Response too large")
            return decode(response.json(), end)
    except (TimeoutError, httpx.HTTPError, LookupError, AttributeError, ValueError, TypeError, OverflowError, OSError):
        return {"status": "unavailable"}


def _iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat().replace("+00:00", "Z")


async def for_wall(replay, end):
    global _cache
    # A partial or broken zone configuration must stay visible. Production always
    # uses the domain feed, including when its configuration is missing.
    if replay or config.APP_STAGE != "development" or not security_edge.zone_unconfigured():
        return None
    account = os.getenv("OPS_CF_ACCOUNT_ID", "").strip()
    script = os.getenv("OPS_CF_WORKER", "").strip()
    token = os.getenv("OPS_CF_ANALYTICS_TOKEN", "").strip()
    if script != "tradeapp-test":
        return None
    hi = end // 60 * 60
    base = {"start": hi - 900, "end": hi}
    if not re.fullmatch("[a-fA-F0-9]{32}", account) or not token:
        missing = {"status": "not_configured"}
        return {**base, "traffic": missing, "decisions": missing}
    key = hashlib.sha256(f"{account}/{script}/{token}".encode()).digest()
    async with _lock:
        if _cache and _cache[0] == key and time.monotonic() - _cache[1] < 60:
            return _cache[2]
        variables = {"account": account, "name": script, "start": _iso(hi - 1800),
                     "middle": _iso(hi - 900), "end": _iso(hi)}
        sql = _DECISIONS.format(limit=_MAX_DECISIONS + 1, start=variables["middle"][:19].replace("T", " "),
                                end=variables["end"][:19].replace("T", " "))
        async with httpx.AsyncClient(headers={"Authorization": "Bearer " + token}, timeout=2,
                                     trust_env=False, follow_redirects=False) as client:
            traffic, decisions = await asyncio.gather(
                _read(client, "graphql", _traffic, hi, json={"query": _GRAPH, "variables": variables}),
                _read(client, f"accounts/{account}/analytics_engine/sql", _decisions, hi,
                      content=sql, headers={"Content-Type": "text/plain"}))
        result = {**base, "traffic": traffic, "decisions": decisions}
        _cache = key, time.monotonic(), result
        return result
