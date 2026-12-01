"""Delivery of ops.alert_events (appended by core/ops_lifecycle.py in the same transaction as the change).

At least once, never lost: up to BATCH due events, worst first, are claimed with a lease (claim_token, next_attempt
LEASE ahead) in a short transaction, then sent with no database lock held and within DEADLINE seconds of wall time
in all. A delivered event is marked sent only under its own claim (compare-and-set on the token), so a slow worker
whose lease ran out can't mark another's attempt. A failure backs off (30 s doubling, at most an hour); after
MAX_ATTEMPTS it is dead-lettered (dead_at) and shown on the console, never dropped. A worker that crashes after the
receiver accepted an event sends it again when the lease ends, with the same Idempotency-Key (the event id), so the
receiver keeps one copy."""
from __future__ import annotations

import asyncio
import os
import uuid

import httpx

BATCH = 10
LEASE = "60 seconds"
DEADLINE = 15  # seconds for a whole dispatch
MAX_ATTEMPTS = 12


def key(row) -> str:
    """Unique across environments (APP_ENV) and across a restored database whose ids start again: the id with the
    moment it was created."""
    env = os.getenv("APP_ENV", "production")
    return f"ops-{env}-{row['id']}-{int(row['created_at'].timestamp() * 1_000_000)}"


def payload(row) -> dict:
    return {"id": key(row), "event": row["kind"], "incident": row["incident_id"],
            "service": row["service"], "severity": row["severity"], "message": row["message"],
            "instance": row["instance"]}


async def dispatch(pool, url: str, secret: str, client=httpx.AsyncClient) -> dict:
    token = uuid.uuid4().hex
    # One event per incident at a time, its earliest unsent one, so an incident's events arrive in order (its
    # "resolved" never before its "opened"); across incidents, worst first.
    async with pool.acquire(timeout=2) as conn:
        rows = await conn.fetch(f"""UPDATE ops.alert_events SET claim_token=$1, next_attempt=now()+interval '{LEASE}'
            WHERE id IN (SELECT e.id FROM ops.alert_events e WHERE e.sent_at IS NULL AND e.dead_at IS NULL
                AND e.next_attempt<=now() AND NOT EXISTS (SELECT 1 FROM ops.alert_events p
                    WHERE p.incident_id=e.incident_id AND p.id<e.id AND p.sent_at IS NULL AND p.dead_at IS NULL)
                ORDER BY e.severity, e.id LIMIT $2 FOR UPDATE SKIP LOCKED)
            RETURNING id, incident_id, kind, severity, service, instance, message, attempts, created_at""", token, BATCH)
    rows = sorted(rows, key=lambda r: (r["severity"], r["id"]))  # RETURNING keeps no order: worst first
    sent: list[int] = []
    tried: list[int] = []  # only these count as attempts; the rest of a batch cut off by the deadline doesn't
    try:
        async with asyncio.timeout(DEADLINE):
            async with client(timeout=3, follow_redirects=False) as http:
                for row in rows:
                    tried.append(row["id"])
                    body = payload(row)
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
            await conn.execute("""UPDATE ops.alert_events SET sent_at=now(), claim_token=NULL, attempts=attempts+1
                WHERE id=ANY($1::bigint[]) AND claim_token=$2""", sent, token)
        if failed:
            await conn.execute("""UPDATE ops.alert_events SET claim_token=NULL, attempts=attempts+1,
                    next_attempt=now()+make_interval(secs => least(3600, 30 * power(2, attempts))),
                    dead_at=CASE WHEN attempts + 1 >= $3 THEN now() END
                WHERE id=ANY($1::bigint[]) AND claim_token=$2""", failed, token, MAX_ATTEMPTS)
        if untried:  # released for the next cycle, not charged
            await conn.execute("""UPDATE ops.alert_events SET claim_token=NULL, next_attempt=now()
                WHERE id=ANY($1::bigint[]) AND claim_token=$2""", untried, token)
    return {"sent": len(sent), "failed": len(failed), "untried": len(untried)}


async def replay_dead(conn) -> int:
    """Alerts given up on are queued again (after the webhook is fixed); returns how many."""
    rows = await conn.fetch("""UPDATE ops.alert_events SET dead_at=NULL, attempts=0, next_attempt=now()
        WHERE dead_at IS NOT NULL RETURNING id""")
    return len(rows)


async def health(conn) -> dict:
    """For the console: events waiting, how long the oldest has waited, and how many were given up on."""
    row = await conn.fetchrow("""SELECT count(*) FILTER (WHERE sent_at IS NULL AND dead_at IS NULL) AS pending,
            extract(epoch FROM now() - min(created_at) FILTER (WHERE sent_at IS NULL AND dead_at IS NULL))::int AS oldest,
            count(*) FILTER (WHERE dead_at IS NOT NULL AND created_at > now() - interval '7 days') AS dead
        FROM ops.alert_events""")
    return {"pending": row["pending"], "oldest_seconds": row["oldest"], "dead": row["dead"]}
