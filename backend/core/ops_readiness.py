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

The endpoint is public (no origin secret, no admission), so a burst of calls must not become a burst of database
work: concurrent calls share one database check, and its answer is reused for CACHE_S seconds (monotonic clock),
failures included. A caller that goes away doesn't cancel the shared check. started/draining are never cached.
On the development stage, economy mode reuses a good answer for six hours: Railway asks every 30 seconds, day and night,
and each check kept the database from sleeping (#1577). A new server still checks before it is ready. The production
stage never does, whatever its economy setting. An admin's own check (`fresh`) reads the database every time.

Not yet proven here (logged, #39/#112): that this is the current writer after a failover (a fencing epoch), and
the deployment's schema manifest. So this is readiness for one server, not a claim that HA-03 is complete.
"""
from __future__ import annotations

import asyncio
import logging
import time

from core import ops_telemetry
from core.db import client, db
from core import config, economy
from core.economy import connection_budget, diagnostic_budget

TIMEOUT = 2.0
CACHE_S = 2.0  # how long one database check answers for (item 1 of the 5 December 2026 assessment)
_last: tuple[float, tuple[str, str]] | None = None  # (monotonic time it finished, (database, schema))
_inflight: asyncio.Task | None = None
STATE = {"started": False, "draining": False}
REQUIRED = ("users", "dealerships", "submissions")  # without these the app can't serve a single request


async def _database_state() -> tuple[str, str]:
    tables = [db[name]._tbl for name in REQUIRED]  # the docstore's table for each collection
    pool = await client._pool.get()
    async with ops_telemetry.probe_connection(pool, timeout=connection_budget(1)) as conn:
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


async def _database_checks() -> tuple[str, str]:
    global _last
    try:
        got = await asyncio.wait_for(_database_state(), diagnostic_budget(TIMEOUT))
    except asyncio.TimeoutError:
        got = ("timeout", "unknown")
    except Exception as e:
        logging.getLogger("readiness").warning("The database check failed: %s", type(e).__name__)  # why, for #1576
        got = ("unreachable", "unknown")
    _last = (time.monotonic(), got)
    return got


async def _shared_database_checks(fresh: bool) -> tuple[str, str]:
    """The recent answer, else the check already running, else a new one: one database check per process at a time."""
    global _inflight
    if not fresh and _last is not None:
        # APP_STAGE, not APP_ENV: hosted development runs as production in every other way.
        rest = economy.enabled() and config.APP_STAGE == "development" and _last[1] == ("writable", "present")
        if time.monotonic() - _last[0] < (economy.SHARED_WAKE_S if rest else CACHE_S):
            return _last[1]
    loop = asyncio.get_running_loop()
    if _inflight is None or _inflight.done() or _inflight.get_loop() is not loop:
        _inflight = loop.create_task(_database_checks())
    return await asyncio.shield(_inflight)  # a cancelled caller leaves the check running for the others


async def check(fresh: bool = False) -> dict:
    """`fresh`: a person asked, so no finished answer is reused; a check already running is shared."""
    checks = {"started": STATE["started"], "draining": STATE["draining"], "database": "unknown", "schema": "unknown"}
    if not checks["draining"]:  # draining is not ready whatever the database says: no need to ask it
        from core import scale_store
        if scale_store.enabled():
            checks["coordination"] = "available" if await scale_store.available() else "unavailable"
        checks["database"], checks["schema"] = await _shared_database_checks(fresh)
    checks["draining"] = checks["draining"] or STATE["draining"]  # a drain that began while we checked
    ready = (checks["started"] and not checks["draining"] and checks["database"] == "writable"
             and checks["schema"] == "present" and checks.get("coordination") != "unavailable")
    return {"ready": ready, "checks": checks}
