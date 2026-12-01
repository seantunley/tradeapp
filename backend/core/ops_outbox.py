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
import uuid

import httpx

BATCH = 10
LEASE = "60 seconds"
DEADLINE = 15  # seconds for a whole dispatch
MAX_ATTEMPTS = 12


def payload(row) -> dict:
    return {"id": f"ops-event-{row['id']}", "event": row["kind"], "incident": row["incident_id"],
            "service": row["service"], "severity": row["severity"], "message": row["message"],
            "instance": row["instance"]}


async def dispatch(pool, url: str, secret: str, client=httpx.AsyncClient) -> dict:
    token = uuid.uuid4().hex
    async with pool.acquire(timeout=2) as conn:
        rows = await conn.fetch(f"""UPDATE ops.alert_events SET claim_token=$1, attempts=attempts+1,
                next_attempt=now()+interval '{LEASE}'
            WHERE id IN (SELECT id FROM ops.alert_events WHERE sent_at IS NULL AND dead_at IS NULL
                AND next_attempt<=now() ORDER BY severity, id LIMIT $2 FOR UPDATE SKIP LOCKED)
            RETURNING id, incident_id, kind, severity, service, instance, message, attempts""", token, BATCH)
    rows = sorted(rows, key=lambda r: (r["severity"], r["id"]))  # RETURNING keeps no order: worst first
    sent: list[int] = []
    try:
        async with asyncio.timeout(DEADLINE):
            async with client(timeout=3, follow_redirects=False) as http:
                for row in rows:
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
    failed = [r["id"] for r in rows if r["id"] not in sent]
    async with pool.acquire(timeout=2) as conn:
        if sent:
            await conn.execute("""UPDATE ops.alert_events SET sent_at=now(), claim_token=NULL
                WHERE id=ANY($1::bigint[]) AND claim_token=$2""", sent, token)
        if failed:
            await conn.execute("""UPDATE ops.alert_events SET claim_token=NULL,
                    next_attempt=now()+make_interval(secs => least(3600, 30 * power(2, attempts - 1))),
                    dead_at=CASE WHEN attempts >= $3 THEN now() END
                WHERE id=ANY($1::bigint[]) AND claim_token=$2""", failed, token, MAX_ATTEMPTS)
    return {"sent": len(sent), "failed": len(failed)}


async def health(conn) -> dict:
    """For the console: events waiting, how long the oldest has waited, and how many were given up on."""
    row = await conn.fetchrow("""SELECT count(*) FILTER (WHERE sent_at IS NULL AND dead_at IS NULL) AS pending,
            extract(epoch FROM now() - min(created_at) FILTER (WHERE sent_at IS NULL AND dead_at IS NULL))::int AS oldest,
            count(*) FILTER (WHERE dead_at IS NOT NULL AND created_at > now() - interval '7 days') AS dead
        FROM ops.alert_events""")
    return {"pending": row["pending"], "oldest_seconds": row["oldest"], "dead": row["dead"]}
