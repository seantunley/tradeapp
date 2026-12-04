"""Sends usage to Lago, read from the audit trail. Read-only on `audit_events`; its own state lives in
`billing_trial_state` (the cursor, the lease, counters, reconciliation marks and which dealerships are set up in
Lago) and `billing_trial_rejected` (events Lago refused, with its reason).

A pass, under a lease so only one server runs it at a time:
1. check the no-charge contract against Lago (contract.py); any mismatch sends nothing;
2. set up any allowlisted dealership not yet in Lago, and check each one's customer and subscription;
3. read new insert entries in pages by `seq`, map them to Lago events (MAPPING) and send them in batches. The cursor
   only moves forward, and only after Lago answered for the page. Events Lago refuses go to the ledger;
4. once a day, reconcile: send again every mapped entry of the last two days (Lago keeps each transaction_id once,
   so only what it never got is new: late commits behind the cursor), and retry the ledger's open events.
A failed call ends the pass with the circuit open: no more calls until the next pass, the cursor where it was,
nothing raised.
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from datetime import datetime, timedelta, timezone

from pymongo.errors import DuplicateKeyError

import docstore
import governance
from core.db import db

from billing_trial import config, contract, webhooks
from billing_trial.client import BATCH_MAX, Lago, LagoError

logger = logging.getLogger(__name__)
STATE = "billing_trial_state"
REJECTED = "billing_trial_rejected"
JOB = "billing_trial"
INTERVAL_S = 300
PAGE = 500
MAX_PAGES = 20  # at most 10,000 entries a pass; the rest wait for the next one
# `seq` is handed out at insert, not at commit, so an entry can become visible behind the cursor. A pass only reads
# entries older than SETTLE_S, and stops at the first younger one; the daily reconciliation sends anything that
# still committed behind the cursor. The trial's figures are approximate until reconciled.
SETTLE_S = 300
RECONCILE_EVERY_S = 24 * 3600
LEASE_S = 600
HOLDER = uuid.uuid4().hex  # this server, for the lease
LOG_EVERY_S = 3600
MAPPING = config.MAPPING
FIELDS = sorted({m[k] for m in MAPPING.values() for k in ("dealership_field", "property_field") if m[k]} | {"status"})
COUNTERS = ("sent", "duplicates", "rejected", "reconciled", "retried", "omitted")

# This server's readings of its own last pass, for the admin status. The counts are stored (counters()).
STATUS = {"last_pass_at": None, "last_pass_ok": None, "circuit": "closed", "last_error": None}
_last_log = {"at": 0.0}


def subscription_id(dealership_id: str) -> str:
    return f"trial-{dealership_id}"


async def to_event(entry: dict, ready: set[str]) -> dict | None:
    """The Lago event for one audit entry (_page's fields), or None when it isn't usage (config.MAPPING) of a
    dealership in `ready` (allowlisted, set up in Lago and checked)."""
    rule = MAPPING.get(entry["collection"])
    if not rule:
        return None
    counted, doc = rule["counted_status"], entry.get("document") or {}
    if entry["op"] == "insert":
        if counted and doc.get("status") not in counted:
            return None
    elif entry["op"] == "update" and counted:
        if entry.get("status_after") not in counted or entry.get("status_before") in counted:
            return None
        # An update entry holds only what changed: the record itself gives the dealership and the report type.
        doc = await db[entry["collection"]].find_one({"id": entry["entity_id"]}, {"_id": 0, **{f: 1 for f in FIELDS}}) or {}
    else:
        return None
    dealership = doc.get(rule["dealership_field"]) or (
        entry.get("dealership_id") if rule["dealership_field"] == "dealership_id" else None)
    if dealership not in ready:
        return None
    # To the millisecond: Lago ignores an event dated before its subscription started, and a whole-second timestamp
    # can fall just before a subscription made in the same second.
    event = {"transaction_id": f"{entry['collection']}:{entry.get('entity_id') or entry['id']}"[:200],
             "code": rule["code"], "external_subscription_id": subscription_id(dealership),
             "timestamp": round(datetime.fromisoformat(entry["at"]).timestamp(), 3)}
    if rule["property_field"] and doc.get(rule["property_field"]):
        event["properties"] = {"report_type": str(doc[rule["property_field"]])[:100]}
    return event


async def _events(rows: list[dict], ready: set[str]) -> list[dict]:
    """The events of a page. A bulk write to a usage collection is one summary entry without its records (governance
    BULK_THRESHOLD), so its usage can't be counted: it is kept as `omitted`, once, to be seen, never silently lost."""
    events = []
    for r in rows:
        if r["op"].startswith("bulk_"):
            if not await db[REJECTED].find_one({"_id": r["id"]}, {"_id": 1}):
                await db[REJECTED].insert_one({"_id": r["id"], "id": r["id"], "status": "omitted", "first_at": r["at"],
                                               "reason": f"bulk {r['op'][5:]} of {r['collection']}: not metered"})
                await _count(omitted=1)
            continue
        if (e := await to_event(r, ready)) is not None:
            events.append(e)
    return events


async def _fetch(sql: str, *args) -> list:
    coll = db[governance.AUDIT_COLLECTION]
    pool = await coll._conn_pool()
    async with docstore._pooled(pool) as conn:
        return await conn.fetch(sql.format(tbl=coll._tbl), *args)


async def _settled_seq(after: int) -> int:
    """The highest seq the pass may read: every entry up to it is older than SETTLE_S (it stops before the first
    younger one, so a young entry is never skipped)."""
    cutoff = (datetime.now(timezone.utc) - timedelta(seconds=SETTLE_S)).isoformat()
    rows = await _fetch("SELECT coalesce((SELECT min(seq) - 1 FROM {tbl} WHERE seq > $1 AND doc->>'at' > $2),"
                        " (SELECT max(seq) FROM {tbl} WHERE seq > $1), $1) AS seq", after, cutoff)
    return rows[0]["seq"]


async def _page(after: int, upto: int) -> list[dict]:
    """Entries of the usage collections after `after` up to `upto` that can be usage (inserts, updates that change a
    status, bulk writes), oldest first, with only the fields needed."""
    rows = await _fetch(
        "SELECT seq, doc->>'id' AS id, doc->>'at' AS at, doc->>'collection' AS collection, doc->>'op' AS op,"
        " doc->>'entity_id' AS entity_id, doc->>'dealership_id' AS dealership_id,"
        " doc->'changes'->'status'->>0 AS status_before, doc->'changes'->'status'->>1 AS status_after,"
        " (SELECT jsonb_object_agg(key, value) FROM jsonb_each(doc->'document') WHERE key = ANY($4::text[])) AS document"
        " FROM {tbl} WHERE seq > $1 AND seq <= $2 AND doc->>'collection' = ANY($3::text[])"
        " AND (doc->>'op' IN ('insert', 'bulk_insert', 'bulk_update')"
        "      OR (doc->>'op' = 'update' AND doc->'changes' ? 'status'))"
        " ORDER BY seq LIMIT " + str(PAGE),
        after, upto, list(MAPPING), FIELDS)
    return [{**dict(r), "document": json.loads(r["document"]) if r["document"] else {}} for r in rows]


async def cursor() -> int | None:
    row = await db[STATE].find_one({"id": "cursor"}, {"_id": 0, "seq": 1})
    return row["seq"] if row else None


async def _save_cursor(seq: int) -> None:
    """Forward only: a slower server can never move it back."""
    await db[STATE].update_one({"id": "cursor"}, {"$max": {"seq": seq}}, upsert=True)


async def _lease() -> bool:
    """Take or renew the pass lease (LEASE_S). False while another server holds it."""
    now = datetime.now(timezone.utc)
    try:
        await db[STATE].update_one(
            {"_id": "lease", "$or": [{"until": {"$lt": now.isoformat()}}, {"holder": HOLDER}]},
            {"$set": {"id": "lease", "holder": HOLDER, "until": (now + timedelta(seconds=LEASE_S)).isoformat()}},
            upsert=True)
    except DuplicateKeyError:  # the row exists and is someone else's, still valid
        return False
    return True


async def _release() -> None:
    await db[STATE].update_one({"_id": "lease", "holder": HOLDER}, {"$set": {"until": ""}})


async def counters() -> dict:
    row = await db[STATE].find_one({"id": "counters"}, {"_id": 0}) or {}
    return {k: row.get(k, 0) for k in COUNTERS}


async def _count(**inc) -> None:
    inc = {k: v for k, v in inc.items() if v}
    if inc:
        await db[STATE].update_one({"id": "counters"}, {"$inc": inc}, upsert=True)


async def _ledger(rejected: list[tuple[dict, str]]) -> None:
    """Keep each refused event once, with Lago's reason. The event holds a dealership id and a report type: no
    personal data."""
    now = governance.now_iso()
    for event, reason in rejected:
        tid = event["transaction_id"]
        await db[REJECTED].update_one({"_id": tid}, {
            "$set": {"id": tid, "event": event, "reason": reason, "status": "open", "last_at": now},
            "$inc": {"attempts": 1}, "$setOnInsert": {"first_at": now}}, upsert=True)


async def _send(lago: Lago, events: list[dict], counter: str = "sent") -> None:
    for i in range(0, len(events), BATCH_MAX):
        new, seen, rejected = await lago.send_events(events[i:i + BATCH_MAX])
        await _count(**{counter: new, "duplicates": seen, "rejected": len(rejected)})
        await _ledger(rejected)


async def _since(at: int) -> str:
    """When the audit entry at the cursor was written: a new subscription starts then, so every event sent for it
    (all after the cursor) falls inside it. Lago ignores events dated before a subscription's start."""
    rows = await _fetch("SELECT doc->>'at' AS at FROM {tbl} WHERE seq <= $1 ORDER BY seq DESC LIMIT 1", at)
    start = datetime.fromisoformat(rows[0]["at"]) if rows and rows[0]["at"] else datetime.now(timezone.utc)
    return (start - timedelta(seconds=1)).astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


async def _ready_dealerships(lago: Lago, allow: list[str], at: int) -> set[str]:
    """Allowlisted dealerships with a Lago customer and subscription, setting up the missing ones, each checked
    against the contract. Only the id and the trading name go to Lago: no email, phone, people's names or VAT
    numbers."""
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
    for dealership_id in sorted(done):
        await contract.check_dealership(lago, dealership_id, subscription_id(dealership_id))
    return done


def customer_payload(dealership_id: str, name) -> dict:
    return {"external_id": dealership_id, "name": str(name or dealership_id)[:200], "currency": "ZAR", "country": "ZA"}


async def _reconcile(lago: Lago, ready: set[str], at: int) -> None:
    """Once a day: send again every mapped entry from the cursor of two reconciliations ago up to the cursor (about
    two days; no transaction stays open that long), so an entry that committed behind the cursor is sent. Lago keeps
    each transaction_id once, so only what it never got counts, as `reconciled`. Then retry the ledger."""
    mark = await db[STATE].find_one({"id": "reconcile"}, {"_id": 0}) or {}
    last = mark.get("at")
    if last and datetime.now(timezone.utc) - datetime.fromisoformat(last) < timedelta(seconds=RECONCILE_EVERY_S):
        return
    marks = mark.get("marks") or []
    if marks:
        after = marks[0]
        while after < at:
            if not await _lease():
                return
            rows = await _page(after, at)
            events = await _events(rows, ready)
            # Events already in the ledger are retried below, once, not again here.
            kept = {r["id"] for r in await db[REJECTED].find(
                {"id": {"$in": [e["transaction_id"] for e in events]}}, {"_id": 0, "id": 1}).to_list(None)}
            await _send(lago, [e for e in events if e["transaction_id"] not in kept], counter="reconciled")
            if len(rows) < PAGE:
                break
            after = rows[-1]["seq"]
    open_ = [r for r in await db[REJECTED].find({"status": "open"}, {"_id": 0}).to_list(BATCH_MAX)
             if (r.get("event") or {}).get("external_subscription_id") in {subscription_id(d) for d in ready}]
    if open_:
        new, seen, rejected = await lago.send_events([r["event"] for r in open_])
        await _count(retried=new, duplicates=seen)
        await _ledger(rejected)
        still = {e["transaction_id"] for e, _ in rejected}
        for r in open_:
            if r["id"] not in still:
                await db[REJECTED].update_one({"_id": r["id"]}, {"$set": {"status": "resolved",
                                                                          "resolved_at": governance.now_iso()}})
    await db[STATE].update_one({"id": "reconcile"}, {"$set": {"at": governance.now_iso(), "marks": (marks + [at])[-2:]}},
                               upsert=True)


async def run_pass(lago: Lago) -> None:
    """One pass. Never raises: a failure is recorded in STATUS and logged at most once an hour."""
    STATUS["last_pass_at"] = governance.now_iso()
    if not await _lease():
        STATUS.update(last_pass_ok=True, last_error=None, circuit="closed (another server ran this pass)")
        return
    try:
        await contract.check_lago(lago)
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
            await _send(lago, await _events(rows, ready))
            nxt = rows[-1]["seq"] if len(rows) == PAGE else upto
            if nxt != at:
                await _save_cursor(nxt)
                at = nxt
            if len(rows) < PAGE or not await _lease():
                break
        await _reconcile(lago, ready, at)
        await webhooks.prune()
        STATUS.update(last_pass_ok=True, circuit="closed", last_error=None)
    except Exception as e:  # noqa: BLE001 - never into the app; LagoError and Refused open the circuit until next pass
        # A LagoError's message is a status or an exception class (client.py), never a body or the key; a Refused
        # names the broken rule.
        if isinstance(e, contract.Refused):
            error, circuit = f"Refused: {e}", "refused"
        elif isinstance(e, LagoError):
            error, circuit = f"LagoError: {e}", "open"
        else:
            error, circuit = type(e).__name__, STATUS["circuit"]
        STATUS.update(last_pass_ok=False, last_error=error, circuit=circuit)
        if not _last_log["at"] or time.monotonic() - _last_log["at"] > LOG_EVERY_S:
            _last_log["at"] = time.monotonic()
            logger.warning("Lago trial: pass failed (%s); tried again next pass", error)
    finally:
        await _release()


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
