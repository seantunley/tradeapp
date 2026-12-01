"""Is this server ready to take traffic? The authoritative answer (HA-03) for the load balancer and the watchdog,
replacing a bare database ping (review of #38, P1-3):

    started     the startup sequence finished (server.py sets it last)
    draining    shutdown has begun (server.py sets it first): stop sending traffic here
    database    writable / read_only (a replica, or a read-only role or session) / unreachable / timeout
    schema      present / missing: the app's own tables exist in the database it is connected to

Ready only when started, not draining, the database writable and the schema present, all within TIMEOUT. /live
stays the separate "the process answers" check; the console's database card is connectivity, not readiness.
"""
from __future__ import annotations

import asyncio

from core.db import client, db

TIMEOUT = 2.0
STATE = {"started": False, "draining": False}


async def _database_state() -> tuple[str, str]:
    pool = await client._pool.get()
    async with pool.acquire(timeout=1) as conn:
        row = await conn.fetchrow("""SELECT pg_is_in_recovery() AS replica,
            current_setting('transaction_read_only') = 'on' AS read_only, to_regclass($1) IS NOT NULL AS has_users""",
                                  db.users._tbl)  # the docstore's table for the users collection
    return ("read_only" if row["replica"] or row["read_only"] else "writable",
            "present" if row["has_users"] else "missing")


async def check() -> dict:
    checks = {"started": STATE["started"], "draining": STATE["draining"], "database": "unknown", "schema": "unknown"}
    try:
        checks["database"], checks["schema"] = await asyncio.wait_for(_database_state(), TIMEOUT)
    except asyncio.TimeoutError:
        checks["database"] = "timeout"
    except Exception:
        checks["database"] = "unreachable"
    ready = (checks["started"] and not checks["draining"] and checks["database"] == "writable"
             and checks["schema"] == "present")
    return {"ready": ready, "checks": checks}
