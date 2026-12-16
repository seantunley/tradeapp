"""The Backup NOC owns a journal and materialized provider summaries in the independent store."""
import hashlib
import json
import time
import uuid
from contextlib import asynccontextmanager

from core.operations_store import store


class Offline(RuntimeError):
    pass


@asynccontextmanager
async def connection():
    if not await store.connect():
        raise Offline()
    async with store.pool.acquire(timeout=2) as conn:
        # A broad grant on all existing ops.* tables must never cover the journal.
        if not await conn.fetchval("""SELECT NOT has_table_privilege(
                current_user,'backup.journal','UPDATE,DELETE,TRUNCATE')
                AND has_table_privilege(current_user,'backup.journal','INSERT')
                AND has_table_privilege(current_user,'backup.journal','SELECT')"""):
            raise Offline()
        yield conn


async def state(conn, key):
    return json.loads(await conn.fetchval("SELECT value FROM backup.state WHERE name=$1", key) or '{}')


async def states(conn):
    rows = await conn.fetch("SELECT name,value FROM backup.state WHERE name NOT LIKE 'claim:%'")
    return {r['name']: json.loads(r['value']) for r in rows}


async def put(conn, key, value):
    await conn.execute("""INSERT INTO backup.state(name,value) VALUES ($1,$2)
        ON CONFLICT(name) DO UPDATE SET value=excluded.value, updated_at=CASE
          WHEN (backup.state.value - 'at' - 'success' #- '{data,through}')
             IS DISTINCT FROM (excluded.value - 'at' - 'success' #- '{data,through}')
          THEN clock_timestamp() ELSE backup.state.updated_at END""",
                       key, json.dumps(value, allow_nan=False))


async def claim(conn, key, seconds):
    # Commit the claim before doing I/O. Failures never cause a burst of retry calls.
    return await conn.fetchval("""INSERT INTO backup.state(name,value) VALUES ($1,'{}')
        ON CONFLICT(name) DO UPDATE SET updated_at=clock_timestamp()
        WHERE backup.state.updated_at < clock_timestamp()-make_interval(secs => $2)
        RETURNING true""", "claim:" + key, seconds)


def fingerprint(*parts):
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()


def event(source, kind, result, *, at=None, run="", actor="collector", key=None, **detail):
    return dict(source=source, kind=kind, result=result, occurred=at or int(time.time()),
                run=run, actor=actor, identity_key=key or uuid.uuid4().hex, detail=detail)


async def append(conn, events):
    if not events:
        return
    # Allocate identity values only after taking the lock, including across replicas.
    async with conn.transaction():
        await conn.execute("SELECT pg_advisory_xact_lock(hashtext('tradeapp-backup-journal'))")
        await conn.executemany("""INSERT INTO backup.journal
            (identity_key,occurred,source,kind,result,run,actor,detail)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(identity_key) DO NOTHING""",
                               [(e["identity_key"], e["occurred"], e["source"], e["kind"], e["result"],
                                 e["run"], e["actor"], json.dumps(e["detail"], allow_nan=False)) for e in events])


def public(row):
    return {**dict(row), "detail": json.loads(row["detail"])}


async def logs(conn, *, limit, source="", result="", kind="", run="", start=0, before=None):
    args = [start]
    tests = ["occurred >= $1"]
    for column, value in (("source", source), ("result", result), ("kind", kind), ("run", run)):
        if value:
            args.append(value)
            p = f"${len(args)}"
            if column == "run":
                # A copy starts under an attempt ID, before it has a point ID.
                tests.append(f"""(run={p} OR (detail ? 'attempt' AND detail->>'attempt'={p})
                    OR run IN (SELECT detail->>'attempt' FROM backup.journal
                               WHERE run={p} AND detail ? 'attempt'))""")
            else:
                tests.append(f"{column}={p}")
    if before:
        args.extend(before)
        tests.append(f"(occurred,seq) < (${len(args)-1},${len(args)})")
    args.append(limit+1)
    rows = await conn.fetch("""SELECT seq,occurred,source,kind,result,run,actor,detail FROM backup.journal WHERE """
                            + " AND ".join(tests) + f" ORDER BY occurred DESC,seq DESC LIMIT ${len(args)}", *args)
    more = len(rows) > limit
    return {"events": [public(r) for r in rows[:limit]],
            "next": f"{rows[limit-1]['occurred']}.{rows[limit-1]['seq']}" if more else None}


async def verify(conn):
    # Bounded check of the most recent links, including the preceding digest.
    return await conn.fetchval("""WITH recent AS (SELECT * FROM backup.journal ORDER BY seq DESC LIMIT 501),
        chain AS (SELECT *,lag(digest) OVER (ORDER BY seq) AS prior FROM recent)
        SELECT coalesce(bool_and((prior IS NULL OR previous=prior) AND digest=encode(sha256(convert_to(
           jsonb_build_array(previous,seq,identity_key,occurred,source,kind,result,run,actor,detail)::text,
           'UTF8')),'hex')),true) FROM chain""")


async def timeline(conn, now):
    rows = await conn.fetch("""SELECT seq,occurred,source,kind,result,run,actor,detail FROM backup.journal
        WHERE occurred >= $1 AND kind=ANY($2::text[])
        ORDER BY occurred DESC,seq DESC LIMIT 750""", now - 30*86400,
                            ['copy', 'restore', 'verify', 'collect', 'snapshot', 'kit', 'release',
                             'web_archive', 'web_verify', 'web_deploy'])
    return [public(row) for row in rows]
