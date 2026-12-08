"""Delivery of ops.alert_events (appended by core/ops_lifecycle.py in the same transaction as the change).

At least once, never lost: up to BATCH due events, worst first, are claimed with a lease (claim_token, next_attempt
LEASE ahead) in a short transaction, then sent with no database lock held and within DEADLINE seconds of wall time
in all. A delivered event is marked sent only under its own claim (compare-and-set on the token), so a slow worker
whose lease ran out can't mark another's attempt. A failure backs off (30 s doubling, at most an hour); after
MAX_ATTEMPTS it is dead-lettered (dead_at) and shown on the console, never dropped. A worker that crashes after the
receiver accepted an event sends it again when the lease ends, with the same Idempotency-Key (the event id), so the
receiver keeps one copy.

#111: an attempt is counted when it is claimed, so a worker that dies mid-send still uses one up; each payload
carries its `sequence` (the event id, increasing) and `occurred_at`, so a receiver keeps the latest state of an
incident even when an older event is replayed later (`replayed` is then true); keys use the operations database's
own namespace (ops.meta), not APP_ENV."""
from __future__ import annotations

import asyncio
import uuid

import httpx

BATCH = 10
LEASE = "60 seconds"
DEADLINE = 15  # seconds for a whole dispatch
MAX_ATTEMPTS = 12


def key(row, namespace: str) -> str:
    """Unique per operations database (its namespace, made once by the schema) and across a restore whose ids start
    again (the moment the event was created)."""
    return f"ops-{namespace}-{row['id']}-{int(row['created_at'].timestamp() * 1_000_000)}"


def payload(row, namespace: str) -> dict:
    return {"id": key(row, namespace), "event": row["kind"], "incident": row["incident_id"],
            "service": row["service"], "severity": row["severity"], "message": row["message"],
            "instance": row["instance"], "sequence": row["id"], "occurred_at": row["created_at"].isoformat(),
            "replayed": row["replayed_at"] is not None}


async def dispatch(pool, url: str, secret: str, client=httpx.AsyncClient) -> dict:
    token = uuid.uuid4().hex
    # One event per incident at a time, its earliest unsent one, so an incident's events arrive in order (its
    # "resolved" never before its "opened"); across incidents, worst first.
    async with pool.acquire(timeout=2) as conn:
        namespace = await conn.fetchval("SELECT value FROM ops.meta WHERE key='namespace'")
        # Attempts used up by workers that died mid-send (counted at claim) are dead-lettered, not retried forever.
        await conn.execute("""UPDATE ops.alert_events SET dead_at=now(), claim_token=NULL WHERE sent_at IS NULL
            AND dead_at IS NULL AND next_attempt<=now() AND attempts >= $1""", MAX_ATTEMPTS)
        rows = await conn.fetch(f"""UPDATE ops.alert_events SET claim_token=$1, next_attempt=now()+interval '{LEASE}',
                attempts=attempts+1
            WHERE id IN (SELECT e.id FROM ops.alert_events e WHERE e.sent_at IS NULL AND e.dead_at IS NULL
                AND e.next_attempt<=now() AND NOT EXISTS (SELECT 1 FROM ops.alert_events p
                    WHERE p.incident_id=e.incident_id AND p.id<e.id AND p.sent_at IS NULL AND p.dead_at IS NULL)
                ORDER BY e.severity, e.id LIMIT $2 FOR UPDATE SKIP LOCKED)
            RETURNING id, incident_id, kind, severity, service, instance, message, attempts, created_at,
                replayed_at""", token, BATCH)
    rows = sorted(rows, key=lambda r: (r["severity"], r["id"]))  # RETURNING keeps no order: worst first
    sent: list[int] = []
    tried: list[int] = []  # only these count as attempts; the rest of a batch cut off by the deadline doesn't
    try:
        async with asyncio.timeout(DEADLINE):
            async with client(timeout=3, follow_redirects=False) as http:
                for row in rows:
                    tried.append(row["id"])
                    body = payload(row, namespace)
                    try:
                        result = await http.post(url, json=body, headers={"Authorization": "Bearer " + secret,
                                                                          "Idempotency-Key": body["id"]})
                        if 200 <= result.status_code < 300:
                            sent.append(row["id"])
                    except httpx.HTTPError:
                        pass
    except TimeoutError:
        pass  # the rest are retried after their back-off
    failed = [i for i in tried if i not in sent]
    untried = [r["id"] for r in rows if r["id"] not in tried]
    async with pool.acquire(timeout=2) as conn:
        if sent:
            await conn.execute("""UPDATE ops.alert_events SET sent_at=now(), claim_token=NULL
                WHERE id=ANY($1::bigint[]) AND claim_token=$2""", sent, token)
        if failed:  # the attempt was counted at claim
            await conn.execute("""UPDATE ops.alert_events SET claim_token=NULL,
                    next_attempt=now()+make_interval(secs => least(3600, 30 * power(2, attempts - 1))),
                    dead_at=CASE WHEN attempts >= $3 THEN now() END
                WHERE id=ANY($1::bigint[]) AND claim_token=$2""", failed, token, MAX_ATTEMPTS)
        if untried:  # released for the next cycle, and the attempt counted at claim given back
            await conn.execute("""UPDATE ops.alert_events SET claim_token=NULL, next_attempt=now(), attempts=attempts-1
                WHERE id=ANY($1::bigint[]) AND claim_token=$2""", untried, token)
    return {"sent": len(sent), "failed": len(failed), "untried": len(untried)}


async def replay_dead(conn, limit: int) -> int:
    """Up to `limit` alerts given up on, oldest first, queued again (after the webhook is fixed) and marked replayed,
    so the receiver treats them as history if it already has a later event (`sequence`). Returns how many."""
    rows = await conn.fetch("""UPDATE ops.alert_events SET dead_at=NULL, attempts=0, next_attempt=now(),
            replayed_at=now()
        WHERE id IN (SELECT id FROM ops.alert_events WHERE dead_at IS NOT NULL ORDER BY id LIMIT $1 FOR UPDATE)
        RETURNING id""", limit)
    return len(rows)


async def health(conn) -> dict:
    """For the console: events waiting, how long the oldest has waited, and every event given up on (all that are
    kept, not just this week's) with the age of the oldest."""
    row = await conn.fetchrow("""SELECT count(*) FILTER (WHERE sent_at IS NULL AND dead_at IS NULL) AS pending,
            extract(epoch FROM now() - min(created_at) FILTER (WHERE sent_at IS NULL AND dead_at IS NULL))::int AS oldest,
            count(*) FILTER (WHERE dead_at IS NOT NULL) AS dead,
            extract(epoch FROM now() - min(created_at) FILTER (WHERE dead_at IS NOT NULL))::int AS oldest_dead
        FROM ops.alert_events""")
    return {"pending": row["pending"], "oldest_seconds": row["oldest"], "dead": row["dead"],
            "oldest_dead_seconds": row["oldest_dead"]}
