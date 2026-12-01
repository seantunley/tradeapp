"""How an incident lives (inside the operations store's lifecycle transaction, on `conn`).

Two kinds of service. A shared one (the database, an outside provider, certificates, capacity, a configured health
check) is the same thing for every server, so any server's confirmed reading can continue or close it. A local one
(LOCAL: this server's disk, its connection pool, its API traffic, its background jobs) belongs to the server that
raised it: when that server is gone, only its successor may adopt or close it. The successor is the server named
when it was replaced, or the next one started on the same machine after it handed over. Any other server's reading
says nothing about it, so it stays open (handed over, unconfirmed) until the successor confirms or an operator
retires it.

- raise_(): a confirmed failing condition. This server's open incident is updated (worse: 'escalated'); else a
  handed-over one it may adopt continues (worse: 'escalated'; no new page otherwise); else one closed within REOPEN
  that it may reopen is reopened ('reopened', always sent); else a new one opens ('opened').
- clear(): confirmed fine. This server's incident, and handed-over ones it may close, close ('resolved').
- unconfirmed(): no reading either way: nothing closes; marked unconfirmed since then.
- hand_over(): a server shuts down or is replaced: its incidents stay open, handed over (to `successor` if known).
- retire(): an operator confirms servers are gone: what they raised closes ('retired').

Every change someone should hear about is appended to ops.alert_events in the same transaction
(core/ops_outbox.py sends them)."""
from __future__ import annotations

import uuid
from datetime import datetime

REOPEN = "15 minutes"
LOCAL = frozenset({"disk", "database_pool", "api", "background_jobs"})

# Which handed-over incidents this server may adopt or close: any, for a shared service; for a local one, only
# those of the server it succeeded on this machine. Parameters: :local (LOCAL), :me, :host, :started.
_MAY_TAKE = """handed_over_at IS NOT NULL AND (NOT (service = ANY(:local::text[]))
    OR (host = :host AND (successor = :me OR (successor IS NULL AND handed_over_at <= :started))))"""


def _sql(text: str, names: list[str]) -> str:
    """Named :parameters to asyncpg's $n, in the order of `names`."""
    for i, name in enumerate(names, 1):
        text = text.replace(":" + name, "$" + str(i))
    return text


async def event(conn, incident_id: str, kind: str) -> None:
    await conn.execute("""INSERT INTO ops.alert_events(incident_id,kind,severity,service,instance,message)
        SELECT id,$2,severity,service,instance,message FROM ops.incidents WHERE id=$1""", incident_id, kind)


async def raise_(conn, instance: str, item: dict, host: str | None = None, started: datetime | None = None) -> str:
    service, severity, message = item["service"], item["severity"], item["message"]
    local = list(LOCAL)
    mine = await conn.fetchrow("""SELECT id, severity FROM ops.incidents
        WHERE instance=$1 AND service=$2 AND resolved_at IS NULL""", instance, service)
    if mine:
        await conn.execute("""UPDATE ops.incidents SET last_seen=now(), severity=$2, message=$3, unconfirmed_since=NULL
            WHERE id=$1""", mine["id"], severity, message)
        if severity < mine["severity"]:  # P1 sorts before P2: worse
            await event(conn, mine["id"], "escalated")
        return mine["id"]
    handed = await conn.fetchrow(_sql(f"""SELECT id, severity FROM ops.incidents WHERE service=:service
        AND resolved_at IS NULL AND {_MAY_TAKE} ORDER BY opened_at LIMIT 1 FOR UPDATE""",
        ["service", "local", "me", "host", "started"]), service, local, instance, host, started)
    if handed:  # the outage its predecessor raised continues: the same incident, no new page unless worse
        await conn.execute("""UPDATE ops.incidents SET instance=$2, host=$3, handed_over_at=NULL, successor=NULL,
            last_seen=now(), severity=$4, message=$5, unconfirmed_since=NULL WHERE id=$1""",
            handed["id"], instance, host, severity, message)
        if severity < handed["severity"]:
            await event(conn, handed["id"], "escalated")
        return handed["id"]
    # Back within REOPEN of closing: a shared service's incident, whoever closed it; a local one, only this server's
    # own or its machine's.
    reopened = await conn.fetchval(f"""UPDATE ops.incidents SET resolved_at=NULL, instance=$1, host=$5, last_seen=now(),
            severity=$3, message=$4, handed_over_at=NULL, successor=NULL, unconfirmed_since=NULL
        WHERE id=(SELECT id FROM ops.incidents WHERE service=$2 AND resolved_at > now()-interval '{REOPEN}'
                  AND (NOT (service = ANY($6::text[])) OR instance=$1 OR host=$5)
                  ORDER BY resolved_at DESC LIMIT 1)
        RETURNING id""", instance, service, severity, message, host, local)
    if reopened:
        await event(conn, reopened, "reopened")
        return reopened
    new = uuid.uuid4().hex
    await conn.execute("""INSERT INTO ops.incidents(id,instance,host,service,severity,message,opened_at,last_seen)
        VALUES($1,$2,$3,$4,$5,$6,now(),now())""", new, instance, host, service, severity, message)
    await event(conn, new, "opened")
    return new


async def clear(conn, instance: str, service: str, host: str | None = None, started: datetime | None = None) -> list[str]:
    closed = await conn.fetch(_sql(f"""UPDATE ops.incidents SET resolved_at=now(), unconfirmed_since=NULL
        WHERE service=:service AND resolved_at IS NULL AND (instance=:me OR ({_MAY_TAKE})) RETURNING id""",
        ["service", "local", "me", "host", "started"]), service, list(LOCAL), instance, host, started)
    for row in closed:
        await event(conn, row["id"], "resolved")
    return [r["id"] for r in closed]


async def unconfirmed(conn, instance: str, seen: list[str]) -> None:
    await conn.execute("""UPDATE ops.incidents SET unconfirmed_since=coalesce(unconfirmed_since, now())
        WHERE instance=$1 AND resolved_at IS NULL AND service<>'heartbeat' AND NOT (service=ANY($2::text[]))""",
        instance, seen)


async def hand_over(conn, instances: list[str], actor: str, reason: str, successor: str | None = None) -> None:
    handed = await conn.fetch("""UPDATE ops.incidents SET handed_over_at=now(), successor=$2
        WHERE instance=ANY($1::text[]) AND resolved_at IS NULL AND service<>'heartbeat' AND handed_over_at IS NULL
        RETURNING id""", instances, successor)
    await conn.executemany("INSERT INTO ops.actions(incident_id,actor_id,action,reason) VALUES($1,$2,'handed_over',$3)",
                           [(r["id"], actor, reason) for r in handed])
    beats = await conn.fetch("""UPDATE ops.incidents SET resolved_at=now() WHERE instance=ANY($1::text[])
        AND service='heartbeat' AND resolved_at IS NULL RETURNING id""", instances)
    for row in beats:
        await event(conn, row["id"], "resolved")


async def retire(conn, instances: list[str], actor: str, reason: str) -> int:
    closed = await conn.fetch("""UPDATE ops.incidents SET resolved_at=now() WHERE instance=ANY($1::text[])
        AND resolved_at IS NULL RETURNING id""", instances)
    for row in closed:
        await event(conn, row["id"], "retired")
    await conn.executemany("INSERT INTO ops.actions(incident_id,actor_id,action,reason) VALUES($1,$2,'retire_instance',$3)",
                           [(r["id"], actor, reason) for r in closed])
    return len(closed)
