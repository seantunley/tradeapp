"""Operator-configured health endpoints only; never invoke paid business APIs."""
import asyncio
import json
import os
import re
import time
from urllib.parse import urlsplit

import httpx

DEFAULT_SERVICES = ("replication", "secondary_host", "external_monitor", "background_jobs",
                    "storage", "authentication", "billing", "payments", "webhooks",
                    "vehicle_reports", "email", "push", "ai", "deployment")
_cache = None
_lock = asyncio.Lock()


def configured_probes():
    raw = os.getenv("OPS_HEALTH_ENDPOINTS", "")
    if not raw:
        return {}, False
    try:
        parsed = json.loads(raw)
        if not isinstance(parsed, dict) or len(parsed) > 20:
            raise ValueError
        for key, value in parsed.items():
            if not re.fullmatch(r"[a-z][a-z0-9_]{0,39}", key) or key in ("api", "database", "heartbeat"):
                raise ValueError
            if not isinstance(value, str) or len(value) > 512:
                raise ValueError
            url = urlsplit(value)
            if url.scheme != "https" or not url.hostname or url.username or url.password or url.fragment:
                raise ValueError
        return parsed, False
    except (ValueError, TypeError):
        return {}, True


async def provider_health():
    global _cache
    async with _lock:
        if _cache and time.monotonic() - _cache[0] < 15:
            return _cache[1]
        endpoints, invalid = configured_probes()
        async def check(service, endpoint, http):
            start = time.monotonic()
            try:
                # No response body is read or returned. No credentials, redirects or caller-supplied URLs.
                async with asyncio.timeout(3):
                    async with http.stream("GET", endpoint) as response:
                        code = response.status_code
                return {"id": service, "status": "healthy" if 200 <= code < 300 else "failed",
                        "source": "configured HTTPS probe", "latency_ms": round((time.monotonic()-start)*1000, 2)}
            except (httpx.HTTPError, asyncio.TimeoutError):
                return {"id": service, "status": "failed", "source": "configured HTTPS probe"}
        async with httpx.AsyncClient(timeout=2, follow_redirects=False, trust_env=False,
                                     limits=httpx.Limits(max_connections=5)) as http:
            checked = await asyncio.gather(*(check(key, value, http) for key,value in endpoints.items()))
        services = [{"id": key, "status": "unknown", "source": "not monitored"}
                    for key in DEFAULT_SERVICES if key not in endpoints] + checked
        if invalid:
            services.append({"id": "probe_configuration", "status": "failed", "source": "invalid configuration"})
        _cache = (time.monotonic(), services)
        return services
