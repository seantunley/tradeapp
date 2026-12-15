"""On-demand, account-scoped Worker aggregates. Never read logs or return provider errors."""
from __future__ import annotations

import asyncio
import hashlib
import math
import os
import re
import time
from datetime import datetime, timezone

import httpx

_QUERY = """query ($account: String!, $start: Time!, $end: Time!, $name: String!) {
  viewer { accounts(filter: {accountTag: $account}) {
    workersInvocationsAdaptive(limit: 1, filter: {
      scriptName: $name, datetime_geq: $start, datetime_lt: $end
    }) { sum { requests errors subrequests } quantiles { cpuTimeP99 } }
  } }
}"""
_lock = asyncio.Lock()
_cache: tuple[bytes, float, dict] | None = None


def _iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat().replace("+00:00", "Z")


def _read(payload):
    if payload.get("errors"):
        return {"status": "unavailable"}
    return worker_totals(payload["data"]["viewer"]["accounts"][0]["workersInvocationsAdaptive"])


def worker_totals(rows):
    if rows == []:
        return {"status": "no_data"}
    sums = rows[0]["sum"]
    numbers = {k: sums[k] for k in ("requests", "errors", "subrequests")}
    if not all(type(n) in (int, float) and math.isfinite(n) and n >= 0 for n in numbers.values()):
        return {"status": "unavailable"}
    # Worker CPU time is reported in microseconds. It excludes time awaiting the origin.
    cpu = (rows[0].get("quantiles") or {}).get("cpuTimeP99")
    return {"status": "available", **numbers,
            "cpu_p99_ms": cpu / 1000 if type(cpu) in (int, float) and math.isfinite(cpu) and cpu >= 0 else None}


async def worker_metrics() -> dict:
    global _cache
    account = os.getenv("OPS_CF_ACCOUNT_ID", "").strip()
    script = os.getenv("OPS_CF_WORKER", "").strip()
    token = os.getenv("OPS_CF_ANALYTICS_TOKEN", "").strip()
    if not (account and script and token):
        return {"status": "not_configured"}
    if not re.fullmatch("[0-9a-fA-F]{32}", account) or not re.fullmatch("[A-Za-z0-9_-]{1,128}", script):
        return {"status": "invalid_configuration"}
    identity = hashlib.sha256((account + "/" + script + "/" + token).encode()).digest()
    async with _lock:
        if _cache and _cache[0] == identity and time.monotonic() - _cache[1] < 60:
            return _cache[2]
        end = int(time.time() // 60) * 60
        window = {"start": _iso(end - 900), "end": _iso(end)}
        try:
            async with asyncio.timeout(4), httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
                response = await client.post("https://api.cloudflare.com/client/v4/graphql",
                    json={"query": _QUERY, "variables": {**window, "account": account, "name": script}},
                    headers={"Authorization": "Bearer " + token}, extensions={"ops_analytics": True})
                response.raise_for_status()
                result = _read(response.json())
        except (TimeoutError, httpx.HTTPError, LookupError, ValueError, TypeError, AttributeError, OverflowError):
            result = {"status": "unavailable"}
        result = {**result, **window}
        _cache = (identity, time.monotonic(), result)
        return result
