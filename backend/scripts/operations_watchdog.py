"""Run on an independent always-on host, not inside TradeApp.
Checks a fixed operator-provided HTTPS readiness endpoint and sends transition alerts.
A restart intentionally begins in unknown state; receiver deduplicates event IDs.
"""
import asyncio
import json
import os
import uuid
from collections import deque
from pathlib import Path
from urllib.parse import urlsplit

import httpx


FAILURES_TO_ALERT = 2  # checks in a row (5 s apart) that must fail before anyone is paged


def transition(healthy: bool, failures_before: int, alerted: bool) -> dict | None:
    """The alert this check result calls for, if any: a P0 once FAILURES_TO_ALERT checks in a row have failed, and
    "restored" only after a failure was reported (never just because the watchdog started)."""
    if not healthy and not alerted and failures_before + 1 >= FAILURES_TO_ALERT:
        return {"severity": "P0", "message": f"External readiness failed {FAILURES_TO_ALERT} checks in a row"}
    if healthy and alerted:
        return {"severity": "P4", "message": "Readiness restored"}
    return None


def load(path: Path) -> dict:
    try:
        got = json.loads(path.read_text(encoding="utf-8"))
        return {"alerted": bool(got.get("alerted")), "pending": list(got.get("pending") or [])}
    except (OSError, ValueError):
        return {"alerted": False, "pending": []}


def save(path: Path, alerted: bool, pending) -> None:
    """Written whole to a temporary file, then moved into place, so a crash mid-write never loses the state."""
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps({"alerted": alerted, "pending": list(pending)}), encoding="utf-8")
    os.replace(tmp, path)


async def watch():
    target = os.environ["OPS_WATCHDOG_TARGET"]
    webhook = os.environ["OPS_ALERT_WEBHOOK_URL"]
    secret = os.environ["OPS_ALERT_WEBHOOK_TOKEN"]
    for url in (target, webhook):
        parsed = urlsplit(url)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError("HTTPS endpoint required")
    state_file = Path(os.environ.get("OPS_WATCHDOG_STATE") or "watchdog-state.json")
    state = load(state_file)
    alerted = state["alerted"]  # a failure has been reported, so a recovery is worth reporting
    failures = 0
    pending = deque(state["pending"])  # unsent alerts survive a restart; none is dropped
    async with httpx.AsyncClient(timeout=3, follow_redirects=False, trust_env=False) as http:
        while True:
            try:
                async with asyncio.timeout(5):
                    async with http.stream("GET", target) as response:
                        healthy = response.status_code == 200
            except (httpx.HTTPError, TimeoutError):
                healthy = False
            event = transition(healthy, failures, alerted)
            failures = 0 if healthy else failures + 1
            if event:
                alerted = event["severity"] == "P0"
                pending.append({"id": uuid.uuid4().hex, "service": "external_readiness", **event})
                save(state_file, alerted, pending)
            if pending:
                event = pending[0]
                try:
                    async with asyncio.timeout(5):
                        async with http.stream("POST", webhook, json=event, headers={
                            "Authorization": "Bearer " + secret, "Idempotency-Key": event["id"]
                        }) as response:
                            if 200 <= response.status_code < 300:
                                pending.popleft()
                                save(state_file, alerted, pending)
                except (httpx.HTTPError, TimeoutError):
                    pass
            await asyncio.sleep(5)


if __name__ == "__main__":
    asyncio.run(watch())
