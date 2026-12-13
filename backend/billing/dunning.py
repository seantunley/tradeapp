"""The billing jobs loop (#872): what follows an invoice, off the request path. One server at a time (a lease).

Each pass:
1. registers TradeAPP's webhook endpoint in Lago, once per address (GET then POST or PUT /webhook_endpoints: Lago keeps
   one endpoint per URL, webhook_endpoint.rb:35, so a repeat is refused, never doubled);
2. fetches the whole invoice from Lago when a payment-status update came first and left it without its period (GET
   /invoices/:id), then runs the month-end check of each new invoice (invoices.check_missed) and sends the charges it found missing as new
   events dated now (`<key>:late`; Lago keeps one event per transaction_id, so a repeat is never billed twice);
3. tells Lago about invoices paid in TradeAPP (PUT /invoices/:id {payment_status: succeeded}, the unlicensed way);
4. once a day, from 08:00 SAST: the reminder on the due date (the 7th), the reminder 7 days later (the 14th), the hold 14
   days after the due date (a group payer's hold covers all its dealerships), and the owner's summary when it has
   anything in it. Each step happens once per invoice (a claim row), so a pass that runs twice, or an admin's lift, is
   never undone by the next day's pass.
Lago down: the Lago steps wait for the next pass, nothing is lost, and the daily steps still run.

It sleeps until 08:00 SAST (06:00 UTC, one of economy mode's shared wake-ups), or less while Lago still has to be told
something; a webhook or an admin's payment wakes it."""
from __future__ import annotations

import asyncio
import logging
import time
import uuid
from datetime import datetime, timedelta, timezone

from pymongo.errors import DuplicateKeyError

import docstore
from core.db import db
from core.util import SAST, now_utc

from billing import capture, clients, config, invoice_docs, invoices, notices, suspension, webhooks
from billing.client import BATCH_MAX, Lago, LagoError, LagoRefused

logger = logging.getLogger(__name__)
JOB, STATE = "billing_dunning", "billing_state"
DAILY_HOUR_UTC = 6  # 08:00 SAST
RETRY_S = 900
LEASE_S = 600
HOLDER = uuid.uuid4().hex
STATUS = {"last_pass_at": None, "last_error": None}
_wake = asyncio.Event()


def wake() -> None:
    _wake.set()


def today_sast(now: datetime | None = None) -> str:
    return (now or datetime.now(timezone.utc)).astimezone(SAST).date().isoformat()


async def _lease() -> bool:
    now = datetime.now(timezone.utc)
    try:
        await db[STATE].update_one(
            {"_id": "dunning-lease", "$or": [{"until": {"$lt": now.isoformat()}}, {"holder": HOLDER}]},
            {"$set": {"id": "dunning-lease", "holder": HOLDER, "until": (now + timedelta(seconds=LEASE_S)).isoformat()}},
            upsert=True)
    except DuplicateKeyError:
        return False
    return True


async def _claim(key: str) -> bool:
    """Once only: True the first time `key` is claimed (inside the caller's transaction)."""
    try:
        async with docstore.transaction(db):  # a savepoint, so a repeat doesn't end the caller's transaction
            await db[STATE].insert_one({"_id": key, "id": key, "at": now_utc()})
        return True
    except DuplicateKeyError:
        return False


# ---------------------------------------------------------------- Lago

async def register_webhook(lago: Lago) -> None:
    url = config.webhook_url()
    mark = await db[STATE].find_one({"id": "webhook"}, {"_id": 0, "url": 1}) or {}
    if not url or mark.get("url") == url:
        return
    found = await lago.ok("GET", "/webhook_endpoints?per_page=100")
    have = next((e for e in found.get("webhook_endpoints") or [] if e.get("webhook_url") == url), None)
    body = {"webhook_endpoint": {"webhook_url": url, "signature_algo": "hmac", "name": "TradeAPP",
                                 "event_types": list(webhooks.INVOICE_EVENTS)}}
    if have is None:
        await lago.ok("POST", "/webhook_endpoints", body)
    elif have.get("signature_algo") != "hmac" or sorted(have.get("event_types") or []) != sorted(webhooks.INVOICE_EVENTS):
        await lago.ok("PUT", f"/webhook_endpoints/{have['lago_id']}", body)
    await db[STATE].update_one({"id": "webhook"}, {"$set": {"url": url, "at": now_utc()}}, upsert=True)


async def mark_paid(lago: Lago) -> None:
    now = now_utc()
    rows = await db[invoices.COLL].find({"lago_mark": {"$in": ["pending", "sending"]}}, {"_id": 0, "id": 1, "lago_mark": 1,
                                                                                         "lago_mark_until": 1}).to_list(200)
    for r in rows:
        claim = await db[invoices.COLL].update_one(
            {"id": r["id"], "$or": [{"lago_mark": "pending"}, {"lago_mark": "sending", "lago_mark_until": {"$lt": now}}]},
            {"$set": {"lago_mark": "sending", "lago_mark_until": (datetime.now(timezone.utc) + timedelta(seconds=LEASE_S)).isoformat()}})
        if not claim.modified_count:
            continue
        try:
            await lago.ok("PUT", f"/invoices/{r['id']}", {"invoice": {"payment_status": "succeeded"}})
            await db[invoices.COLL].update_one({"id": r["id"]}, {"$set": {"lago_mark": "done", "lago_mark_until": None}})
        except LagoRefused as e:
            await db[invoices.COLL].update_one({"id": r["id"]}, {"$set": {"lago_mark": "refused", "lago_mark_error": str(e)}})
            logger.warning("billing: Lago refused to mark invoice %s paid (%s)", r["id"], e)
        except LagoError:
            await db[invoices.COLL].update_one({"id": r["id"]}, {"$set": {"lago_mark": "pending"}})
            raise


async def fetch_incomplete(lago: Lago) -> None:
    """Invoices first seen in a payload without their period (a payment-status update ahead of invoice.created): read the
    whole invoice from Lago once and apply it. If even that has no period, the check runs without one rather than
    asking again on every pass."""
    for r in await db[invoices.COLL].find({"check": "incomplete"}, {"_id": 0, "id": 1}).to_list(50):
        try:
            full = (await lago.ok("GET", f"/invoices/{r['id']}")).get("invoice")
        except LagoRefused as e:
            if str(e) != "HTTP 404":  # a key or permission problem: stays incomplete, reported, tried again next pass
                raise
            logger.warning("billing: Lago has no invoice %s; checked without its period", r["id"])
            full = None
        await docstore.prepare(db, invoices.TABLES)
        async with docstore.transaction(db):
            if isinstance(full, dict):
                await invoices.apply("invoice.fetched", full)
            await db[invoices.COLL].update_one({"id": r["id"], "check": "incomplete"}, {"$set": {"check": "pending"}})


async def run_checks() -> None:
    for inv in await db[invoices.COLL].find({"check": "pending"}, {"_id": 0}).to_list(500):
        await invoices.check_missed(inv)


async def send_late(lago: Lago) -> None:
    while True:
        rows = await db[capture.CHARGES].find({"late.state": "pending"}, {"_id": 0, "id": 1, "item": 1, "payer": 1,
                                                                          "dealership_id": 1, "late": 1}).to_list(BATCH_MAX)
        if not rows:
            return
        at = datetime.now(timezone.utc)
        events = [{"transaction_id": f"{r['id']}:late", "code": r["item"], "external_subscription_id": clients.sub_id(r["payer"]),
                   "timestamp": round(at.timestamp(), 3), "properties": {"dealership_id": r.get("dealership_id")}} for r in rows]
        _, _, rejected = await lago.send_events(events)
        bad = {e["transaction_id"][:-len(":late")]: reason for e, reason in rejected}
        for r in rows:
            late = {**r["late"], "state": "refused", "reason": bad[r["id"]]} if r["id"] in bad \
                else {**r["late"], "state": "sent", "at": at.isoformat()}
            await db[capture.CHARGES].update_one({"_id": r["id"]}, {"$set": {"late": late}})
        if bad:
            await notices.to_owner("late-refused", sorted(bad)[0], "Charges that could not be carried to a next invoice",
                                   [f"{len(bad)} charge(s) missed by an invoice could not be billed on the next one "
                                    "(the client may no longer be billed). Invoice them by hand: " + ", ".join(sorted(bad)[:20])])


async def pending_lago() -> bool:
    return bool(await db[invoices.COLL].find_one({"$or": [{"check": {"$in": ["pending", "incomplete"]}},
                                                          {"lago_mark": {"$in": ["pending", "sending"]}}]},
                                                 {"_id": 0, "id": 1})
                or await db[capture.CHARGES].find_one({"late.state": "pending"}, {"_id": 1})
                or (config.seller() and await db[invoices.COLL].find_one(invoice_docs.TODO, {"_id": 0, "id": 1}))
                or (config.webhook_url() and (await db[STATE].find_one({"id": "webhook"}, {"_id": 0, "url": 1}) or {}).get("url")
                    != config.webhook_url()))


# ---------------------------------------------------------------- the daily steps

async def _step(key: str, fn) -> bool:
    """Run `fn` (its writes and notices) once for `key`, in one transaction."""
    await docstore.prepare(db, invoices.TABLES)
    async with docstore.transaction(db):
        if not await _claim(key):
            return False
        await fn()
    return True


async def daily(now: datetime | None = None) -> None:
    now = now or datetime.now(timezone.utc)
    today = today_sast(now)
    if now.astimezone(SAST).hour < DAILY_HOUR_UTC + 2:
        return
    fields = {"_id": 0, "id": 1, "payer": 1, "number": 1, "due_date": 1, "total_cents": 1, "vat_cents": 1, "paid_cents": 1}
    for inv in await db[invoices.COLL].find({"state": "open", "due_date": {"$lte": today}}, fields).to_list(5000):
        due = inv["due_date"]
        reminder = (datetime.fromisoformat(due) + timedelta(days=config.REMIND_AFTER_DUE_DAYS)).date().isoformat()
        if today >= invoices.hold_date(inv):
            await _step(f"dun:hold:{inv['id']}", lambda inv=inv: _suspend(inv))
        elif today >= reminder:
            await _step(f"dun:overdue:{inv['id']}", lambda inv=inv: _overdue(inv))
        else:
            await _step(f"dun:due:{inv['id']}", lambda inv=inv: notices.to_client("due", inv["payer"], inv, inv["id"]))
    await _step(f"dun:summary:{today}", lambda: _summary(now))


async def _overdue(inv: dict) -> None:
    await notices.to_client("overdue", inv["payer"], inv, inv["id"])
    await notices.to_owner("overdue", inv["id"], f"Invoice {inv['number']} is overdue ({inv['payer']})",
                           [f"{inv['payer']}: invoice {inv['number']} for {notices.rands(inv['total_cents'])} was due on "
                            f"{notices.sast(inv['due_date'])}. It goes on hold on {notices.sast(invoices.hold_date(inv))}."])


async def _suspend(inv: dict) -> None:
    if await suspension.hold(inv["payer"], "unpaid", inv["id"], "billing"):
        await notices.to_client("suspended", inv["payer"], inv, inv["id"])
        await notices.to_owner("suspended", inv["id"], f"Account on hold: {inv['payer']}",
                               [f"{inv['payer']} is on hold for invoice {inv['number']} "
                                f"({notices.rands(inv['total_cents'])}, due {notices.sast(inv['due_date'])})."])


async def _summary(now: datetime) -> None:
    """The owner's summary of the last day, sent only when there is something in it."""
    since = (now - timedelta(days=1)).isoformat()
    paid = await db[invoices.PAYMENTS].find({"at": {"$gte": since}}, {"_id": 0, "payer": 1, "amount_cents": 1}).to_list(500)
    paid_lago = await db[invoices.COLL].find({"paid_at": {"$gte": since}, "state": "paid"},
                                             {"_id": 0, "payer": 1, "number": 1}).to_list(500)
    late = await db[invoices.COLL].find({"state": "open", "due_date": {"$lt": today_sast(now)}},
                                        {"_id": 0, "payer": 1, "number": 1, "total_cents": 1, "paid_cents": 1}).to_list(500)
    held = await db[suspension.COLL].find({"active": True}, {"_id": 0, "id": 1, "since": 1}).to_list(500)
    if not (paid or paid_lago or late or held):
        return
    lines = [f"Payments recorded: {len(paid)} ({notices.rands(sum(p['amount_cents'] for p in paid))}). "
             f"Invoices paid in full: {len(paid_lago)}."]
    lines += [f"Overdue: {i['payer']}, invoice {i['number']}, "
              f"{notices.rands(i['total_cents'] - int(i.get('paid_cents') or 0))} due." for i in late[:50]]
    lines += [f"On hold: {h['id']} since {notices.sast(h['since'])}." for h in held[:50]]
    await notices.to_owner("summary", today_sast(now), f"TradeAPP billing summary, {notices.sast(today_sast(now))}", lines)


# ---------------------------------------------------------------- the loop

async def run_once() -> None:
    STATUS["last_pass_at"] = now_utc()
    if not await _lease():
        return
    try:
        await run_checks()
        STATUS["last_error"] = None
        try:
            await invoice_docs.build_missing()
        except Exception as e:  # noqa: BLE001 - storage down: the PDFs wait for the next pass; Lago's steps still run
            STATUS["last_error"] = f"invoice PDFs: {type(e).__name__}"
            logger.warning("billing jobs: invoice PDFs failed (%s); tried again later", type(e).__name__)
        async with Lago(config.api_url(), config.api_key()) as lago:
            for step in (fetch_incomplete, send_late, mark_paid, register_webhook):  # each on its own: one refused doesn't stop the rest
                try:
                    await step(lago)
                except LagoError as e:  # a status or a class, never a body (client.py); the next pass tries again
                    STATUS["last_error"] = f"{step.__name__}: LagoError: {e}"
                    logger.warning("billing jobs: %s failed (%s); tried again later", step.__name__, e)
        await daily()
    finally:
        await db[STATE].update_one({"_id": "dunning-lease", "holder": HOLDER}, {"$set": {"until": ""}})


async def next_wait() -> float:
    if await pending_lago():
        from core import economy
        return economy.interval(RETRY_S)
    now = time.time()
    day = 86400
    return max(60.0, (DAILY_HOUR_UTC * 3600 - now % day) % day or day)


def start(background: set) -> None:
    from core import job_loop
    invoices.WAKE["fn"] = wake
    job_loop.start(JOB, RETRY_S, run_once, background, logger, next_wait=next_wait, wake=_wake)
