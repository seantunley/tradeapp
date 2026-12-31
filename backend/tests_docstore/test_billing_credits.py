"""Prepaid credits (#1479): credits pay first, only in whole, in the charge's own transaction, never below zero and never
sent to Lago; a manager's request becomes one Lago one-off invoice (once, even after a lost answer), which has no
reminders or holds, and its credits are added once when it is paid; admin bundles and adjustments; who may see what.
Lago is faked at the HTTP layer; nothing leaves the machine."""
import asyncio
import contextlib
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest

import docstore
import governance
from billing import capture, clients, credits, dunning, invoice_docs, invoices, items, suspension, sync
from billing import balances  # noqa: F401 (loaded now, so a test never leaves its own database in it)
from billing import client as lago_client
from test_api_core import URL, auth
from test_billing_core import bill
from test_billing_invoice_docs import SELLER
from test_billing_payments import Lago, open_invoice, outbox, with_app

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
UA = {"id": "ua"}


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    items.forget()
    clients.forget()
    suspension.forget()
    capture.WAKE["fn"] = None
    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)
    yield
    items.forget()
    clients.forget()


class CreditLago(Lago):
    """The payments fake plus add-ons and one-off invoices (POST /invoices, GET /invoices?external_customer_id=). With
    `lose_answer` set, the next one-off invoice is created but its answer never arrives."""

    def __init__(self):
        super().__init__()
        self.add_ons, self.lose_answer = {}, False

    def handler(self, request):
        path, m = request.url.path.removeprefix("/api/v1"), request.method
        body = json.loads(request.content or b"{}")
        if path.startswith("/add_ons"):
            self.calls.append((m, path, body))
            if m == "GET":
                found = self.add_ons.get(path.removeprefix("/add_ons/"))
                return httpx.Response(200, json={"add_on": found}) if found else httpx.Response(404, json={})
            if body["add_on"]["amount_cents"] <= 0:  # as the real Lago answers (found on development, 23 Dec 2026)
                return httpx.Response(422, json={"error_details": {"amount_cents": ["value_is_out_of_range"]}})
            self.add_ons[body["add_on"]["code"]] = body["add_on"]
            return httpx.Response(200, json={"add_on": body["add_on"]})
        if path == "/invoices":
            self.calls.append((m, path, body))
            if m == "GET":
                payer = request.url.params.get("external_customer_id")
                return httpx.Response(200, json={"invoices": [i for i in self.invoices.values()
                                                              if i["customer"]["external_id"] == payer]})
            inv = self._one_off(body["invoice"])
            self.invoices[inv["lago_id"]] = inv
            if self.lose_answer:
                self.lose_answer = False
                raise httpx.ReadTimeout("the answer was lost")
            return httpx.Response(200, json={"invoice": inv})
        return super().handler(request)

    def _one_off(self, b):
        fee = b["fees"][0]
        net = fee["unit_amount_cents"] * fee["units"]
        vat = round(net * 0.15)
        n = len(self.invoices) + 1
        return {"lago_id": f"oo-{n}", "number": f"TRA-{n:04d}", "purchase_order_number": b["purchase_order_number"],
                "issuing_date": datetime.now(timezone.utc).date().isoformat(), "invoice_type": "one_off",
                "status": "finalized", "payment_status": "pending", "currency": b["currency"], "fees_amount_cents": net,
                "taxes_amount_cents": vat, "total_amount_cents": net + vat, "updated_at": "2026-12-23T08:00:00Z",
                "customer": {"external_id": b["external_customer_id"]}, "billing_periods": [],
                "fees": [{"item": {"type": "add_on", "code": fee["add_on_code"], "name": "TradeApp credits",
                                   "invoice_display_name": fee["invoice_display_name"]},
                          "units": "1.0", "amount_cents": net, "taxes_amount_cents": vat}],
                "tax_codes": fee["tax_codes"]}


async def priced(db, **credit_prices):
    """Items on, each with a credit price."""
    for code, n in credit_prices.items():
        await db.billing_items.update_one({"id": code}, {"$set": {"enabled": True, "credit_price": n}}, upsert=True)
    items.forget()


async def seed(db, payer, n, key="seed"):
    await docstore.prepare(db, credits.TABLES)
    return await credits.add(payer, n, f"adjust:{key}", "adjust", "admin", reason="test")


async def rows(db, coll):
    return {r["id"]: r for r in await db[coll].find({}, {"_id": 0}).to_list(None)}


def _z(t: datetime) -> str:
    return t.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


# ---------------------------------------------------------------- capture

def test_credits_pay_first_only_in_whole_and_never_reach_lago_or_the_invoice(monkeypatch):
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db)
        await priced(db, vin_report=2, trust_report=0, finance_history=1)
        await seed(db, "dlr-DA", 3)
        out = {"paid": [await capture.record("report:a", "vin_report", "DA", UA),   # 3 -> 1
                        await capture.record("report:b", "vin_report", "DA", UA),   # 1 < 2: rands
                        await capture.record("trust:s1", "trust_report", "DA", UA),  # credit price 0: rands
                        await capture.record("finance:s1", "finance_history", "DA", UA),  # 1 -> 0
                        await capture.record("report:a", "vin_report", "DA", UA)]}  # a repeat: nothing
        out["balance"] = await credits.balance("dlr-DA")
        async with fake.lago() as lago:
            await sync.run_pass(lago)
        out["charges"], out["ledger"] = await rows(db, capture.CHARGES), await rows(db, credits.LEDGER)
        now = datetime.now(timezone.utc)
        inv = {"id": "inv-m", "number": "T-1", "payer": "dlr-DA", "type": "subscription", "state": "open", "check": "pending",
               "period_from": _z(now - timedelta(hours=1)), "period_to": _z(now + timedelta(hours=1)),
               "lines": [{"type": "charge", "code": "vin_report", "units": 1}, {"type": "charge", "code": "trust_report", "units": 1}]}
        await db.billing_invoices.insert_one(inv)
        out["missed"] = await invoices.check_missed("inv-m")
        out["check"] = (await db.billing_invoices.find_one({"id": "inv-m"}))["check"]
        return out

    out = with_app(monkeypatch, scenario)
    assert out["paid"] == [True, True, True, True, False] and out["balance"] == 0
    ch = out["charges"]
    assert {k: (r["status"], r.get("paid_with"), r.get("credits")) for k, r in ch.items()} == {
        "report:a": ("credits", "credits", 2), "report:b": ("sent", None, None), "trust:s1": ("sent", None, None),
        "finance:s1": ("credits", "credits", 1)}
    assert sorted(fake.events) == ["report:b", "trust:s1"]  # credit-paid charges never reach Lago
    assert {k: (r["kind"], r["delta"], r["balance"]) for k, r in out["ledger"].items()} == {
        "adjust:seed": ("adjust", 3, 3), "use:report:a": ("use", -2, 1), "use:finance:s1": ("use", -1, 0)}
    assert out["ledger"]["use:report:a"]["ref"] == "report:a" and out["ledger"]["use:report:a"]["by"] == "ua"
    assert (out["missed"], out["check"]) == ({}, "done")  # the invoice rightly lacks what credits paid


def test_charges_at_once_never_overspend_and_a_failed_action_keeps_the_credits(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db)
        await priced(db, vin_report=2)
        await seed(db, "dlr-DA", 3)
        got = await asyncio.gather(*[capture.record(f"report:c{i}", "vin_report", "DA", UA) for i in range(4)])
        after = await credits.balance("dlr-DA")
        await seed(db, "dlr-DA", 1, "top-up")  # back to 2
        await docstore.prepare(db, capture.tables())
        try:
            async with capture.atomic():
                assert await capture.record("report:x", "vin_report", "DA", UA)
                raise RuntimeError("the delivery failed after its charge was written")
        except RuntimeError:
            pass
        return got, after, await credits.balance("dlr-DA"), await rows(db, capture.CHARGES), await rows(db, credits.LEDGER)

    got, after, balance, charges, ledger = with_app(monkeypatch, scenario)
    assert got == [True] * 4 and after == 1  # one paid with credits, three in rands; never below zero
    assert sorted(r["status"] for k, r in charges.items() if k.startswith("report:c")) == ["credits", "pending", "pending", "pending"]
    assert "report:x" not in charges and "use:report:x" not in ledger and balance == 2  # rolled back with the action
    assert [r["delta"] for r in ledger.values() if r["kind"] == "use"] == [-2]


# ---------------------------------------------------------------- buying credits

def test_a_manager_buys_a_bundle_by_invoice_and_gets_the_credits_once_it_is_paid(monkeypatch):
    fake = CreditLago()

    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        admin, a = auth(tokens["admin"]), auth(tokens["a"])
        put = lambda body: api.put("/api/admin/billing/credits/bundles", headers=admin, json=body)  # noqa: E731
        out = {"bad": [(await put({"bundles": [b]})).status_code for b in (
            {"name": "Free", "credits": 1, "price_cents": 0}, {"name": "None", "credits": 0, "price_cents": 100},
            {"name": "  ", "credits": 1, "price_cents": 100})]}
        saved = (await put({"bundles": [{"name": "Starter", "credits": 10, "price_cents": 45000},
                                        {"name": "Old", "credits": 5, "price_cents": 30000, "enabled": False}]})).json()["bundles"]
        starter, old = saved[0]["id"], saved[1]["id"]
        out["not manager"] = (await api.get("/api/billing/credits", headers=a)).status_code
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        out["view"] = (await api.get("/api/billing/credits", headers=a)).json()
        out["old"] = (await api.post("/api/billing/credits/requests", headers=a, json={"bundle_id": old})).status_code
        asked = (await api.post("/api/billing/credits/requests", headers=a, json={"bundle_id": starter})).json()["request"]
        out["asked"] = asked
        async with fake.lago() as lago:
            await dunning.issue_credit_invoices(lago)
            await dunning.issue_credit_invoices(lago)  # nothing left to issue
        monkeypatch.setenv("BILLING_SELLER", json.dumps(SELLER))
        out["drawn"] = await invoice_docs.build_missing()  # drawn and sealed like every other invoice
        inv = await db.billing_invoices.find_one({"credit_request": asked["id"]}, {"_id": 0})
        out["inv"] = inv
        out["listed"] = (await api.get("/api/billing/invoices", headers=a)).json()["invoices"]
        # Long past its due date and still unpaid: no reminder, no hold, not on the overdue list.
        await dunning.daily(datetime(2027, 6, 1, 8, tzinfo=timezone.utc))
        out["held"] = await suspension.on_hold("DA")
        out["overdue"] = (await api.get("/api/admin/billing/overdue", headers=admin)).json()["invoices"]
        out["mail before"] = [r["id"] for r in await outbox(db) if ":due:" in r["id"] or ":overdue:" in r["id"]
                              or ":suspended:" in r["id"]]
        out["balance before"] = (await api.get("/api/billing/credits", headers=a)).json()["balance"]
        paid = await api.post(f"/api/admin/billing/invoices/{inv['id']}/payments", headers=admin,
                              json={"amount_cents": inv["total_cents"], "paid_on": dunning.today_sast(), "reference": "EFT 9"})
        out["paid"] = paid.status_code
        # Lago reports the same invoice paid afterwards (it was marked paid there): no second grant.
        await docstore.prepare(db, invoices.TABLES)
        async with docstore.transaction(db):
            await invoices.apply("invoice.payment_status_updated", {**fake.invoices[inv["id"]], "payment_status": "succeeded",
                                                                    "updated_at": "2026-12-24T08:00:00Z"})
        out["after"] = (await api.get("/api/billing/credits", headers=a)).json()
        out["request"] = await db[credits.REQUESTS].find_one({"id": asked["id"]}, {"_id": 0, "state": 1, "invoice_id": 1})
        out["admin"] = (await api.get("/api/admin/billing/credits", headers=admin)).json()
        return out

    out = with_app(monkeypatch, scenario)
    assert out["bad"] == [422, 422, 400] and out["not manager"] == 403
    assert out["view"]["available"] is True and out["view"]["balance"] == 0
    assert [(b["name"], b["credits"], b["price_cents"]) for b in out["view"]["bundles"]] == [("Starter", 10, 45000)]  # on only
    assert out["old"] == 404 and out["asked"]["state"] == "requested" and out["asked"]["credits"] == 10
    # One Lago one-off invoice on the credits add-on, with VAT, numbered by Lago like every other invoice.
    posts = [b for m, p, b in fake.calls if (m, p) == ("POST", "/invoices")]
    assert len(posts) == 1 and posts[0]["invoice"]["purchase_order_number"] == out["asked"]["id"]
    assert posts[0]["invoice"]["fees"] == [{"add_on_code": "tradeapp_credits", "units": 1, "unit_amount_cents": 45000,
                                            "invoice_display_name": "Starter: 10 credits", "tax_codes": ["vat_za"]}]
    assert list(fake.add_ons) == ["tradeapp_credits"]
    inv = out["inv"]
    assert (inv["number"], inv["type"], inv["total_cents"], inv["vat_cents"], inv["state"], inv["credits"]) == (
        "TRA-0001", "one_off", 51750, 6750, "open", 10)
    assert out["drawn"] == 1 and "pdf_at" in inv and not inv.get("pdf_error")
    assert [(i["number"], i["credits"]) for i in out["listed"]] == [("TRA-0001", 10)]
    assert out["held"] is False and out["overdue"] == [] and out["mail before"] == [] and out["balance before"] == 0
    assert out["paid"] == 200 and out["after"]["balance"] == 10
    assert [(h["kind"], h["delta"], h["balance"]) for h in out["after"]["history"]] == [("purchase", 10, 10)]
    assert out["after"]["requests"] == [] and out["request"] == {"state": "paid", "invoice_id": inv["id"]}
    assert out["admin"]["balances"][0]["payer"] == "dlr-DA" and out["admin"]["balances"][0]["balance"] == 10


def test_the_same_ask_sent_again_is_one_request_and_one_invoice(monkeypatch):
    fake = CreditLago()

    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        admin, a = auth(tokens["admin"]), auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        big, small = [b["id"] for b in (await api.put("/api/admin/billing/credits/bundles", headers=admin, json={"bundles": [
            {"name": "Big", "credits": 100, "price_cents": 400000}, {"name": "Small", "credits": 1, "price_cents": 5000}]})).json()["bundles"]]
        ask = lambda bundle, **h: api.post("/api/billing/credits/requests", headers={**a, **h}, json={"bundle_id": bundle})  # noqa: E731
        key = {"Idempotency-Key": "attempt-0001"}
        first = [r.json()["request"]["id"] for r in await asyncio.gather(*(ask(big, **key) for _ in range(4)))]
        async with fake.lago() as lago:
            await dunning.issue_credit_invoices(lago)
        again = (await ask(big, **key)).json()["request"]["id"]  # after its invoice was issued too
        async with fake.lago() as lago:
            await dunning.issue_credit_invoices(lago)
        issued = len([1 for m, p, _ in fake.calls if (m, p) == ("POST", "/invoices")])
        other = (await ask(small, **key)).json()["request"]["id"]  # another bundle is another ask, even with that key
        plain = (await ask(small)).json()["request"]["id"]  # an older app sends no key
        full, repeated = await ask(small), await ask(big, **key)  # at the limit: a new ask is refused, a repeat is not
        return first, again, issued, other, plain, full.status_code, repeated.status_code, await db[credits.REQUESTS].count_documents({})

    first, again, issued, other, plain, full, repeated, n = with_app(monkeypatch, scenario)
    assert len({*first, again}) == 1 and issued == 1
    assert len({again, other, plain}) == 3 and n == 3 and (full, repeated) == (409, 200)


def test_a_lost_answer_never_invoices_twice_and_lago_marking_it_paid_adds_the_credits(monkeypatch):
    fake = CreditLago()

    async def scenario(api, tokens, db):
        await bill(db)
        await bill(db, "dlr-DB", synced=[])  # started, but the sync hasn't set it up in Lago yet
        bundle = {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 45000}
        await docstore.prepare(db, credits.TABLES)
        mine = await credits.request("dlr-DA", bundle, "ua")
        waits = await credits.request("dlr-DB", bundle, "ub")
        fake.lose_answer = True
        async with fake.lago() as lago:
            try:
                await dunning.issue_credit_invoices(lago)
            except lago_client.LagoError:
                pass
            await dunning.issue_credit_invoices(lago)  # finds the invoice the lost answer made, by its order number
        inv = await db.billing_invoices.find_one({"credit_request": mine["id"]}, {"_id": 0, "id": 1})
        await docstore.prepare(db, invoices.TABLES)
        for _ in range(2):  # Lago marks it paid, and says so twice
            async with docstore.transaction(db):
                await invoices.apply("invoice.payment_status_updated", {**fake.invoices[inv["id"]], "payment_status": "succeeded",
                                                                        "updated_at": "2026-12-24T08:00:00Z"})
        await dunning.run_checks()  # what the loop does first with a new invoice
        pending = [await dunning.pending_lago()]
        await db.billing_clients.update_one({"id": "dlr-DB"}, {"$set": {"synced": ["dlr-DB"]}})  # the sync set it up
        pending.append(await dunning.pending_lago())
        return (fake, await rows(db, credits.REQUESTS), mine, waits, await credits.balance("dlr-DA"),
                await rows(db, credits.LEDGER), pending)

    fake, reqs, mine, waits, balance, ledger, pending = with_app(monkeypatch, scenario)
    assert [p for m, p, _ in fake.calls if (m, p) == ("POST", "/invoices")] == ["/invoices"]  # created once
    assert len(fake.invoices) == 1 and reqs[mine["id"]]["state"] == "paid"
    # The other waits for the sync without waking the loop every RETRY_S; once Lago knows its payer it is due.
    assert reqs[waits["id"]]["state"] == "requested" and pending == [False, True]
    assert balance == 10 and [k for k, r in ledger.items() if r["kind"] == "purchase"] == [f"purchase:{reqs[mine['id']]['invoice_id']}"]


def test_an_unpaid_credit_invoice_is_owed_but_not_overdue_in_balances(monkeypatch):
    async def scenario(api, tokens, db):
        await open_invoice(db, "bundle", due="2026-12-08", total=2000, credit_request="cr-1", credits=10)
        await open_invoice(db, "usual", due="2026-12-08")
        return (await api.get("/api/admin/billing/balances", headers=auth(tokens["admin"]))).json()["payers"][0]

    row = with_app(monkeypatch, scenario)
    assert (row["payer"], row["open_invoices"], row["unpaid_cents"], row["overdue_cents"]) == ("dlr-DA", 2, 13500, 11500)


@pytest.mark.parametrize("linked_first", [False, True])
@pytest.mark.parametrize("paid_by", ["lago", "admin"])
def test_a_payment_before_or_after_the_request_is_linked_adds_the_same_credits_once(monkeypatch, paid_by, linked_first):
    """The create answer is lost, Lago's webhooks bring the invoice and it is paid, and only then is the request
    recovered; or it is linked first, as usual. The same credits, by whoever settled it, however often Lago says so
    (#1485 reviews)."""
    fake = CreditLago()

    async def scenario(api, tokens, db):
        await bill(db)
        await docstore.prepare(db, credits.TABLES)
        r = await credits.request("dlr-DA", {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 45000}, "ua")
        fake.lose_answer = not linked_first

        async def paid():
            async with docstore.transaction(db):
                await invoices.apply("invoice.payment_status_updated", {
                    **created, "payment_status": "succeeded", "updated_at": "2026-12-24T08:00:00Z"})
        async with fake.lago() as lago:
            with contextlib.nullcontext() if linked_first else pytest.raises(lago_client.LagoError):
                await dunning.issue_credit_invoices(lago)
            created = next(iter(fake.invoices.values()))
            await docstore.prepare(db, invoices.TABLES)
            if paid_by == "lago":
                await paid()
            else:
                async with docstore.transaction(db):
                    await invoices.apply("invoice.one_off_created", created)
                await invoices.record_payment(created["lago_id"], 51750, "2026-12-23", "EFT 1", UA)
            before = await credits.balance("dlr-DA")
            for _ in range(2):  # recovered, then nothing left to do
                await dunning.issue_credit_invoices(lago)
            await paid()  # and Lago says it again
        return (before, await credits.balance("dlr-DA"), await rows(db, credits.LEDGER),
                (await rows(db, credits.REQUESTS))[r["id"]], created["lago_id"], await dunning.pending_lago())

    before, balance, ledger, req, invoice, _ = with_app(monkeypatch, scenario)
    assert (before, balance) == (10 if linked_first else 0, 10)
    assert [(k, r["by"]) for k, r in ledger.items()] == [(f"purchase:{invoice}", "ua" if paid_by == "admin" else "lago")]
    assert (req["state"], req["invoice_id"]) == ("paid", invoice)


def _fee(**change):
    return lambda inv: {**inv, "fees": [{**inv["fees"][0], **change}]}


@pytest.mark.parametrize("wrong", [
    lambda inv: {**inv, "customer": {"external_id": "dlr-DB"}},
    lambda inv: {**inv, "purchase_order_number": "cr-other"},
    lambda inv: {**inv, "currency": "USD"},
    lambda inv: {**inv, "invoice_type": "subscription"},
    lambda inv: {**inv, "fees": []},
    lambda inv: {**inv, "fees": inv["fees"] * 2},
    lambda inv: {**inv, "fees_amount_cents": 4500},
    _fee(amount_cents=4500),
    _fee(units="2.0"),
    _fee(item={"type": "add_on", "code": "something_else"}),
], ids=["payer", "order number", "currency", "type", "no fee", "two fees", "subtotal", "amount", "units", "add-on"])
@pytest.mark.parametrize("webhook_first", [False, True])
def test_an_invoice_that_does_not_bill_the_request_grants_nothing(monkeypatch, wrong, webhook_first):
    """Held for the owner before it is tied to the request, paid or not, whether or not its webhook kept it already."""
    fake = CreditLago()

    async def scenario(api, tokens, db):
        await bill(db)
        await docstore.prepare(db, credits.TABLES)
        r = await credits.request("dlr-DA", {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 45000}, "ua")
        one_off = fake._one_off
        fake._one_off = lambda b: wrong({**one_off(b), "payment_status": "succeeded"})
        fake.lose_answer = webhook_first
        async with fake.lago() as lago:
            if webhook_first:
                with pytest.raises(lago_client.LagoError):
                    await dunning.issue_credit_invoices(lago)
                created = next(iter(fake.invoices.values()))
                await docstore.prepare(db, invoices.TABLES)
                async with docstore.transaction(db):
                    await invoices.apply("invoice.one_off_created", created)
                # Found again by its id: the list lookup needs the payer and the order number to be right.
                await db[credits.REQUESTS].update_one({"id": r["id"]}, {"$set": {"lago_id": created["lago_id"]}})
            for _ in range(2):
                await dunning.issue_credit_invoices(lago)
        return ((await rows(db, credits.REQUESTS))[r["id"]]["state"], await rows(db, credits.LEDGER),
                await rows(db, invoices.COLL), [x for x in await outbox(db) if ":credit-refused:" in x["id"]])

    state, ledger, kept, told = with_app(monkeypatch, scenario)
    assert state == "refused" and ledger == {} and len(told) == 1
    assert len(kept) == webhook_first and not any(i.get("credit_request") or i.get("credits") for i in kept.values())


def test_requests_that_cannot_go_ahead_never_hold_up_a_later_one(monkeypatch):
    fake = CreditLago()

    async def scenario(api, tokens, db):
        await bill(db)
        await docstore.prepare(db, credits.TABLES)
        bundle = {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 45000}
        blocked = [await credits.request(f"dlr-W{n}", bundle, "u") for n in range(20)]  # not in Lago yet
        ready = await credits.request("dlr-DA", bundle, "ua")
        async with fake.lago() as lago:
            for _ in range(2):
                await dunning.issue_credit_invoices(lago)
        reqs = await rows(db, credits.REQUESTS)
        return reqs[ready["id"]]["state"], {reqs[b["id"]]["state"] for b in blocked}

    ready, blocked = with_app(monkeypatch, scenario)
    assert ready == "invoiced" and blocked == {"requested"}
    assert len([1 for m, p, _ in fake.calls if (m, p) == ("POST", "/invoices")]) == 1  # Lago isn't asked for the others


def test_a_request_can_be_cancelled_until_it_is_sent_to_lago_or_once_it_was_refused(monkeypatch):
    """One that Lago was asked for may have an invoice, so it stays, unless Lago refused it (#1499, #1615)."""
    fake = CreditLago()

    async def scenario(api, tokens, db):
        a = auth(tokens["admin"])
        await bill(db, "dlr-DA", active=False, synced=[])  # started and stopped before its first sync
        await bill(db, "dlr-DB")
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        await bill(db, "dlr-DC", synced=[], sync_pending=True)  # started, not in Lago yet
        await docstore.prepare(db, credits.TABLES)
        bundle = {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 45000}
        ask = {k: (await credits.request(p, bundle, "u"))["id"] for k, p in
               (("stopped", "dlr-DA"), ("asked Lago", "dlr-DA"), ("in Lago", "dlr-DB"), ("starting", "dlr-DC"),
                ("refused", "dlr-DB"))}
        await db[credits.REQUESTS].update_one({"id": ask["asked Lago"]}, {"$set": {"attempted_at": "2026-12-20T10:00:00+00:00"}})
        await db[credits.REQUESTS].update_one({"id": ask["refused"]}, {"$set": {"attempted_at": "2026-12-20T10:00:00+00:00",
                                                                                "state": "refused", "error": "HTTP 422"}})
        listed = (await api.get("/api/admin/billing/credits", headers=a)).json()["requests"]
        cancel = lambda rid, h=a: api.post(f"/api/admin/billing/credits/requests/{rid}/cancel", headers=h)  # noqa: E731
        got = {k: (await cancel(ask[k])).status_code for k in ("asked Lago", "in Lago", "starting", "refused")}
        got["dealer"] = (await cancel(ask["stopped"], auth(tokens["a"]))).status_code
        got["stopped"], got["twice"], got["unknown"] = [(await cancel(r)).status_code for r in (ask["stopped"], ask["stopped"], "cr-none")]
        await db.billing_clients.update_one({"id": "dlr-DA"}, {"$set": {"active": True, "synced": ["dlr-DA"]}})  # started again
        async with fake.lago() as lago:
            await dunning.issue_credit_invoices(lago)
        reqs = await rows(db, credits.REQUESTS)
        left = [r["id"] for r in (await api.get("/api/admin/billing/credits", headers=a)).json()["requests"]]
        return ask, {r["id"]: (r["cancellable"], "attempted_at" in r) for r in listed}, got, reqs[ask["stopped"]], left

    ask, listed, got, req, left = with_app(monkeypatch, scenario)
    assert listed == {ask["stopped"]: (True, False), ask["asked Lago"]: (False, False), ask["in Lago"]: (True, False),
                      ask["starting"]: (True, False), ask["refused"]: (True, False)}
    assert got == {"asked Lago": 409, "in Lago": 200, "starting": 200, "refused": 200, "dealer": 403, "stopped": 200, "twice": 409,
                   "unknown": 404}
    assert left == []  # Lago was asked for the last one again, and it is invoiced now
    assert (req["state"], req["cancelled_by"], "invoice_id" in req) == ("cancelled", "adm", False) and ask["stopped"] not in left
    assert {i.get("purchase_order_number") for i in fake.invoices.values()} <= {ask["asked Lago"]}
    assert credits.REQUESTS not in governance.NOT_AUDITED  # so the change, and who made it, is on the audit trail


@pytest.mark.parametrize("used, first_back", [(0, 10), (4, 6), (10, 0)])
def test_reversing_a_credit_invoices_payment_takes_its_credits_back_and_paying_again_adds_only_those(monkeypatch, used, first_back):
    """The credits already used stay used. However often it is paid and reversed, the client ends with what it paid for."""
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await docstore.prepare(db, credits.TABLES)
        r = await credits.request("dlr-DA", {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 10000}, "ua")
        await open_invoice(db, credit_request=r["id"], credits=10)
        a = auth(tokens["admin"])
        base = "/api/admin/billing/invoices/inv-1/payments"
        body = {"amount_cents": 11500, "paid_on": "2026-12-10", "reference": "EFT 1"}
        out = []

        async def pay():
            got = await api.post(base, headers=a, json=body)
            return got.status_code, got.json()["id"], await credits.balance("dlr-DA")

        async def reverse(pid):
            got = await api.post(f"{base}/{pid}/reverse", headers=a, json={"reason": "Wrong client"})
            return got.json()["credits_taken"], await credits.balance("dlr-DA"), (await rows(db, credits.REQUESTS))[r["id"]]["state"]

        code, pid, held = await pay()
        out.append((code, held))
        for n in range(used):
            async with docstore.transaction(db):
                assert await credits.use("dlr-DA", 1, f"charge-{n}", "vin_report", "ua")
        for _ in range(2):
            out.append(await reverse(pid))
            _, pid, held = await pay()
            out.append(held)
        ledger = await db[credits.LEDGER].find({"payer": "dlr-DA"}, {"_id": 0, "delta": 1}).to_list(None)
        out.append(sum(x["delta"] for x in ledger))
        mail = [x["payload"]["html"] for x in await outbox(db) if ":reversed:" in x["id"] and ":owner:" not in x["id"]]
        return out, (await rows(db, credits.REQUESTS))[r["id"]]["state"], mail

    out, state, mail = with_app(monkeypatch, scenario)
    left = 10 - used
    assert out == [(200, 10), (first_back, 0, "invoiced"), left, (left, 0, "invoiced"), left, left] and state == "paid"
    assert len(mail) == 2 and ("off your balance" in mail[0]) is bool(first_back)


def test_reversing_the_payment_made_again_never_takes_credits_bought_since(monkeypatch):
    """10 bought, 8 used, reversed (2 back) and paid again (2 added): with 10 more since, a reversal takes 2, not 10."""
    async def scenario(api, tokens, db):
        await bill(db)
        await docstore.prepare(db, credits.TABLES)
        r = await credits.request("dlr-DA", {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 10000}, "ua")
        await open_invoice(db, credit_request=r["id"], credits=10)
        pay = lambda: invoices.record_payment("inv-1", 11500, "2026-12-10", "EFT 1", {"id": "adm"})  # noqa: E731
        first = (await pay())["id"]
        async with docstore.transaction(db):
            assert await credits.use("dlr-DA", 8, "charges", "vin_report", "ua")
        taken = [(await invoices.reverse_payment("inv-1", first, "Wrong", {"id": "adm"}))["credits_taken"]]
        again = (await pay())["id"]
        async with docstore.transaction(db):
            await credits.add("dlr-DA", 10, "adjust:top-up", "adjust", "adm")
        told = (await api.get("/api/admin/billing/invoices/inv-1", headers=auth(tokens["admin"]))).json()["reversal"]
        taken.append((await invoices.reverse_payment("inv-1", again, "Wrong", {"id": "adm"}))["credits_taken"])
        return taken, told, await credits.balance("dlr-DA")

    assert with_app(monkeypatch, scenario) == ([2, 2], {"reopens": True, "credits": 2, "hold": False}, 10)


@pytest.mark.parametrize("lookup", ["answers", "is refused"])
def test_a_request_cancelled_as_the_jobs_take_it_is_never_invoiced(monkeypatch, lookup):
    fake = CreditLago()

    async def scenario(api, tokens, db):
        await bill(db)
        await docstore.prepare(db, credits.TABLES)
        r = await credits.request("dlr-DA", {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 45000}, "ua")
        async with fake.lago() as lago:
            find = lago.find

            async def cancelled_meanwhile(*args):
                assert await credits.cancel(r, "adm")
                if lookup == "is refused":
                    raise lago_client.LagoRefused("HTTP 403")
                return await find(*args)
            lago.find = cancelled_meanwhile
            await dunning.issue_credit_invoices(lago)
        return (await rows(db, credits.REQUESTS))[r["id"]], [x for x in await outbox(db) if ":credit-refused:" in x["id"]]

    req, owner = with_app(monkeypatch, scenario)
    assert req["state"] == "cancelled" and "attempted_at" not in req and fake.invoices == {} and owner == []


def test_a_refused_credit_invoice_is_kept_and_the_owner_told(monkeypatch):
    fake = CreditLago()

    def refuse(request):
        if request.url.path == "/api/v1/invoices" and request.method == "POST":
            return httpx.Response(422, json={"status": 422, "error_details": {"currency": ["invalid"]}})
        return CreditLago.handler(fake, request)
    fake.handler = refuse

    async def scenario(api, tokens, db):
        await bill(db)
        await docstore.prepare(db, credits.TABLES)
        r = await credits.request("dlr-DA", {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 45000}, "ua")
        async with fake.lago() as lago:
            await dunning.issue_credit_invoices(lago)
        return (await db[credits.REQUESTS].find_one({"id": r["id"]}, {"_id": 0, "state": 1, "error": 1}),
                [x for x in await outbox(db) if ":credit-refused:" in x["id"]])

    req, owner = with_app(monkeypatch, scenario)
    assert req == {"state": "refused", "error": "HTTP 422"} and len(owner) == 1
    assert "10 credits" in owner[0]["payload"]["html"]


# ---------------------------------------------------------------- admin

def test_an_admin_adjusts_a_balance_once_with_a_reason_and_never_below_zero(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db)
        admin = auth(tokens["admin"])
        adj = lambda payer, body: api.post(f"/api/admin/billing/credits/{payer}/adjust", headers=admin, json=body)  # noqa: E731
        out = {"add": (await adj("dlr-DA", {"credits": 5, "reason": "Goodwill", "key": "k-00000001"})).json(),
               "again": (await adj("dlr-DA", {"credits": 5, "reason": "Goodwill", "key": "k-00000001"})).status_code,
               "too far": (await adj("dlr-DA", {"credits": -6, "reason": "Correction", "key": "k-00000002"})).status_code,
               "zero": (await adj("dlr-DA", {"credits": 0, "reason": "Nothing", "key": "k-00000003"})).status_code,
               "no reason": (await adj("dlr-DA", {"credits": 1, "reason": "", "key": "k-00000004"})).status_code,
               "unknown": (await adj("dlr-nobody", {"credits": 1, "reason": "Test", "key": "k-00000005"})).status_code,
               "take": (await adj("dlr-DA", {"credits": -5, "reason": "Correction", "key": "k-00000006"})).json()}
        out["ledger"] = await rows(db, credits.LEDGER)
        a = auth(tokens["a"])
        out["dealer"] = [(await api.request(m, p, headers=a, json=b)).status_code for m, p, b in (
            ("GET", "/api/admin/billing/credits", None), ("PUT", "/api/admin/billing/credits/bundles", {"bundles": []}),
            ("POST", "/api/admin/billing/credits/dlr-DA/adjust", {"credits": 1, "reason": "Mine", "key": "k-00000007"}))]
        return out

    out = with_app(monkeypatch, scenario)
    assert out["add"] == {"payer": "dlr-DA", "balance": 5} and out["again"] == 409
    assert (out["too far"], out["zero"], out["no reason"], out["unknown"]) == (400, 400, 422, 404)
    assert out["take"]["balance"] == 0 and out["dealer"] == [403, 403, 403]
    assert {k: (r["delta"], r["reason"], r["by"]) for k, r in out["ledger"].items()} == {
        "adjust:k-00000001": (5, "Goodwill", "adm"), "adjust:k-00000006": (-5, "Correction", "adm")}
