"""Optional independent operations store. Never provisions tables at runtime."""
import asyncio
import json
import os
import socket
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import urlsplit

import asyncpg
import httpx

from core import economy, ops_lifecycle as lifecycle, ops_outbox
from core.ops_jobs import JOB_PREFIX
from core.ops_telemetry import bucket_ms
from docstore import _tls_options

INSTANCE = uuid.uuid4().hex
STARTED = datetime.now(timezone.utc)
# Who this server process is, so a problem can say which server raised it and where it ran.
IDENTITY = {"id": INSTANCE, "host": socket.gethostname(), "pid": os.getpid(), "started_at": STARTED.isoformat(),
            "region": os.getenv("RAILWAY_REPLICA_REGION") or os.getenv("RAILWAY_REGION") or None,
            "version": (os.getenv("RAILWAY_GIT_COMMIT_SHA") or os.getenv("APP_VERSION") or "")[:12] or None}
SCHEMA_RECHECK_S = 600  # the schema and grants are checked again this often, not only until the first success
SCHEMA_VERSION = 5  # ops.meta schema_version that operations_schema.sql sets; older: nothing is written
STALE = "20 seconds"  # no report for this long: the instance has stopped reporting (it reports every 5 s)
# What the runtime role must be able to do (review of #38, P2-9): checked at connect, so a role missing a grant is
# reported plainly instead of failing on the first write.
WRITES = ("ops.snapshots", "ops.incidents", "ops.actions", "ops.history", "ops.alert_events", "ops.operator_actions")
# The columns this code uses that later schema versions added (#111): checked, not inferred from the version number.
COLUMNS = {"incidents": {"handed_over_at", "unconfirmed_since", "host", "successor"},
           "actions": {"reason", "actor_email"}, "alert_events": {"claim_token", "dead_at", "replayed_at"},
           "operator_actions": {"action_id", "kind", "actor_id", "reason", "result"}}


def _summary(snapshot: dict) -> dict:
    """A stopped server's last report, cut to what the console explains it with: who it was, its jobs, its API and
    database figures. The per-route and per-provider tables stay out, so the 5-second poll doesn't grow with them."""
    return {k: snapshot[k] for k in ("instance", "jobs", "api", "database", "observed_at") if k in snapshot}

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


class SchemaOutdated(RuntimeError):
    """The operations database can't be used (older schema, missing grants, or it is the business database):
    refuse rather than fail half-way. Nothing is stored or sent until it is fixed."""


def _same_database(a: str, b: str) -> bool:
    """Whether two connection strings name the same database (host, port and name): the operations store must be
    independent of the business database, or it fails with it (review of #38, P2-9). Aliases are caught at connect
    (_independence)."""
    x, y = urlsplit(a), urlsplit(b)
    return ((x.hostname or "").lower(), x.port or 5432, x.path.strip("/")) == \
        ((y.hostname or "").lower(), y.port or 5432, y.path.strip("/"))


def _url_problem(url: str) -> Optional[str]:
    if os.getenv("DATABASE_URL") and _same_database(url, os.environ["DATABASE_URL"]):
        return ("OPS_DATABASE_URL points at the business database. The operations store must be a separate database, "
                "or it goes down with the business data it watches.")
    if economy.enabled() and os.getenv("DATABASE_URL"):
        ops_host, app_host = urlsplit(url), urlsplit(os.environ["DATABASE_URL"])
        if (ops_host.hostname or "").lower() == (app_host.hostname or "").lower():
            return "Economy mode requires an operations store on separate compute, not another database on the primary host."
    from core.config import _verified_tls  # the business database's rule: one sslmode, verify-full, no overrides
    if os.getenv("APP_ENV", "production").strip().lower() == "production" and not _verified_tls(url):
        return ("In production OPS_DATABASE_URL must use sslmode=verify-full (TLS with the certificate checked), once, "
                "with no ssl, sslcert, sslkey or sslrootcert parameters.")
    return None


_WHERE = "SELECT pg_postmaster_start_time() AS started, inet_server_addr()::text AS addr, inet_server_port() AS port, current_database() AS db"


async def _independence(conn) -> str:
    """Compare the server the operations store reached with the business database's, by what the servers say about
    themselves (start time, address, port, database), not by hostnames, which a pooler or alias can disguise."""
    try:
        from core.db import client
        pool = await client._pool.get()
        async with pool.acquire(timeout=2) as biz:
            theirs = dict(await biz.fetchrow(_WHERE))
        ours = dict(await conn.fetchrow(_WHERE))
    except Exception:  # silent-ok: a reading that can't be taken is shown in the cockpit as failed or unknown, never as healthy
        return "unknown"
    same_server = (ours["started"], ours["addr"], ours["port"]) == (theirs["started"], theirs["addr"], theirs["port"])
    if same_server and ours["db"] == theirs["db"]:
        return "same_database"
    return "same_server" if same_server else "separate"


async def _schema_problem(conn) -> Optional[str]:
    try:
        if not await conn.fetchval("SELECT has_schema_privilege('ops', 'USAGE')"):
            return "The operations database role can't use the ops schema. GRANT USAGE ON SCHEMA ops to it."
        version = await conn.fetchval("SELECT value FROM ops.meta WHERE key='schema_version'")
    except asyncpg.UndefinedTableError:
        version = None
    except (asyncpg.InsufficientPrivilegeError, asyncpg.InvalidSchemaNameError):
        return "The operations database role can't read ops.meta (the schema version). GRANT SELECT on it."
    if not version or int(version) < SCHEMA_VERSION:
        return (f"The operations database is at schema version {version or 'none'}; apply operations_schema.sql "
                f"(version {SCHEMA_VERSION}). Nothing is stored or sent until then.")
    have = {(r["table_name"], r["column_name"]) for r in await conn.fetch(
        "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='ops'")}
    gaps = sorted(f"ops.{t}.{c}" for t, cols in COLUMNS.items() for c in cols if (t, c) not in have)
    if gaps or not await conn.fetchval("SELECT value FROM ops.meta WHERE key='namespace'"):
        return (f"The operations database says version {version} but lacks {', '.join(gaps) or 'its namespace'}; "
                "apply operations_schema.sql again. Nothing is stored or sent until then.")
    missing = await conn.fetchval("""SELECT array_agg(t) FROM unnest($1::text[]) t
        WHERE NOT (has_table_privilege(t, 'SELECT') AND has_table_privilege(t, 'INSERT')
            AND has_table_privilege(t, 'UPDATE') AND has_table_privilege(t, 'DELETE'))""",
                                  list(WRITES))  # each on its own: a comma list is true if ANY one is held
    if missing:
        return (f"The operations database role can't read and write {', '.join(missing)}. "
                "Grant SELECT, INSERT, UPDATE, DELETE on them to the runtime role.")
    return None


class OperationsStore:
    def __init__(self):
        self.pool = None
        self._connect_lock = asyncio.Lock()
        self.written_through = None  # the last minute of this server's history stored
        self.pruned_at = float("-inf")  # when the retention deletes last ran
        self.schema_problem = None  # why this database can't be used yet (an older schema), or None
        self.clock_offset = timedelta(0)  # the database's clock minus this server's, measured at connect
        self.schema_checked_at = float("-inf")
        self.independence = None  # separate / same_server / same_database / unknown (vs the business database)
        self._economy_rejected = None

    async def connect(self):
        """The pool, once the operations database is known to be usable: a separate database (not the business one,
        even through another hostname or a pooler), over verified TLS in production, at the schema version this code
        needs, with the role able to use the schema, read the version and read/write every table. Re-checked every
        SCHEMA_RECHECK_S, not only until the first success. A separate database on the same server is allowed but
        reported (`independence`): it is not a separate outage domain."""
        url = os.getenv("OPS_DATABASE_URL")
        if not url:
            return False
        problem = _url_problem(url)
        if problem:
            self.schema_problem = problem
            raise SchemaOutdated(problem)
        async with self._connect_lock:
            if self._economy_rejected:
                raise SchemaOutdated(self._economy_rejected)
            if self.pool is None:
                # In production the connection itself verifies certificate and host name, as the business database's
                # does (docstore._tls_options): the ssl argument wins over anything the URL says.
                self.pool = await asyncpg.create_pool(url, min_size=1, max_size=2, timeout=3, command_timeout=3,
                                                      **_tls_options(url))
                self.schema_problem, self.schema_checked_at = "unchecked", float("-inf")
                async with self.pool.acquire(timeout=2) as conn:
                    self.clock_offset = await conn.fetchval("SELECT now()") - datetime.now(timezone.utc)
                    self.independence = await _independence(conn)
                if self.independence == "same_database":
                    self.schema_problem = ("OPS_DATABASE_URL reaches the business database (through another address). "
                                           "The operations store must be a separate database.")
            if economy.enabled() and self.independence != "separate":
                # Do not keep reconnecting to the primary through an alias.
                # Retry only after a deliberate configuration change/restart.
                self._economy_rejected = ("Economy mode requires verified separate operations compute; "
                                          "independence is " + str(self.independence) + ". Check configuration and restart.")
                self.schema_problem = self._economy_rejected
                await self.close()
                raise SchemaOutdated(self._economy_rejected)
            if self.independence != "same_database" and (
                    self.schema_problem or time.monotonic() - self.schema_checked_at > SCHEMA_RECHECK_S):
                async with self.pool.acquire(timeout=2) as conn:
                    self.schema_problem = await _schema_problem(conn)
                self.schema_checked_at = time.monotonic()
        if self.schema_problem:
            raise SchemaOutdated(self.schema_problem)
        return True

    def started(self) -> datetime:
        """When this server started, in the database's clock: hand-overs and last reports are stamped by the
        database (now()), and the two clocks can differ by seconds (app host vs database host)."""
        return STARTED + self.clock_offset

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
                # Keep the per-job confirmation list off the stored snapshot and
                # process all successful jobs together, even on large installs.
                confirmations = snapshot.get("cleared", [])
                recovered = {k[len(JOB_PREFIX):] for k in confirmations if k.startswith(JOB_PREFIX)}
                if recovered:
                    snapshot = {**snapshot, "cleared": [k for k in confirmations if not k.startswith(JOB_PREFIX)]}
                await conn.execute(
                    """INSERT INTO ops.snapshots(instance, observed_at, payload)
                    VALUES($1,now(),$2::jsonb) ON CONFLICT(instance) DO UPDATE
                    SET observed_at=EXCLUDED.observed_at,payload=EXCLUDED.payload""",
                    INSTANCE, json.dumps(snapshot))
                # This server's confirmed conditions (core/ops_alerts.Evidence) and its confirmed recoveries; a
                # service with neither is unknown: its incident stays open, marked unconfirmed (ops_lifecycle).
                active = {item["service"]: item for item in snapshot["incidents"]}
                cleared = [s for s in snapshot.get("cleared", []) if s not in active]
                for item in active.values():
                    # A job can finish while this snapshot waits for the lifecycle lock.
                    # Compare its success with the sample, in the database clock.
                    sampled = None
                    if item["service"].startswith(JOB_PREFIX) and snapshot.get("observed_at"):
                        sampled = datetime.fromisoformat(snapshot["observed_at"]) + self.clock_offset
                    await lifecycle.raise_(conn, INSTANCE, item, IDENTITY["host"], self.started(), sampled)
                if recovered:
                    await lifecycle.clear_jobs(conn, INSTANCE, IDENTITY["host"], self.started(),
                                               recovered, snapshot["jobs"], self.clock_offset)
                for service in cleared:
                    await lifecycle.clear(conn, INSTANCE, service, IDENTITY["host"], self.started())
                await lifecycle.unconfirmed(conn, INSTANCE, list(active) + cleared)
                # Replaced instances: one on this machine that went quiet before this one started was restarted (a
                # reload, a crash and restart, a release on the same host). Its report goes; its open incidents are
                # handed over to this server, which adopts them if the problem continues or confirms recovery.
                replaced = await conn.fetch(f"""DELETE FROM ops.snapshots WHERE instance<>$1
                        AND observed_at < now()-interval '{STALE}' AND observed_at < $3
                        AND payload->'instance'->>'host' = $2 RETURNING instance""",
                    INSTANCE, IDENTITY["host"], self.started())
                if replaced:
                    await lifecycle.hand_over(conn, [r["instance"] for r in replaced], "system",
                                              f"Replaced by server {INSTANCE[:6]} on the same machine", successor=INSTANCE)
                # A server that stopped reporting elsewhere raises a P3 and stays until an operator retires it: lost
                # capacity never drops off the console on its own. Capacity against the expected count is its own
                # incident (fleet_capacity).
                beats = await conn.fetch(f"""INSERT INTO ops.incidents(id,instance,service,severity,message,opened_at,last_seen)
                    SELECT gen_random_uuid()::text,instance,'heartbeat','P3','Instance heartbeat stale',now(),now()
                    FROM ops.snapshots WHERE observed_at < now()-interval '{STALE}'
                    ON CONFLICT(instance,service) WHERE resolved_at IS NULL DO UPDATE SET last_seen=now()
                    RETURNING id, (xmax = 0) AS inserted""")
                for row in beats:
                    if row["inserted"]:
                        await lifecycle.event(conn, row["id"], "opened")
                await lifecycle.clear(conn, INSTANCE, "heartbeat")
                await self._capacity(conn)
                if minutes:
                    await conn.executemany("""INSERT INTO ops.history(instance,observed_at,payload)
                        VALUES($1,to_timestamp($2::bigint*60),$3::jsonb)
                        ON CONFLICT(instance,observed_at) DO UPDATE SET payload=EXCLUDED.payload""",
                        [(INSTANCE, m["minute"], json.dumps(m)) for m in minutes])
                if time.monotonic() - self.pruned_at >= 60:  # retention once a minute, not every report
                    await conn.execute("DELETE FROM ops.history WHERE observed_at < now()-interval '7 days'")
                    await conn.execute("DELETE FROM ops.incidents WHERE resolved_at < now()-interval '90 days'")
                    await conn.execute("DELETE FROM ops.alert_events WHERE (sent_at < now()-interval '30 days') "
                                       "OR (dead_at < now()-interval '90 days')")
                    if not _webhook():  # nobody to send them to: old news, never sent all at once when one is set later
                        await conn.execute("DELETE FROM ops.alert_events WHERE sent_at IS NULL AND dead_at IS NULL "
                                           "AND created_at < now()-interval '2 days'")
                    self.pruned_at = time.monotonic()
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
            # Each incident's alert state from its latest event: sent (notified_at), being retried (last_attempt),
            # or given up on (alert_failed).
            incidents = await conn.fetch("""SELECT i.id,i.instance,i.service,i.severity,i.message,i.opened_at,
                    i.last_seen,i.acknowledged_at,i.resolved_at,i.handed_over_at,i.unconfirmed_since,
                    e.sent_at AS notified_at, CASE WHEN e.attempts > 0 AND e.sent_at IS NULL THEN e.next_attempt END
                    AS last_attempt, e.dead_at IS NOT NULL AS alert_failed,
                    a.actor_email AS acknowledged_by, a.reason AS acknowledged_note
                FROM ops.incidents i LEFT JOIN LATERAL (SELECT sent_at, attempts, next_attempt, dead_at
                    FROM ops.alert_events WHERE incident_id=i.id ORDER BY id DESC LIMIT 1) e ON true
                LEFT JOIN LATERAL (SELECT actor_email, reason FROM ops.actions
                    WHERE incident_id=i.id AND action='acknowledge' ORDER BY id DESC LIMIT 1) a ON true
                ORDER BY (i.resolved_at IS NULL) DESC, i.last_seen DESC LIMIT 100""")
            open_total = await conn.fetchval("SELECT count(*) FROM ops.incidents WHERE resolved_at IS NULL")
            outbox = await ops_outbox.health(conn)
        return {"instances":[{"id":r["instance"],"observed_at":r["observed_at"].isoformat(),
                             "stale":r["stale"],"snapshot":_summary(json.loads(r["payload"])) if r["stale"]
                             else json.loads(r["payload"])} for r in rows],
                "incidents":[{k:v.isoformat() if hasattr(v,"isoformat") else v for k,v in dict(r).items()} for r in incidents],
                "open_total": open_total, "outbox": outbox, "independence": self.independence}

    async def open_incidents(self):
        """What is wrong now, worst first, for the panels' status and its alerts (core/noc_status): the open incidents,
        whether any server is still reporting, and the technical alerts given up on in the last seven days (the row stays
        for 90, and one old failure is not news for that long). None when not configured."""
        if not await self.connect():
            return None
        async with self.pool.acquire(timeout=2) as conn:
            rows = await conn.fetch("""SELECT service, severity, left(message, 300) AS message,
                    handed_over_at IS NOT NULL AS handed_over FROM ops.incidents
                WHERE resolved_at IS NULL ORDER BY severity, opened_at LIMIT 200""")
            state = await conn.fetchrow(f"""SELECT
                coalesce((SELECT max(observed_at) FROM ops.snapshots) >= now()-interval '{STALE}', false) AS reporting,
                (SELECT count(*) FROM ops.alert_events WHERE dead_at > now()-interval '7 days') AS undelivered""")
        return {"incidents": [dict(row) for row in rows], **dict(state)}

    async def acknowledge(self, incident_id, actor_id, actor_email=None, note=None):
        """An operations operator says someone is on it, and why (routes/operations: the operator flag and a note).
        It never closes or silences an incident, and a later change (worse, reopened) is still sent."""
        if not await self.connect():
            return False
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                row = await conn.fetchrow("""UPDATE ops.incidents SET acknowledged_at=now()
                    WHERE id=$1 AND resolved_at IS NULL AND acknowledged_at IS NULL RETURNING id""",incident_id)
                if row:
                    await conn.execute("""INSERT INTO ops.actions(incident_id,actor_id,actor_email,action,reason)
                        VALUES($1,$2,$3,'acknowledge',$4)""", incident_id, actor_id, actor_email, note)
                return row is not None

    async def assign(self, incident_id, actor_id, actor_email, text):
        """An operator hands an open incident to someone (routes/operations_remediation). Kept as an 'assign' row in
        the incident's history, `text` naming who it went to and why; the latest one is the current owner. It never
        acknowledges, closes or silences the incident."""
        if not await self.connect():
            return False
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                row = await conn.fetchrow("SELECT id FROM ops.incidents WHERE id=$1 AND resolved_at IS NULL FOR UPDATE",
                                          incident_id)
                if row:
                    await conn.execute("""INSERT INTO ops.actions(incident_id,actor_id,actor_email,action,reason)
                        VALUES($1,$2,$3,'assign',$4)""", incident_id, actor_id, actor_email, text)
                return row is not None

    @staticmethod
    async def _recorded(conn, action_id):
        if action_id is None:
            return None
        got = await conn.fetchval("SELECT result FROM ops.operator_actions WHERE action_id=$1", action_id)
        return json.loads(got) if got else None

    @staticmethod
    async def _record(conn, action_id, kind, actor_id, reason, result):
        if action_id is not None:
            await conn.execute("""INSERT INTO ops.operator_actions(action_id,kind,actor_id,reason,result)
                VALUES($1,$2,$3,$4,$5::jsonb)""", action_id, kind, actor_id, reason, json.dumps(result))

    async def operator_action(self, action_id):
        """The recorded result of an operator action (#111), or None if it never committed: safe to try again."""
        if not await self.connect():
            return None
        async with self.pool.acquire(timeout=2) as conn:
            row = await conn.fetchrow("SELECT kind, result, at FROM ops.operator_actions WHERE action_id=$1", action_id)
        return {"kind": row["kind"], "result": json.loads(row["result"]), "at": row["at"].isoformat()} if row else None

    async def retire_servers(self, instances, actor_id, reason, incident_id=None, action_id=None):
        """An operator confirms these servers are gone (routes/operations: security operator, strong recent sign-in,
        re-checked under lock). All or nothing: refused (None) unless every one named is still not reporting, so a
        server that came back, or a list that changed since the operator looked, retires nothing. Their reports go
        and everything they raised closes ('retired', sent), with the reason. Returns how many incidents closed."""
        if not instances or not await self.connect():
            return None
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext('ops.lifecycle'))")
                done = await self._recorded(conn, action_id)
                if done is not None:  # the same action again (a retry after a timeout): its result, not a refusal
                    return done["closed"]
                # The incident the operator acted on, checked under the same lock as the retirement: still open and
                # still this server's (not handed over or reopened elsewhere meanwhile).
                if incident_id is not None and await conn.fetchval("""SELECT instance FROM ops.incidents
                        WHERE id=$1 AND resolved_at IS NULL""", incident_id) != instances[0]:
                    return None
                live = await conn.fetchval(f"""SELECT count(*) FROM ops.snapshots WHERE instance=ANY($1::text[])
                    AND observed_at >= now()-interval '{STALE}'""", instances)
                known = await conn.fetchval("""SELECT count(DISTINCT instance) FROM ops.incidents
                    WHERE instance=ANY($1::text[]) AND resolved_at IS NULL""", instances)
                if live or known != len(set(instances)):
                    return None
                await conn.execute("DELETE FROM ops.snapshots WHERE instance=ANY($1::text[])", instances)
                closed = await lifecycle.retire(conn, list(instances), actor_id, reason)
                await self._record(conn, action_id, "retire", actor_id, reason,
                                   {"closed": closed, "instances": sorted(set(instances))})
                return closed

    async def retire(self):
        """This server is shutting down (a restart, a release): its report goes and its open incidents are handed
        over, not closed. Its replacement adopts them if the problem continues, or confirms recovery; closing them on
        shutdown would hide an outage that outlives the server."""
        if self.pool is None:
            return
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext('ops.lifecycle'))")
                await conn.execute("DELETE FROM ops.snapshots WHERE instance=$1", INSTANCE)
                await lifecycle.hand_over(conn, [INSTANCE], "system", "Server shut down (restart or release)")

    async def _capacity(self, conn):
        """With OPS_EXPECTED_INSTANCES set: fewer servers reporting than expected is an incident (P1 at half or
        fewer), cleared when they are back. Without it there is no expected count, and the console says so."""
        raw = (os.getenv("OPS_EXPECTED_INSTANCES") or "").strip()
        if not raw.isdigit() or int(raw) < 1:
            return
        expected = int(raw)
        live = await conn.fetchval(f"SELECT count(*) FROM ops.snapshots WHERE observed_at >= now()-interval '{STALE}'")
        if live < expected:
            await lifecycle.raise_(conn, "fleet", {
                "service": "capacity", "severity": "P1" if live * 2 <= expected else "P2",
                "message": f"{live} of {expected} expected servers are reporting"})
        else:
            await lifecycle.clear(conn, "fleet", "capacity")

    async def replay_failed_alerts(self, actor_id, reason, limit, action_id) -> Optional[int]:
        """Up to `limit` dead-lettered alerts queued again, recorded with who and why in the same transaction (#111).
        None: the operations store isn't usable."""
        if not await self.connect():
            return None
        async with self.pool.acquire(timeout=2) as conn:
            async with conn.transaction():
                done = await self._recorded(conn, action_id)
                if done is not None:
                    return done["queued"]
                queued = await ops_outbox.replay_dead(conn, limit)
                await self._record(conn, action_id, "replay_alerts", actor_id, reason, {"queued": queued, "limit": limit})
                return queued

    async def notify(self):
        """Sends due alert events (core/ops_outbox: durable, leased, retried, dead-lettered)."""
        hook = _webhook()
        if not hook or not await self.connect():
            return None
        return await ops_outbox.dispatch(self.pool, *hook, client=httpx.AsyncClient)


def _webhook() -> Optional[tuple[str, str]]:
    """Where technical alerts go and its token, or None when the pair is not set (both are optional)."""
    url, secret = os.getenv("OPS_ALERT_WEBHOOK_URL"), os.getenv("OPS_ALERT_WEBHOOK_TOKEN")
    return (url, secret) if url and secret and urlsplit(url).scheme == "https" else None


store = OperationsStore()
