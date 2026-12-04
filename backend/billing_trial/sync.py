"""Sends usage to Lago, read from the audit trail. Read-only on `audit_events`; its own state lives in
`billing_trial_state` (the cursor, and which dealerships have their Lago customer and subscription).

A pass: set up any allowlisted dealership not yet in Lago, then read new insert entries in pages by `seq`, map them
to Lago events (MAPPING) and send them in batches. The cursor moves only after Lago accepted a page. A failed call
ends the pass with the circuit open: no more calls until the next pass, the cursor where it was, nothing raised.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import datetime, timedelta, timezone

import docstore
import governance
from core.db import db

from billing_trial import config
from billing_trial.client import BATCH_MAX, Lago, LagoError

logger = logging.getLogger(__name__)
STATE = "billing_trial_state"
JOB = "billing_trial"
INTERVAL_S = 300
PAGE = 500
MAX_PAGES = 20  # at most 10,000 entries a pass; the rest wait for the next one
# ponytail: `seq` is handed out at insert, so a transaction still open when a pass reads could commit a lower seq
# behind the cursor. Entries younger than this are left for the next pass; a transaction open longer than this
# (far past the statement and idle limits) would be missed. A commit-ordered outbox is the upgrade if that matters.
SETTLE_S = 300
LOG_EVERY_S = 3600
MAPPING = config.MAPPING
FIELDS = sorted({m[k] for m in MAPPING.values() for k in ("dealership_field", "property_field") if m[k]})

# This server's readings (a restart resets them), for the admin status.
STATUS = {"last_pass_at": None, "last_pass_ok": None, "sent": 0, "failed": 0, "circuit": "closed", "last_error": None}
_last_log = {"at": 0.0}


def subscription_id(dealership_id: str) -> str:
    return f"trial-{dealership_id}"


def to_event(entry: dict, ready: set[str]) -> dict | None:
    """The Lago event for one audit entry (id, at, collection, document), or None when it isn't usage of a
    dealership in `ready` (allowlisted and set up in Lago)."""
    rule = MAPPING.get(entry["collection"])
    doc = entry.get("document") or {}
    dealership = doc.get(rule["dealership_field"]) if rule else None
    if dealership not in ready:
        return None
    # To the millisecond: Lago ignores an event dated before its subscription started, and a whole-second timestamp
    # can fall just before a subscription made in the same second.
    event = {"transaction_id": entry["id"], "code": rule["code"], "external_subscription_id": subscription_id(dealership),
             "timestamp": round(datetime.fromisoformat(entry["at"]).timestamp(), 3)}
    if rule["property_field"] and doc.get(rule["property_field"]):
        event["properties"] = {"report_type": str(doc[rule["property_field"]])[:100]}
    return event


async def _fetch(sql: str, *args) -> list:
    coll = db[governance.AUDIT_COLLECTION]
    pool = await coll._conn_pool()
    async with docstore._pooled(pool) as conn:
        return await conn.fetch(sql.format(tbl=coll._tbl), *args)


async def _settled_seq(after: int) -> int:
    cutoff = (datetime.now(timezone.utc) - timedelta(seconds=SETTLE_S)).isoformat()
    rows = await _fetch("SELECT seq FROM {tbl} WHERE seq > $1 AND doc->>'at' <= $2 ORDER BY seq DESC LIMIT 1",
                        after, cutoff)
    return rows[0]["seq"] if rows else after


async def _page(after: int, upto: int) -> list[dict]:
    """Insert entries of the mapped collections after `after` up to `upto`, oldest first, with only the fields needed."""
    rows = await _fetch(
        "SELECT seq, doc->>'id' AS id, doc->>'at' AS at, doc->>'collection' AS collection,"
        " (SELECT jsonb_object_agg(key, value) FROM jsonb_each(doc->'document') WHERE key = ANY($4::text[])) AS document"
        " FROM {tbl} WHERE seq > $1 AND seq <= $2 AND doc->>'op' = 'insert' AND doc->>'collection' = ANY($3::text[])"
        " ORDER BY seq LIMIT " + str(PAGE),
        after, upto, list(MAPPING), FIELDS)
    return [{**dict(r), "document": json.loads(r["document"]) if r["document"] else {}} for r in rows]


async def cursor() -> int | None:
    row = await db[STATE].find_one({"id": "cursor"}, {"_id": 0, "seq": 1})
    return row["seq"] if row else None


async def _save_cursor(seq: int) -> None:
    await db[STATE].update_one({"id": "cursor"}, {"$set": {"seq": seq}}, upsert=True)


async def _since(at: int) -> str:
    """When the audit entry at the cursor was written: a new subscription starts then, so every event sent for it
    (all after the cursor) falls inside it. Lago ignores events dated before a subscription's start."""
    rows = await _fetch("SELECT doc->>'at' AS at FROM {tbl} WHERE seq <= $1 ORDER BY seq DESC LIMIT 1", at)
    start = datetime.fromisoformat(rows[0]["at"]) if rows and rows[0]["at"] else datetime.now(timezone.utc)
    return (start - timedelta(seconds=1)).astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


async def _ready_dealerships(lago: Lago, allow: list[str], at: int) -> set[str]:
    """Allowlisted dealerships with a Lago customer and subscription, setting up the missing ones. Only the id and
    the trading name go to Lago: no email, phone, people's names or VAT numbers."""
    done = {r["dealership_id"] for r in await db[STATE].find(
        {"kind": "customer", "dealership_id": {"$in": allow}}, {"_id": 0, "dealership_id": 1}).to_list(None)}
    for dealership_id in allow:
        if dealership_id in done:
            continue
        d = await db.dealerships.find_one({"id": dealership_id}, {"_id": 0, "name": 1})
        if not d:
            continue
        await lago.upsert_customer(customer_payload(dealership_id, d.get("name")))
        await lago.create_subscription({"external_customer_id": dealership_id, "plan_code": config.PLAN_CODE,
                                        "external_id": subscription_id(dealership_id),
                                        "subscription_at": await _since(at)})
        await db[STATE].update_one({"id": f"customer:{dealership_id}"},
                                   {"$set": {"kind": "customer", "dealership_id": dealership_id,
                                             "subscribed_at": governance.now_iso()}}, upsert=True)
        done.add(dealership_id)
    return done


def customer_payload(dealership_id: str, name) -> dict:
    return {"external_id": dealership_id, "name": str(name or dealership_id)[:200], "currency": "ZAR", "country": "ZA"}


async def run_pass(lago: Lago) -> None:
    """One pass. Never raises: a failure is recorded in STATUS and logged at most once an hour."""
    STATUS["last_pass_at"] = governance.now_iso()
    try:
        at = await cursor()
        if at is None:  # first pass: the trial counts from now, not from the whole history
            rows = await _fetch("SELECT coalesce(max(seq), 0) AS seq FROM {tbl}")
            at = rows[0]["seq"]
            await _save_cursor(at)
        # The cursor moves on even with an empty allowlist, so a dealership added later counts from then.
        ready = await _ready_dealerships(lago, config.dealerships(), at)
        upto = await _settled_seq(at)
        for _ in range(MAX_PAGES):
            rows = await _page(at, upto) if at < upto else []
            events = [e for e in (to_event(r, ready) for r in rows) if e]
            for i in range(0, len(events), BATCH_MAX):
                sent, failed = await lago.send_events(events[i:i + BATCH_MAX])
                STATUS["sent"] += sent
                STATUS["failed"] += failed
            nxt = rows[-1]["seq"] if len(rows) == PAGE else upto
            if nxt != at:
                await _save_cursor(nxt)
                at = nxt
            if len(rows) < PAGE:
                break
        STATUS.update(last_pass_ok=True, circuit="closed", last_error=None)
    except Exception as e:  # noqa: BLE001 - never into the app; LagoError opens the circuit until the next pass
        # A LagoError's message is a status or an exception class (client.py), never a body or the key.
        error = f"LagoError: {e}" if isinstance(e, LagoError) else type(e).__name__
        STATUS.update(last_pass_ok=False, last_error=error,
                      circuit="open" if isinstance(e, LagoError) else STATUS["circuit"])
        if not _last_log["at"] or time.monotonic() - _last_log["at"] > LOG_EVERY_S:
            _last_log["at"] = time.monotonic()
            logger.warning("Lago trial: pass failed (%s); tried again next pass", error)


async def loop() -> None:
    """The one background loop: a pass, then wait (in economy mode until the shared wake-up)."""
    from core import economy, ops_jobs
    while True:
        ops_jobs.start(JOB)
        try:
            with governance.system_actor("billing-trial"):
                async with Lago(config.api_url(), config.api_key()) as lago:
                    await run_pass(lago)
        except Exception as e:  # noqa: BLE001 - run_pass never raises; this keeps the loop alive whatever happens
            STATUS.update(last_pass_ok=False, last_error=type(e).__name__)
        wait = economy.interval(INTERVAL_S)
        ops_jobs.finish(JOB, wait, error=None if STATUS["last_pass_ok"] else STATUS["last_error"])
        await asyncio.sleep(wait)
