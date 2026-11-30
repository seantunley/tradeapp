"""Run on an independent always-on host, not inside TradeApp.
Checks a fixed operator-provided HTTPS readiness endpoint and sends transition alerts.
A restart intentionally begins in unknown state; receiver deduplicates event IDs.
"""
import asyncio
import os
import uuid
from urllib.parse import urlsplit

import httpx


async def watch():
    target = os.environ["OPS_WATCHDOG_TARGET"]
    webhook = os.environ["OPS_ALERT_WEBHOOK_URL"]
    secret = os.environ["OPS_ALERT_WEBHOOK_TOKEN"]
    for url in (target, webhook):
        parsed = urlsplit(url)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError("HTTPS endpoint required")
    previous = None
    pending = None
    async with httpx.AsyncClient(timeout=3, follow_redirects=False, trust_env=False) as http:
        while True:
            try:
                async with asyncio.timeout(5):
                    async with http.stream("GET", target) as response:
                        healthy = response.status_code == 200
            except (httpx.HTTPError, TimeoutError):
                healthy = False
            if healthy != previous:
                previous = healthy
                pending = {"id": uuid.uuid4().hex, "service": "external_readiness",
                           "severity": "P4" if healthy else "P0",
                           "message": "Readiness restored" if healthy else "External readiness failed"}
            if pending:
                try:
                    async with asyncio.timeout(5):
                        async with http.stream("POST", webhook, json=pending, headers={
                            "Authorization": "Bearer " + secret, "Idempotency-Key": pending["id"]
                        }) as response:
                            if 200 <= response.status_code < 300:
                                pending = None
                except (httpx.HTTPError, TimeoutError):
                    pass
            await asyncio.sleep(5)


if __name__ == "__main__":
    asyncio.run(watch())
