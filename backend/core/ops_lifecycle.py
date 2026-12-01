"""How an incident lives (inside the operations store's lifecycle transaction, on `conn`).

- raise_(): a confirmed failing condition. This server's open incident for the service is updated (worse: an
  'escalated' event). Failing that, one handed over by a server that shut down or was replaced is adopted, so a
  deploy during an outage doesn't page again. Failing that, the same service's incident closed within REOPEN is
  reopened ('reopened', always sent: on-call heard it was resolved). Otherwise a new one opens ('opened').
- clear(): the service confirmed fine by fresh readings. This server's incident and any handed-over one for the
  service close ('resolved').
- unconfirmed(): no reading either way. Nothing closes; the incident is marked unconfirmed since then.
- hand_over(): a server shuts down or is replaced. Its incidents stay open, marked handed over, until its
  replacement adopts them or confirms recovery: closing them without that proof would hide an outage.
- retire(): an operator confirms a server is gone; what it raised closes ('retired') with the reason.

Every change that someone should hear about is appended to ops.alert_events in the same transaction
(core/ops_outbox.py sends them)."""
from __future__ import annotations

import uuid

REOPEN = "15 minutes"


async def event(conn, incident_id: str, kind: str) -> None:
    await conn.execute("""INSERT INTO ops.alert_events(incident_id,kind,severity,service,instance,message)
        SELECT id,$2,severity,service,instance,message FROM ops.incidents WHERE id=$1""", incident_id, kind)


async def raise_(conn, instance: str, item: dict) -> str:
    service, severity, message = item["service"], item["severity"], item["message"]
    mine = await conn.fetchrow("""SELECT id, severity FROM ops.incidents
        WHERE instance=$1 AND service=$2 AND resolved_at IS NULL""", instance, service)
    if mine:
        await conn.execute("""UPDATE ops.incidents SET last_seen=now(), severity=$2, message=$3, unconfirmed_since=NULL
            WHERE id=$1""", mine["id"], severity, message)
        if severity < mine["severity"]:  # P1 sorts before P2: worse
            await event(conn, mine["id"], "escalated")
        return mine["id"]
    handed = await conn.fetchrow("""SELECT id, severity FROM ops.incidents WHERE service=$1 AND resolved_at IS NULL
        AND handed_over_at IS NOT NULL ORDER BY opened_at LIMIT 1 FOR UPDATE""", service)
    if handed:  # the outage the previous server raised continues: same incident, no new page unless worse
        await conn.execute("""UPDATE ops.incidents SET instance=$2, handed_over_at=NULL, last_seen=now(), severity=$3,
            message=$4, unconfirmed_since=NULL WHERE id=$1""", handed["id"], instance, severity, message)
        if severity < handed["severity"]:
            await event(conn, handed["id"], "escalated")
        return handed["id"]
    reopened = await conn.fetchval(f"""UPDATE ops.incidents SET resolved_at=NULL, instance=$1, last_seen=now(),
            severity=$3, message=$4, handed_over_at=NULL, unconfirmed_since=NULL
        WHERE id=(SELECT id FROM ops.incidents WHERE service=$2 AND resolved_at > now()-interval '{REOPEN}'
                  ORDER BY resolved_at DESC LIMIT 1)
        RETURNING id""", instance, service, severity, message)
    if reopened:
        await event(conn, reopened, "reopened")
        return reopened
    new = uuid.uuid4().hex
    await conn.execute("""INSERT INTO ops.incidents(id,instance,service,severity,message,opened_at,last_seen)
        VALUES($1,$2,$3,$4,$5,now(),now())""", new, instance, service, severity, message)
    await event(conn, new, "opened")
    return new


async def clear(conn, instance: str, service: str) -> list[str]:
    closed = await conn.fetch("""UPDATE ops.incidents SET resolved_at=now(), unconfirmed_since=NULL
        WHERE service=$2 AND resolved_at IS NULL AND (instance=$1 OR handed_over_at IS NOT NULL)
        RETURNING id""", instance, service)
    for row in closed:
        await event(conn, row["id"], "resolved")
    return [r["id"] for r in closed]


async def unconfirmed(conn, instance: str, seen: list[str]) -> None:
    await conn.execute("""UPDATE ops.incidents SET unconfirmed_since=coalesce(unconfirmed_since, now())
        WHERE instance=$1 AND resolved_at IS NULL AND service<>'heartbeat' AND NOT (service=ANY($2::text[]))""",
        instance, seen)


async def hand_over(conn, instances: list[str], actor: str, reason: str) -> None:
    handed = await conn.fetch("""UPDATE ops.incidents SET handed_over_at=now() WHERE instance=ANY($1::text[])
        AND resolved_at IS NULL AND service<>'heartbeat' AND handed_over_at IS NULL RETURNING id""", instances)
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
