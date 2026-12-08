"""Optional, read-only Vercel deployment inventory. No mutation credentials required."""
import asyncio
import os
import time
import re

import httpx

_cache = None
_lock = asyncio.Lock()


async def deployments():
    global _cache
    token = os.getenv("OPS_VERCEL_TOKEN")
    project = os.getenv("OPS_VERCEL_PROJECT_ID")
    team = os.getenv("OPS_VERCEL_TEAM_ID")
    if not token or not project:
        return {"status": "not_configured", "items": []}
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", project) or (team and not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", team)):
        return {"status": "invalid_configuration", "items": []}
    async with _lock:
        if _cache and time.monotonic() - _cache[0] < 60:
            return _cache[1]
        params = {"projectId": project, "limit": 20}
        if team:
            params["teamId"] = team
        try:
            async with asyncio.timeout(3):
                async with httpx.AsyncClient(timeout=2, follow_redirects=False, trust_env=False) as http:
                    response = await http.get("https://api.vercel.com/v6/deployments", params=params,
                                              headers={"Authorization": "Bearer " + token})
                    response.raise_for_status()
                    rows = response.json()["deployments"]
                    items = [{"id": str(row.get("uid", ""))[:128],
                              "state": str(row.get("readyState", "UNKNOWN"))[:40],
                              "created_at_ms": row.get("created"),
                              "target": str(row.get("target") or "preview")[:40]}
                             for row in rows[:20]]
            result = {"status": "available", "items": items}
        except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
            result = {"status": "unavailable", "items": []}
        _cache = (time.monotonic(), result)
        return result
