"""Reads of the operations store that never touch the business database (review of #38, P1-2 and P2-7):

    status(store)                  what on-call needs during an outage: open incidents, which servers report,
                                   alert delivery health. Served by /api/operations/status with its own token.
    incidents_page(store, ...)     every incident, newest activity first, a page at a time (keyset, no OFFSET):
                                   the console's own read stops at 100.
    actions(store, incident_id)    who did what to an incident, when and why.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from core import ops_outbox
from core.operations_store import STALE


def _plain(row) -> dict:
    return {k: v.isoformat() if hasattr(v, "isoformat") else v for k, v in dict(row).items()}


async def status(store) -> Optional[dict]:
    if not await store.connect():
        return None
    async with store.pool.acquire(timeout=2) as conn:
        incidents = await conn.fetch("""SELECT id, severity, service, message, opened_at, last_seen, acknowledged_at,
                left(instance, 6) AS server, handed_over_at IS NOT NULL AS handed_over
            FROM ops.incidents WHERE resolved_at IS NULL ORDER BY severity, opened_at LIMIT 200""")
        total = await conn.fetchval("SELECT count(*) FROM ops.incidents WHERE resolved_at IS NULL")
        servers = await conn.fetchrow(f"""SELECT count(*) FILTER (WHERE observed_at >= now() - interval '{STALE}') AS reporting,
                count(*) FILTER (WHERE observed_at < now() - interval '{STALE}') AS stopped, max(observed_at) AS last_report
            FROM ops.snapshots""")
        alerts = await ops_outbox.health(conn)
    return {"generated_at": datetime.now(timezone.utc).isoformat(), "open_total": total,
            "open_incidents": [_plain(r) for r in incidents], "servers": _plain(servers), "alerts": alerts}


async def incidents_page(store, *, resolved: bool, before: Optional[tuple[datetime, str]] = None,
                         limit: int = 100) -> Optional[dict]:
    """A page of open (resolved=False) or resolved incidents, newest activity first, after the cursor `before`
    (last_seen, id) from the previous page."""
    if not await store.connect():
        return None
    cursor_sql, args = "", [resolved, limit + 1]
    if before:
        cursor_sql, args = " AND (last_seen, id) < ($3, $4)", args + list(before)
    async with store.pool.acquire(timeout=2) as conn:
        # Page first. Resolve alert and acknowledgement evidence for at most one page,
        # including incidents outside the 100 rows in the main snapshot.
        rows = await conn.fetch(f"""SELECT i.*, e.sent_at AS notified_at,
                CASE WHEN e.attempts > 0 AND e.sent_at IS NULL THEN e.next_attempt END AS last_attempt,
                e.dead_at IS NOT NULL AS alert_failed,
                a.actor_email AS acknowledged_by, a.reason AS acknowledged_note
            FROM (SELECT id, instance, service, severity, message, opened_at, last_seen,
                    acknowledged_at, resolved_at, handed_over_at, unconfirmed_since
                  FROM ops.incidents WHERE (resolved_at IS NOT NULL) = $1{cursor_sql}
                  ORDER BY last_seen DESC, id DESC LIMIT $2) i
            LEFT JOIN LATERAL (SELECT sent_at, attempts, next_attempt, dead_at FROM ops.alert_events
                    WHERE incident_id=i.id ORDER BY id DESC LIMIT 1) e ON true
            LEFT JOIN LATERAL (SELECT actor_email, reason FROM ops.actions
                    WHERE incident_id=i.id AND action='acknowledge' ORDER BY id DESC LIMIT 1) a ON true
            ORDER BY i.last_seen DESC, i.id DESC""", *args)
    page = [_plain(r) for r in rows[:limit]]
    more = len(rows) > limit
    return {"incidents": page, "next": {"last_seen": page[-1]["last_seen"], "id": page[-1]["id"]} if more else None}


async def actions(store, incident_id: str) -> Optional[list[dict]]:
    if not await store.connect():
        return None
    async with store.pool.acquire(timeout=2) as conn:
        rows = await conn.fetch("""SELECT action, actor_id, actor_email, reason, at FROM ops.actions
            WHERE incident_id = $1 ORDER BY id DESC LIMIT 100""", incident_id)
    return [_plain(r) for r in rows]
