"""Short-lived shared coordination (#1304). Never log credentials or retry an ambiguous write."""
from __future__ import annotations

import asyncio
import base64
import logging
import os
import re
from urllib.parse import unquote, urlsplit

from anyio.lowlevel import RunVar

_client = RunVar("tradeapp-redis-client", default=None)
_wake = RunVar("tradeapp-redis-wake", default=None)
_probe = RunVar("tradeapp-redis-probe", default=None)


def enabled() -> bool:
    return bool(os.environ.get("TRADEAPP_SCALE_REDIS_URL", "").strip())


def key(suffix: str) -> str:
    namespace = os.getenv("TRADEAPP_SCALE_NAMESPACE", "")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,47}", namespace):
        raise RuntimeError("Set a distinct TRADEAPP_SCALE_NAMESPACE for this environment")
    return f"tradeapp:{namespace}:v1:{suffix}"


def _options() -> dict:
    key("probe")
    try:
        parts = urlsplit(os.environ["TRADEAPP_SCALE_REDIS_URL"].strip())
        host, port = parts.hostname, parts.port
        if (not host or parts.scheme not in ("redis", "rediss") or parts.query or parts.fragment
                or parts.path not in ("", "/", "/0") or port == 0):
            raise ValueError
        local = host in ("localhost", "127.0.0.1", "::1")
        if not local and (parts.scheme != "rediss" or not parts.password):
            raise ValueError
        options = dict(host=host, port=port or 6379, username=unquote(parts.username or "") or None,
                       password=unquote(parts.password or "") or None, ssl=parts.scheme == "rediss")
        # Keep private trust on the two Redis pools. A process-wide CA override also
        # changes HTTPX verification for password sign-in and external services (#1320).
        encoded = os.getenv("CACHE_CERT_B64", "").strip()
        if encoded:
            if not options["ssl"]:
                raise ValueError
            pem = base64.b64decode("".join(encoded.split()), validate=True).decode("ascii").strip()
            if not pem.startswith("-----BEGIN CERTIFICATE-----") or not pem.endswith("-----END CERTIFICATE-----"):
                raise ValueError
            options["ssl_ca_data"] = pem
        return options
    except (KeyError, ValueError, UnicodeError):
        raise RuntimeError("Invalid scale store configuration. Remote Redis requires authenticated TLS.") from None


def redis_client():
    """One bounded connection pool per running event loop, with no transparent replay of Lua commands."""
    return _pooled(_client, 64, 2.0)


def wake_client():
    """Market consumers and the change listener. Long waits never occupy API or lease connections."""
    return _pooled(_wake, 5, 25.0)  # four market waits plus one subscription


def _pooled(slot, limit, read_timeout):
    current = slot.get()
    if current is None:
        from redis.asyncio import BlockingConnectionPool, Redis
        from redis.asyncio.connection import Connection, SSLConnection
        from redis.asyncio.retry import Retry
        from redis.backoff import NoBackoff

        opts = _options()
        connection = SSLConnection if opts.pop("ssl") else Connection
        pool = BlockingConnectionPool(
            connection_class=connection, **opts, max_connections=limit, timeout=1.0, decode_responses=True,
            socket_connect_timeout=1.0, socket_timeout=read_timeout, retry=Retry(NoBackoff(), 0), protocol=2,
        )
        current = Redis.from_pool(pool)
        slot.set(current)
    return current


async def _check() -> bool:
    try:
        async with asyncio.timeout(1.5):
            # Also prove writes work. A read-only replica can answer PING.
            return bool(await redis_client().set(key("health"), "1", ex=10))
    except Exception:
        return False  # silent-ok: reported as unavailable on readiness and blocks a configured startup


async def available() -> bool:
    if not enabled():
        return True
    loop = asyncio.get_running_loop()
    previous = _probe.get()
    if previous is None or (previous[1].done() and loop.time() - previous[0] >= 2):
        previous = (loop.time(), loop.create_task(_check()))
        _probe.set(previous)
    return await asyncio.shield(previous[1])


async def close() -> None:
    previous = _probe.get()
    _probe.set(None)
    if previous and not previous[1].done():
        previous[1].cancel()
        await asyncio.gather(previous[1], return_exceptions=True)
    clients = [slot.get() for slot in (_client, _wake) if slot.get() is not None]
    _client.set(None)
    _wake.set(None)
    await asyncio.gather(*(client.aclose() for client in clients))


async def heartbeat(role: str):
    """Presence only. Never infer throughput or successful deliveries from a live process."""
    failed = False
    while True:
        try:
            await redis_client().set(key("worker:" + role), "1", ex=30)
            failed = False
        except Exception:  # silent-ok: log once per outage, worker presence expires until the next success
            if not failed:
                logging.getLogger(__name__).warning("Worker heartbeat unavailable for %s", role)
            failed = True
        await asyncio.sleep(10)


async def workers():
    if not enabled():
        return None
    try:
        async with asyncio.timeout(1.5):
            client = redis_client()
            roles = ("market", "notifications", "schedules")
            async with client.pipeline(transaction=False) as pipe:
                pipe.mget([key("worker:" + role) for role in roles])
                pipe.zcard(key("{market-v1}:pending"))
                beats, reserved = await pipe.execute()
        return {"recent": dict(zip(roles, map(bool, beats))), "market_reserved": reserved}
    except Exception:
        return {"unavailable": True}  # silent-ok: missing readings are explicitly distinguished from zero
