"""Operator-configured health endpoints only; never invoke paid business APIs."""
import asyncio
import json
import os
import re
import time
from urllib.parse import urlsplit

import httpx

from core.operations_catalogue import CATALOGUE, planned

# Measured elsewhere (the request meter and the database probe) or not a server-side service.
DEFAULT_SERVICES = tuple(s["id"] for s in CATALOGUE if s["id"] not in ("api", "database", "web", "mobile"))
_PLANNED = {s["id"]: s for s in CATALOGUE}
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


async def provider_health(*, allow_probes: bool = True):
    global _cache
    if not allow_probes:
        # A configured HTTPS probe may itself query the business DB. Passive
        # traffic metrics and certificates are still collected elsewhere.
        endpoints, invalid = configured_probes()
        services = [{"id": key, "status": "planned", "source": "not built yet", "needs": _PLANNED[key]["needs"]}
                    if planned(_PLANNED[key]) else {"id": key, "status": "unknown", "source": "not monitored"}
                    for key in DEFAULT_SERVICES if key not in endpoints]
        services.extend({"id": key, "status": "unknown", "source": "HTTPS probe on demand in economy mode"}
                        for key in endpoints)
        if invalid:
            services.append({"id": "probe_configuration", "status": "failed", "source": "invalid configuration"})
        return services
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
                return {"id": service, "status": "healthy" if 200 <= code < 300 else "failed", "checked_at": time.time(),
                        "source": "configured HTTPS probe", "latency_ms": round((time.monotonic()-start)*1000, 2)}
            except (httpx.HTTPError, asyncio.TimeoutError):
                return {"id": service, "status": "failed", "source": "configured HTTPS probe", "checked_at": time.time()}
        checked = []
        if endpoints:
            # Avoid constructing a TLS client on passive installations with no configured HTTPS checks.
            async with httpx.AsyncClient(timeout=2, follow_redirects=False, trust_env=False,
                                         limits=httpx.Limits(max_connections=5)) as http:
                checked = await asyncio.gather(*(check(key, value, http) for key, value in endpoints.items()))
        services = [{"id": key, "status": "planned", "source": "not built yet", "needs": _PLANNED[key]["needs"]}
                    if planned(_PLANNED[key]) else {"id": key, "status": "unknown", "source": "not monitored"}
                    for key in DEFAULT_SERVICES if key not in endpoints] + checked
        if invalid:
            services.append({"id": "probe_configuration", "status": "failed", "source": "invalid configuration"})
        _cache = (time.monotonic(), services)
        return services
