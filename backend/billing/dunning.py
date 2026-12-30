"""The billing jobs loop (#872): what follows an invoice, off the request path. One server at a time (a lease).

Each pass:
1. registers TradeAPP's webhook endpoint in Lago, once per address (GET then POST or PUT /webhook_endpoints: Lago keeps
   one endpoint per URL, webhook_endpoint.rb:35, so a repeat is refused, never doubled);
2. fetches the whole invoice from Lago when a payment-status update came first and left it without its period (GET
   /invoices/:id), then runs the month-end check of each new invoice (invoices.check_missed) and sends the charges it found missing as new
   events dated now (`<key>:late`; Lago keeps one event per transaction_id, so a repeat is never billed twice);
3. tells Lago about invoices paid in TradeAPP (PUT /invoices/:id {payment_status: succeeded}, the unlicensed way), and
   about those owed again after a payment was reversed (#1615, the same call with "pending", after reading its copy), and
   asks it about an invoice it reported paid when that may only be the payment taken back (GET /invoices/:id);
4. issues managers' credit requests as Lago one-off invoices (#1479): POST /invoices with one fee on the "tradeapp_credits"
   add-on, VAT by tax code, the request id as purchase order number. Lago v1.57.0 has no licence check on either
   (Api::V1::InvoicesController#create, Invoices::CreateOneOffService, Fees::OneOffService, AddOnsController) and no
   idempotency key, so a retry after a lost answer first looks the request's invoice up by that number;
5. once a day, from 08:00 SAST: the reminder on the due date (the 7th), the reminder 7 days later (the 14th), the hold 14
   days after the due date (a group payer's hold covers all its dealerships), and the owner's summary when it has
   anything in it. Each step happens once per invoice (a claim row), so a pass that runs twice, or an admin's lift, is
   never undone by the next day's pass. A credit invoice has none of these: nothing was granted until it is paid.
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

from billing import capture, clients, config, credits, invoice_docs, invoices, notices, suspension, webhooks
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


def next_daily(now: datetime | None = None) -> str:
    """The SAST date of the next scheduled daily run: today's until 08:00, then tomorrow's."""
    at = (now or datetime.now(timezone.utc)).astimezone(SAST)
    return (at.date() + timedelta(days=at.hour >= DAILY_HOUR_UTC + 2)).isoformat()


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
    body = {"webhook_endpoint": {"webhook_url": url, "signature_algo": "hmac", "name": "TradeApp",
                                 "event_types": list(webhooks.INVOICE_EVENTS)}}
    if have is None:
        await lago.ok("POST", "/webhook_endpoints", body)
    elif have.get("signature_algo") != "hmac" or sorted(have.get("event_types") or []) != sorted(webhooks.INVOICE_EVENTS):
        await lago.ok("PUT", f"/webhook_endpoints/{have['lago_id']}", body)
    await db[STATE].update_one({"id": "webhook"}, {"$set": {"url": url, "at": now_utc()}}, upsert=True)


async def mark_paid(lago: Lago) -> None:
    """Tell Lago whether each changed invoice is paid now, or owed again after a reversal. The invoice can change while
    Lago answers, so only the claim this pass took is closed: a change made meanwhile stays pending."""
    now, unread = now_utc(), None
    rows = await db[invoices.COLL].find({"lago_mark": {"$in": ["pending", "sending"]}}, {"_id": 0, "id": 1, "lago_mark": 1,
                                                                                         "lago_mark_until": 1}).to_list(200)
    for r in rows:
        until = (datetime.now(timezone.utc) + timedelta(seconds=LEASE_S)).isoformat()
        inv = await db[invoices.COLL].find_one_and_update(
            {"id": r["id"], "$or": [{"lago_mark": "pending"}, {"lago_mark": "sending", "lago_mark_until": {"$lt": now}}]},
            {"$set": {"lago_mark": "sending", "lago_mark_until": until}},
            projection={"_id": 0, "id": 1, "state": 1, "number": 1, "payer": 1, "reversals": 1, "lago_unpaid_at": 1,
                        "lago_from": 1, "lago_rev": 1}, return_document=True)
        if not inv:
            continue
        mine = {"id": r["id"], "lago_mark": "sending", "lago_mark_until": until}
        try:
            if inv["state"] == "paid":
                await _tell_paid(lago, inv, mine)
            else:
                await _tell_unpaid(lago, inv, mine)
        except LagoError as e:
            await db[invoices.COLL].update_one(mine, {"$set": {"lago_mark": "pending"}})
            if not isinstance(e, LagoRefused):
                raise
            unread = e  # this invoice only: the others are still told, then it is reported
    if unread:
        raise unread


async def _put_status(lago: Lago, invoice_id: str, status: str) -> tuple[dict, str | None]:
    """(Lago's copy, None), or ({}, why) when it refused. Sent once: when the answer is lost Lago may have done it, and the
    invoice may have changed since, there or here. The client's own retry would write over that."""
    try:
        return (await lago.ok("PUT", f"/invoices/{invoice_id}", {"invoice": {"payment_status": status}},
                              attempts=1)).get("invoice") or {}, None
    except LagoRefused as e:
        logger.warning("billing: Lago refused to mark invoice %s %s (%s)", invoice_id, status, e)
        return {}, str(e)


async def _read(lago: Lago, invoice_id: str) -> dict:
    try:
        return (await lago.ok("GET", f"/invoices/{invoice_id}")).get("invoice") or {}
    except LagoRefused:
        return {}


async def _seen(invoice_id: str, copy: dict) -> str:
    """Lago's time on its copy. A webhook from before it is older now (invoices.apply)."""
    at = str(copy.get("updated_at") or "")
    if at:
        await db[invoices.COLL].update_one({"id": invoice_id, "lago_updated_at": {"$lt": at}}, {"$set": {"lago_updated_at": at}})
    return at


async def _tell_paid(lago: Lago, inv: dict, mine: dict) -> None:
    copy, refused = await _put_status(lago, inv["id"], "succeeded")
    if refused:
        copy = await _read(lago, inv["id"])
        if copy.get("payment_status") == "succeeded":
            refused = None  # it has it that way already
    await _seen(inv["id"], copy)
    await db[invoices.COLL].update_one(mine, {"$set": {"lago_mark": "refused", "lago_mark_error": refused} if refused
                                              else {"lago_mark": "done", "lago_mark_until": None}})


async def _tell_unpaid(lago: Lago, inv: dict, mine: dict) -> None:
    """A payment was reversed (#1615): Lago should show the invoice unpaid. Its copy is read first. Its time is kept
    (`lago_from`), so "unpaid" after it is known to be the reversal (invoices._settle). A webhook handled while Lago answered
    (`lago_rev` moved) may say more than the answer does, so then Lago is asked again.
    The reversal is sent once. `lago_from` is None until just before that, and "" when Lago's copy had no time, so any other
    value means it was sent, whatever became of the answer. From then on Lago is only read: "paid" there may be a new
    payment, which a second "unpaid" would take back."""
    copy, refused = await _read(lago, inv["id"]), None
    status, at = copy.get("payment_status"), str(copy.get("updated_at") or "")
    sent, told = inv.get("lago_from") is not None, bool(inv.get("lago_unpaid_at"))
    if status is None and (sent or told):
        raise LagoRefused("a reversed invoice could not be read")  # nothing is known: read again on the next pass
    problem = "Lago refused to show it as unpaid again: {}. TradeApp has it right. Change its payment status in Lago by hand."
    again = status == "succeeded" and told  # it was unpaid there since: this is a new payment
    if status == "succeeded" and sent and not told:
        refused, problem = "paid there, perhaps again", (
            "Lago still shows it paid, and TradeApp can't tell whether that is the reversed payment or a new one. If it is a "
            "new payment, record it in TradeApp. If not, change its payment status in Lago to pending by hand.")
    elif not again and status in (None, "succeeded"):
        if not (await db[invoices.COLL].update_one(mine, {"$set": {"lago_from": at}})).matched_count:
            return
        put, refused = await _put_status(lago, inv["id"], "pending")
        copy = copy if refused else put
    at = await _seen(inv["id"], copy)
    sets = {"lago_mark": "refused", "lago_mark_error": refused} if refused else \
        {"lago_mark": "verify"} if again else {"lago_mark": "done", "lago_mark_until": None, "lago_unpaid_at": at or "unknown"}
    await docstore.prepare(db, invoices.TABLES)
    async with docstore.transaction(db):
        await invoices.lock(inv["id"])  # the lock a webhook takes: it is either counted in lago_rev here, or sees this result
        ours = (await db[invoices.COLL].update_one({**mine, "lago_rev": inv.get("lago_rev")}, {"$set": sets})).matched_count
        if not ours:
            await db[invoices.COLL].update_one(mine, {"$set": {**sets, "lago_mark": "pending" if refused else "verify"}})
        elif refused:  # not when it was paid again while Lago answered
            await notices.to_owner("unpaid-refused", invoices.ref(inv), f"Correct invoice {inv.get('number')} in Lago", [
                f"A payment on invoice {inv.get('number')} ({inv['payer']}) was reversed, but " + problem.format(refused)])


async def verify(lago: Lago) -> None:
    """Invoices reopened here that Lago then reported paid or unpaid in a way that settles nothing (invoices._settle): what
    Lago has now does, unless a webhook arrived while it answered. Then it is asked again on the next pass."""
    for r in await db[invoices.COLL].find({"lago_mark": "verify"}, {"_id": 0, "id": 1, "lago_rev": 1}).to_list(50):
        full = (await lago.ok("GET", f"/invoices/{r['id']}")).get("invoice")
        await docstore.prepare(db, invoices.TABLES)
        async with docstore.transaction(db):
            await invoices.apply("invoice.fetched", full, asked=int(r.get("lago_rev") or 0))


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
    for inv in await db[invoices.COLL].find({"check": "pending"}, {"_id": 0, "id": 1}).to_list(500):
        await invoices.check_missed(inv["id"])


async def send_late(lago: Lago) -> None:
    """The charges an invoice missed (invoices.check_missed), and those of a client stopped before Lago knew it
    (sync._never_sent), as new events dated now, for the next invoice. Lago takes an
    event for a subscription that has ended without a word and never bills it, so a charge whose payer it no longer runs
    is not sent: the owner is told to invoice it by hand. A payer that is started but not set up yet waits for the sync."""
    rows = await db[capture.CHARGES].find({"late.state": "pending"}, {"_id": 0, "id": 1, "item": 1, "payer": 1, "status": 1,
                                                                      "dealership_id": 1, "late": 1}).to_list(5000)
    if not rows:
        return
    running = await clients.running()
    ended = {p for p in {r["payer"] for r in rows} - running if not await clients.billed_by(p)}
    bad = {r["id"]: "the client is no longer billed" for r in rows if r["payer"] in ended}
    await _late_done([r for r in rows if r["payer"] in ended], bad, None)
    send = [r for r in rows if r["payer"] in running]
    try:
        for i in range(0, len(send), BATCH_MAX):
            batch, at = send[i:i + BATCH_MAX], datetime.now(timezone.utc)
            _, _, rejected = await lago.send_events([
                {"transaction_id": f"{r['id']}:late", "code": r["item"], "external_subscription_id": clients.sub_id(r["payer"]),
                 "timestamp": round(at.timestamp(), 3), "properties": {"dealership_id": r.get("dealership_id")}} for r in batch])
            bad.update({e["transaction_id"][:-len(":late")]: reason for e, reason in rejected})
            await _late_done(batch, bad, at.isoformat())
    finally:  # also when a later batch gets no answer
        if bad:
            await notices.to_owner("late-refused", sorted(bad)[0], "Charges that could not be carried to a next invoice",
                                   [f"{len(bad)} charge(s) that no invoice has could not be billed on a next one "
                                    "(the client may no longer be billed). Invoice them by hand, then say so under Billing, "
                                    "Balances: " + ", ".join(sorted(bad)[:20])])


async def _late_done(rows: list[dict], bad: dict, at: str | None) -> None:
    """Keep what became of each: sent, so billed on the next invoice, or refused with the reason (`bad`)."""
    for r in rows:
        if r["id"] in bad:
            sets = {"late": {**r["late"], "state": "refused", "reason": bad[r["id"]]},
                    **({} if r["status"] == "sent" else {"status": "rejected"})}
        else:
            sets = {"late": {**r["late"], "state": "sent", "at": at}, "status": "sent"}
        await db[capture.CHARGES].update_one({"_id": r["id"]}, {"$set": sets})


async def _credit_invoice(lago: Lago, r: dict) -> dict | None:
    """The Lago one-off invoice for a credit request: found by its purchase order number (the request id) when an
    earlier attempt may have created it, else created. None while Lago doesn't know the payer yet."""
    if r.get("lago_id"):
        return (await lago.ok("GET", f"/invoices/{r['lago_id']}")).get("invoice")
    if r.get("attempted_at"):  # an earlier answer may have been lost: never invoice twice
        # ponytail: the payer's 50 newest invoices; a request older than that would need paging (none expected)
        found = await lago.ok("GET", f"/invoices?external_customer_id={r['payer']}&per_page=50")
        hit = next((i for i in found.get("invoices") or [] if i.get("purchase_order_number") == r["id"]), None)
        if hit:
            return (await lago.ok("GET", f"/invoices/{hit['lago_id']}")).get("invoice")
    if await lago.find(f"/add_ons/{credits.ADDON}", "add_on") is None:
        try:
            await lago.ok("POST", "/add_ons", {"add_on": {
                "name": credits.ADDON_NAME, "invoice_display_name": credits.ADDON_NAME, "code": credits.ADDON,
                "amount_cents": 1,  # Lago refuses 0 (422). Never charged: every credit invoice gives its bundle's price
                "amount_currency": config.CURRENCY, "tax_codes": [config.TAX_CODE],
                "description": "Prepaid credits for reports and the Trust Report fee."}})
        except LagoRefused:  # a retried create whose first answer was lost: the code is taken, by us
            if await lago.find(f"/add_ons/{credits.ADDON}", "add_on") is None:
                raise
    if not (await db[credits.REQUESTS].update_one({"id": r["id"], "state": {"$in": list(credits.WAITING)}},
                                                  {"$set": {"attempted_at": now_utc()}})).matched_count:
        return None  # an admin has just cancelled it (credits.cancel)
    # Once only: Lago has no idempotency key here, so a lost answer is settled by the lookup above on the next pass.
    return (await lago.ok("POST", "/invoices", {"invoice": {
        "external_customer_id": r["payer"], "currency": config.CURRENCY, "purchase_order_number": r["id"],
        "fees": [{"add_on_code": credits.ADDON, "units": 1, "unit_amount_cents": r["price_cents"],
                  "invoice_display_name": f"{r['name']}: {r['credits']} credits"[:120], "tax_codes": [config.TAX_CODE]}]}},
                          attempts=1)).get("invoice")


def _mismatch(r: dict, inv: dict) -> str | None:
    """What of Lago's invoice isn't what the request asked for (its order number, payer, currency and the bundle's one
    fee), or None. Checked before anything is linked: a bundle's credits are only ever added for the bundle's price."""
    fees = inv.get("fees") or []
    fee = fees[0] if len(fees) == 1 else {}
    checks = {
        "order number": inv.get("purchase_order_number") == r["id"],
        "client": (inv.get("customer") or {}).get("external_id") == r["payer"],
        "type": inv.get("invoice_type") == "one_off",
        "currency": inv.get("currency") == config.CURRENCY,
        "item": (fee.get("item") or {}).get("code") == credits.ADDON,
        "units": float(fee.get("units") or 0) == 1,
        "amount": fee.get("amount_cents") == inv.get("fees_amount_cents") == r["price_cents"],
    }
    return ", ".join(k for k, ok in checks.items() if not ok) or None


async def _link(r: dict, inv: dict) -> None:
    """Keep the finalised invoice and tie the request to it, in one transaction. The payment may already be there (its
    webhook, or an admin's record, came while Lago's first answer was lost): then the credits are added here. The ledger
    key is the invoice's, so whichever order they come in, and however often, they are added once."""
    iid = str(inv["lago_id"])
    if wrong := _mismatch(r, inv):
        raise LagoRefused(f"invoice {inv.get('number') or iid} does not match the request ({wrong})")
    await docstore.prepare(db, invoices.TABLES)
    async with docstore.transaction(db):
        await invoices.lock(iid)
        await invoices.apply("invoice.one_off_created", inv)
        kept = await db[invoices.COLL].find_one({"id": iid}, {"_id": 0, "id": 1, "payer": 1, "state": 1, "credit_request": 1,
                                                                  "paid_by": 1})
        if not kept or kept["payer"] != r["payer"] or kept.get("credit_request") not in (None, r["id"]):
            raise LagoRefused("the invoice does not match the request")
        taken = await db[credits.REQUESTS].update_one({"id": r["id"], "state": {"$in": list(credits.WAITING)}},
                                                      {"$set": {"state": "invoiced", "lago_id": iid, "invoice_id": iid}})
        if not taken.matched_count:
            return  # linked by an earlier pass
        tie = {"credit_request": r["id"], "credits": r["credits"]}
        await db[invoices.COLL].update_one({"id": iid}, {"$set": tie})
        if kept["state"] == "paid":
            await credits.purchased({**kept, **tie}, kept.get("paid_by") or "lago")


async def issue_credit_invoices(lago: Lago) -> None:
    """Managers' credit requests (#1479) become Lago one-off invoices, so they are numbered in the same series as every
    other invoice. Kept, drawn, sealed and emailed like the others (invoices.apply, invoice_docs). Runs under the jobs
    loop's lease, so one server at a time; a request whose payer Lago doesn't know yet waits for the sync. Each pass
    takes the 20 that have waited longest since their last try, so requests that can't go ahead never hold up the rest."""
    for r in await db[credits.REQUESTS].find({"state": {"$in": list(credits.WAITING)}}, {"_id": 0}) \
            .sort([("tried_at", 1), ("at", 1)]).to_list(20):
        await db[credits.REQUESTS].update_one({"id": r["id"]}, {"$set": {"tried_at": now_utc()}})
        if not await db[clients.COLL].find_one({"synced": r["payer"]}, {"_id": 0, "id": 1}):
            continue
        try:
            inv = await _credit_invoice(lago, r)
            final = isinstance(inv, dict) and bool(inv.get("lago_id")) and inv.get("status") == "finalized"
            if final:
                await _link(r, inv)
        except LagoRefused as e:
            if not (await db[credits.REQUESTS].update_one({"id": r["id"], "state": {"$in": list(credits.WAITING)}},
                                                          {"$set": {"state": "refused", "error": str(e)}})).matched_count:
                continue  # an admin cancelled it meanwhile (credits.cancel): nothing is left to handle
            await notices.to_owner("credit-refused", r["id"], f"A credit invoice could not be issued ({r['payer']})",
                                   [f"The credit invoice for {r['payer']} ({r['name']}, {r['credits']} credits, "
                                    f"{notices.rands(r['price_cents'])} excluding VAT) was refused or is wrong: {e}. No "
                                    "credits were added. If Lago has an invoice for it, check that one first (void it if "
                                    "it is wrong), then issue it by hand or ask the manager to request it again."])
            continue
        if not final and isinstance(inv, dict) and inv.get("lago_id"):  # not final yet: read again next pass
            await db[credits.REQUESTS].update_one({"id": r["id"]}, {"$set": {"state": "issuing", "lago_id": str(inv["lago_id"])}})


async def _credit_invoice_due() -> bool:
    """A credit request that can go to Lago now. One whose payer Lago doesn't know yet waits for the sync, which wakes the
    loop once it has set that payer up (sync._provision), so it never wakes the database every RETRY_S meanwhile."""
    asked = await db[credits.REQUESTS].find({"state": {"$in": list(credits.WAITING)}}, {"_id": 0, "payer": 1}).to_list(1000)
    return bool(asked and await db[clients.COLL].find_one({"synced": {"$in": sorted({r["payer"] for r in asked})}},
                                                          {"_id": 0, "id": 1}))


async def pending_lago() -> bool:
    return bool(await db[invoices.COLL].find_one({"$or": [{"check": {"$in": ["pending", "incomplete"]}},
                                                          {"lago_mark": {"$in": ["pending", "sending", "verify"]}}]},
                                                 {"_id": 0, "id": 1})
                or await _credit_invoice_due()
                or await db[capture.CHARGES].find_one({"late.state": "pending", "payer": {"$in": sorted(await clients.running())}},
                                                      {"_id": 1})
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
    for row in await db[invoices.COLL].find({"state": "open", "due_date": {"$lte": today}, **invoices.NOT_CREDITS},
                                            {"_id": 0, "id": 1}).to_list(None):
        await _dun(row["id"], today)
    await _step(f"dun:summary:{today}", lambda: _summary(now))


async def _dun(invoice_id: str, today: str) -> None:
    """One invoice's reminder or hold, once each. The list above is old by the time its turn comes: a payment or a void
    may have settled the invoice since, and nothing would lift a hold put on after that. So it is read again under the
    locks a settlement takes, in the same order (invoice, then payer: invoices._release), and only what it needs now is
    done (#1499)."""
    await docstore.prepare(db, invoices.TABLES)
    async with docstore.transaction(db):
        await invoices.lock(invoice_id)
        inv = await db[invoices.COLL].find_one({"id": invoice_id, "state": "open", "due_date": {"$lte": today}, **invoices.NOT_CREDITS},
                                               {"_id": 0, "id": 1, "payer": 1, "number": 1, "due_date": 1, "total_cents": 1,
                                                "vat_cents": 1, "paid_cents": 1, "reversals": 1, "chase_from": 1})
        if not inv or (inv.get("chase_from") or "") > today:  # reopened since the last scheduled run (invoices.reverse_payment)
            return
        reminder = (datetime.fromisoformat(inv["due_date"]) + timedelta(days=config.REMIND_AFTER_DUE_DAYS)).date().isoformat()
        if today >= invoices.hold_date(inv):
            await invoices.lock_payer(inv["payer"])
            if await _claim(f"dun:hold:{invoice_id}"):
                await _suspend(inv)
        elif today >= reminder:
            if await _claim(f"dun:overdue:{invoice_id}"):
                await _overdue(inv)
        elif await _claim(f"dun:due:{invoice_id}"):
            await notices.to_client("due", inv["payer"], inv, invoice_id)


async def _overdue(inv: dict) -> None:
    await notices.to_client("overdue", inv["payer"], inv, inv["id"])
    await notices.to_owner("overdue", inv["id"], f"Invoice {inv['number']} is overdue ({inv['payer']})",
                           [f"{inv['payer']}: invoice {inv['number']} for {notices.rands(inv['total_cents'])} was due on "
                            f"{notices.sast(inv['due_date'])}.{notices.part_paid(inv)} It goes on hold on {notices.sast(invoices.hold_date(inv))}."])


async def _suspend(inv: dict) -> None:
    if await suspension.hold(inv["payer"], "unpaid", inv["id"], "billing"):
        await notices.to_client("suspended", inv["payer"], inv, invoices.ref(inv))
        await notices.to_owner("suspended", invoices.ref(inv), f"Account on hold: {inv['payer']}",
                               [f"{inv['payer']} is on hold for invoice {inv['number']} "
                                f"({notices.rands(inv['total_cents'])}, due {notices.sast(inv['due_date'])})."
                                f"{notices.part_paid(inv)}"])


async def _summary(now: datetime) -> None:
    """The owner's summary of the last day, sent only when there is something in it."""
    since = (now - timedelta(days=1)).isoformat()
    paid = await db[invoices.PAYMENTS].find({"at": {"$gte": since}}, {"_id": 0, "payer": 1, "amount_cents": 1}).to_list(None)
    paid_lago = await db[invoices.COLL].find({"paid_at": {"$gte": since}, "state": "paid"},
                                             {"_id": 0, "payer": 1, "number": 1}).to_list(None)
    late = await db[invoices.COLL].find({"state": "open", "due_date": {"$lt": today_sast(now)}, **invoices.NOT_CREDITS},
                                        {"_id": 0, "payer": 1, "number": 1, "total_cents": 1, "paid_cents": 1}).to_list(None)
    held = await db[suspension.COLL].find({"active": True}, {"_id": 0, "id": 1, "since": 1}).to_list(None)
    if not (paid or paid_lago or late or held):
        return
    lines = [f"Payments recorded: {len(paid)} ({notices.rands(sum(p['amount_cents'] for p in paid))}). "
             f"Invoices paid in full: {len(paid_lago)}."]
    lines += [f"Overdue: {i['payer']}, invoice {i['number']}, "
              f"{notices.rands(i['total_cents'] - int(i.get('paid_cents') or 0))} due." for i in late[:50]]
    lines += [f"On hold: {h['id']} since {notices.sast(h['since'])}." for h in held[:50]]
    await notices.to_owner("summary", today_sast(now), f"TradeApp billing summary, {notices.sast(today_sast(now))}", lines)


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
            for step in (issue_credit_invoices, fetch_incomplete, send_late, mark_paid, verify, register_webhook):  # each on its own: one refused doesn't stop the rest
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
