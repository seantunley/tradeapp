"""Optional independent operations store. Never provisions tables at runtime."""
import asyncio
import json
import os
import socket
import uuid
from datetime import datetime, timezone
from urllib.parse import urlsplit

import asyncpg
import httpx

from core.ops_telemetry import bucket_ms

INSTANCE = uuid.uuid4().hex
STARTED = datetime.now(timezone.utc)
# Who this server process is, so a problem can say which server raised it and where it ran.
IDENTITY = {"id": INSTANCE, "host": socket.gethostname(), "pid": os.getpid(), "started_at": STARTED.isoformat()}
STALE = "20 seconds"  # no report for this long: the instance has stopped reporting (it reports every 5 s)

HISTORY_ROWS = 20000
# Per (server, bucket) and per bucket across servers (GROUPING SETS: instance NULL). The p95 walks the merged
# histogram buckets in order to the one holding the 95th percentile request.
HISTORY_SQL = """
WITH m AS (
  SELECT instance, date_bin(make_interval(mins => $2), observed_at, timestamptz '2000-01-01') AS at, payload
  FROM ops.history WHERE observed_at > now() - make_interval(hours => $1) AND payload ? 'minute'),
h AS (
  SELECT instance, at, kv.key::int AS b, sum(kv.value::bigint) AS n
  FROM m, jsonb_each_text(m.payload->'hist') kv GROUP BY GROUPING SETS ((instance, at, kv.key), (at, kv.key))),
c AS (
  SELECT instance, at, b, sum(n) OVER (PARTITION BY instance, at ORDER BY b) AS cum,
         sum(n) OVER (PARTITION BY instance, at) AS total FROM h),
p AS (
  SELECT DISTINCT ON (instance, at) instance, at, b FROM c WHERE cum >= ceil(total * 0.95) ORDER BY instance, at, b),
s AS (
  SELECT instance, at, count(DISTINCT payload->>'minute') AS minutes_reported, count(*) AS instance_minutes,
         count(DISTINCT instance) AS servers,
         sum((payload->>'requests')::bigint) AS requests, sum((payload->>'errors')::bigint) AS errors,
         avg((payload->>'database_ms')::float) AS database_ms, max((payload->>'db_size_bytes')::bigint) AS db_size_bytes,
         avg((payload->>'connections')::float) AS connections
  FROM m GROUP BY GROUPING SETS ((instance, at), (at)))
SELECT s.*, p.b AS p95_bucket FROM s LEFT JOIN p ON p.instance IS NOT DISTINCT FROM s.instance AND p.at = s.at
ORDER BY s.at DESC, s.instance NULLS FIRST LIMIT $3"""


class OperationsStore:
    def __init__(self):
        self.pool = None
        self._connect_lock = asyncio.Lock()
        self.written_through = None  # the last minute of this server's history stored

    async def connect(self):
        if not os.getenv("OPS_DATABASE_URL"):
            return False
        async with self._connect_lock:
            if self.pool is None:
                self.pool = await asyncpg.create_pool(os.environ["OPS_DATABASE_URL"], min_size=1, max_size=2,
                                                      timeout=3, command_timeout=3)
        return True

    async def close(self):
        if self.pool:
            try:
                await asyncio.wait_for(self.pool.close(), 3)
            except asyncio.TimeoutError:
                self.pool.terminate()
            self.pool = None

    async def publish(self, snapshot, minutes=()):
        """The latest snapshot, its incidents, and complete minutes of history (routes/operations.history_minutes)."""
        if not await self.connect():
            return
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext('ops.lifecycle'))")
                await conn.execute(
                    """INSERT INTO ops.snapshots(instance, observed_at, payload)
                    VALUES($1,now(),$2::jsonb) ON CONFLICT(instance) DO UPDATE
                    SET observed_at=EXCLUDED.observed_at,payload=EXCLUDED.payload""",
                    INSTANCE, json.dumps(snapshot))
                # A different instance cannot resolve this instance’s service failure.
                active = {item["service"]: item for item in snapshot["incidents"]}
                for service, item in active.items():
                    await conn.execute(
                        """INSERT INTO ops.incidents(id,instance,service,severity,message,opened_at,last_seen)
                        VALUES($1,$2,$3,$4,$5,now(),now())
                        ON CONFLICT(instance,service) WHERE resolved_at IS NULL DO UPDATE SET
                        last_seen=now(),severity=EXCLUDED.severity,message=EXCLUDED.message""",
                        uuid.uuid4().hex,INSTANCE,service,item["severity"],item["message"])
                healthy = [s["id"] for s in snapshot["services"] if s["status"] == "healthy"]
                await conn.execute(
                    """UPDATE ops.incidents SET resolved_at=now() WHERE instance=$1
                    AND service=ANY($2::text[]) AND NOT(service=ANY($3::text[])) AND resolved_at IS NULL""",
                    INSTANCE, healthy, list(active))
                # Replaced instances: one on this machine that went quiet before this one started was restarted
                # (a reload, a crash and restart, a release on the same host). This instance now watches what it
                # watched and raises its own incidents for anything still wrong, so the old one is retired and
                # everything it raised is closed, with the reason recorded.
                await conn.execute(f"""WITH gone AS (DELETE FROM ops.snapshots WHERE instance<>$1
                        AND observed_at < now()-interval '{STALE}' AND observed_at < $3
                        AND payload->'instance'->>'host' = $2 RETURNING instance),
                    closed AS (UPDATE ops.incidents SET resolved_at=now() WHERE resolved_at IS NULL
                        AND instance IN (SELECT instance FROM gone) RETURNING id)
                    INSERT INTO ops.actions(incident_id,actor_id,action,reason)
                    SELECT id,'system','replaced',$4 FROM closed""",
                    INSTANCE, IDENTITY["host"], STARTED,
                    f"Replaced by server {INSTANCE[:6]} on the same machine (it started after this one went quiet)")
                # Other stale heartbeats become incidents; never mark missing instances healthy. P3: whoever writes
                # this is running, so the API is up; capacity is down by one instance.
                await conn.execute(f"""INSERT INTO ops.incidents(id,instance,service,severity,message,opened_at,last_seen)
                    SELECT gen_random_uuid()::text,instance,'heartbeat','P3','Instance heartbeat stale',now(),now()
                    FROM ops.snapshots WHERE observed_at < now()-interval '{STALE}'
                    ON CONFLICT(instance,service) WHERE resolved_at IS NULL DO UPDATE SET last_seen=now()""")
                await conn.execute("""UPDATE ops.incidents SET resolved_at=now()
                    WHERE instance=$1 AND service='heartbeat' AND resolved_at IS NULL""", INSTANCE)
                if minutes:
                    await conn.executemany("""INSERT INTO ops.history(instance,observed_at,payload)
                        VALUES($1,to_timestamp($2::bigint*60),$3::jsonb)
                        ON CONFLICT(instance,observed_at) DO UPDATE SET payload=EXCLUDED.payload""",
                        [(INSTANCE, m["minute"], json.dumps(m)) for m in minutes])
                await conn.execute("DELETE FROM ops.history WHERE observed_at < now()-interval '7 days'")
                await conn.execute("DELETE FROM ops.snapshots WHERE observed_at < now()-interval '7 days'")
                await conn.execute("DELETE FROM ops.incidents WHERE resolved_at < now()-interval '90 days'")
        if minutes:
            self.written_through = minutes[-1]["minute"]

    async def history(self, hours=1):
        """Stored minutes in buckets of max(1, hours*60/360) minutes, newest first: per server (points) and all
        servers together (totals). Requests and errors are exact sums of complete minutes; p95 is the percentile of
        the whole bucket from the merged histograms (within 2%), not an average of minutes. coverage: the share of
        the expected server-minutes that were reported (each server seen in the bucket, every minute of it), so a
        partial bucket, an outage or one server missing minutes shows as such; the database figures belong to the
        latest minute of each write (minutes filled in after an outage carry none); a bucket with no
        report is absent (unknown), never zero. None when the store is not configured."""
        if not await self.connect():
            return None
        step = max(1, hours * 60 // 360)
        async with self.pool.acquire(timeout=2) as conn:
            rows = await conn.fetch(HISTORY_SQL, hours, step, HISTORY_ROWS + 1)
        out = {"points": [], "totals": [], "minutes": step, "truncated": len(rows) > HISTORY_ROWS,
               # There is no inventory of servers that should exist: coverage is of those that reported in the bucket.
               "coverage_basis": "observed"}
        for r in rows[:HISTORY_ROWS]:
            minutes = r["minutes_reported"]
            point = {"at": r["at"].isoformat(), "minutes": step, "coverage": round(r["instance_minutes"] / (step * (r["servers"] or 1)), 3),
                     "requests": r["requests"], "errors": r["errors"],
                     "requests_per_minute": round(r["requests"] / minutes, 2) if r["requests"] is not None else None,
                     "errors_per_minute": round(r["errors"] / minutes, 2) if r["errors"] is not None else None,
                     "api_p95_ms": bucket_ms(r["p95_bucket"]) if r["p95_bucket"] is not None else None,
                     **{k: (round(r[k], 2) if isinstance(r[k], float) else r[k])
                        for k in ("database_ms", "db_size_bytes", "connections")}}
            if r["instance"] is None:
                out["totals"].append({**point, "servers": r["servers"]})
            else:
                out["points"].append({"instance": r["instance"], **point})
        return out

    async def read(self):
        if not await self.connect():
            return None
        async with self.pool.acquire(timeout=2) as conn:
            rows = await conn.fetch(f"""SELECT instance, observed_at, payload,
                observed_at < now()-interval '{STALE}' AS stale FROM ops.snapshots
                ORDER BY observed_at DESC LIMIT 100""")
            incidents = await conn.fetch("""SELECT id,instance,service,severity,message,opened_at,last_seen,
                acknowledged_at,resolved_at,notified_at,last_attempt FROM ops.incidents ORDER BY
                (resolved_at IS NULL) DESC,last_seen DESC LIMIT 100""")
        return {"instances":[{"id":r["instance"],"observed_at":r["observed_at"].isoformat(),
                             "stale":r["stale"],"snapshot":json.loads(r["payload"])} for r in rows],
                "incidents":[{k:v.isoformat() if hasattr(v,"isoformat") else v for k,v in dict(r).items()} for r in incidents]}

    async def acknowledge(self, incident_id, actor_id):
        if not await self.connect():
            return False
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                row = await conn.fetchrow("""UPDATE ops.incidents SET acknowledged_at=now()
                    WHERE id=$1 AND resolved_at IS NULL AND acknowledged_at IS NULL RETURNING id""",incident_id)
                if row:
                    await conn.execute("INSERT INTO ops.actions(incident_id,actor_id,action) VALUES($1,$2,'acknowledge')",
                                       incident_id,actor_id)
                return row is not None

    async def retire_instance(self, incident_id, actor_id, reason):
        """An operator confirms that the server which raised this incident is gone (it has stopped reporting, or
        never will again). Its last report is removed and every incident it raised is closed, each with the reason.
        Refused (0) while that server is still reporting: a live server's problems close when they clear. If a
        retired server was only paused, its next report registers it again."""
        if not await self.connect():
            return 0
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext('ops.lifecycle'))")
                instance = await conn.fetchval(f"""SELECT i.instance FROM ops.incidents i
                    WHERE i.id=$1 AND i.resolved_at IS NULL AND NOT EXISTS (SELECT 1 FROM ops.snapshots s
                    WHERE s.instance=i.instance AND s.observed_at >= now()-interval '{STALE}')""", incident_id)
                if instance is None:
                    return 0
                await conn.execute("DELETE FROM ops.snapshots WHERE instance=$1", instance)
                closed = await conn.fetch("""UPDATE ops.incidents SET resolved_at=now()
                    WHERE instance=$1 AND resolved_at IS NULL RETURNING id""", instance)
                await conn.executemany("""INSERT INTO ops.actions(incident_id,actor_id,action,reason)
                    VALUES($1,$2,'retire_instance',$3)""", [(r["id"], actor_id, reason) for r in closed])
                return len(closed)

    async def retire(self):
        if self.pool is None:
            return
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext('ops.lifecycle'))")
                await conn.execute("DELETE FROM ops.snapshots WHERE instance=$1", INSTANCE)
                # Intentional shutdown is not proof of recovery. Leave existing service
                # incidents open for operator review; avoid generating a stale heartbeat.
                await conn.execute("UPDATE ops.incidents SET resolved_at=now() WHERE instance=$1 AND service='heartbeat' AND resolved_at IS NULL", INSTANCE)

    async def notify(self):
        url = os.getenv("OPS_ALERT_WEBHOOK_URL")
        secret = os.getenv("OPS_ALERT_WEBHOOK_TOKEN")
        if not url or not secret or urlsplit(url).scheme != "https" or not await self.connect():
            return
        # At-least-once delivery. Receiver must deduplicate using Idempotency-Key.
        # Lock one row at a time; bound network time and never follow redirects.
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                row = await conn.fetchrow("""SELECT id,service,severity,message,opened_at FROM ops.incidents
                    WHERE notified_at IS NULL AND resolved_at IS NULL
                    AND (last_attempt IS NULL OR last_attempt < now()-interval '60 seconds')
                    ORDER BY opened_at LIMIT 1 FOR UPDATE SKIP LOCKED""")
                if not row:
                    return
                await conn.execute("UPDATE ops.incidents SET last_attempt=now() WHERE id=$1",row["id"])
                key = row["id"] + ":" + row["opened_at"].isoformat()
                try:
                    async with httpx.AsyncClient(timeout=2, follow_redirects=False) as http:
                        result = await http.post(url,headers={"Authorization":"Bearer "+secret,"Idempotency-Key":key},
                            json={"id":key,"service":row["service"],"severity":row["severity"],"message":row["message"]})
                    if 200 <= result.status_code < 300:
                        await conn.execute("UPDATE ops.incidents SET notified_at=now() WHERE id=$1",row["id"])
                except httpx.HTTPError:
                    pass

store = OperationsStore()
