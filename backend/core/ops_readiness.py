"""Is this server ready to take traffic? The readiness answer for the load balancer and the watchdog, replacing a
bare database ping (review of #38, P1-3):

    started     the startup sequence finished (server.py sets it last)
    draining    shutdown has begun (server.py sets it first): stop sending traffic here. Checked again after the
                database check, so a drain that begins while it runs is not answered "ready"
    database    writable / read_only (a replica, or a read-only role or session) / not_permitted (the role can't
                write the app's tables: a guarded write, rolled back, proves it) / unreachable / timeout
    schema      present / missing: every table the app needs (REQUIRED) exists in the database it is connected to

Ready only when started, not draining, the database writable and the schema present, all within TIMEOUT. /live
stays the separate "the process answers" check; the console's database card is connectivity, not readiness.

Not yet proven here (logged, #39/#112): that this is the current writer after a failover (a fencing epoch), and
the deployment's schema manifest. So this is readiness for one server, not a claim that HA-03 is complete.
"""
from __future__ import annotations

import asyncio

from core.db import client, db
from core.economy import connection_budget, diagnostic_budget

TIMEOUT = 2.0
STATE = {"started": False, "draining": False}
REQUIRED = ("users", "dealerships", "submissions")  # without these the app can't serve a single request


async def _database_state() -> tuple[str, str]:
    tables = [db[name]._tbl for name in REQUIRED]  # the docstore's table for each collection
    pool = await client._pool.get()
    async with pool.acquire(timeout=connection_budget(1)) as conn:
        row = await conn.fetchrow("""SELECT pg_is_in_recovery() AS replica,
            current_setting('transaction_read_only') = 'on' AS read_only,
            bool_and(to_regclass(t) IS NOT NULL) AS schema FROM unnest($1::text[]) t""", tables)
        if not row["schema"]:
            return ("read_only" if row["replica"] or row["read_only"] else "writable"), "missing"
        if row["replica"] or row["read_only"]:
            return "read_only", "present"
        try:  # a guarded write that changes nothing and is rolled back: the role really can write
            async with conn.transaction():
                await conn.execute(f"UPDATE {tables[0]} SET doc = doc WHERE false")
                raise _RolledBack()
        except _RolledBack:
            pass
        except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
            return "not_permitted", "present"
    return "writable", "present"


class _RolledBack(Exception):
    pass


async def check() -> dict:
    checks = {"started": STATE["started"], "draining": STATE["draining"], "database": "unknown", "schema": "unknown"}
    try:
        checks["database"], checks["schema"] = await asyncio.wait_for(_database_state(), diagnostic_budget(TIMEOUT))
    except asyncio.TimeoutError:
        checks["database"] = "timeout"
    except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
        checks["database"] = "unreachable"
    checks["draining"] = checks["draining"] or STATE["draining"]  # a drain that began while we checked
    ready = (checks["started"] and not checks["draining"] and checks["database"] == "writable"
             and checks["schema"] == "present")
    return {"ready": ready, "checks": checks}
