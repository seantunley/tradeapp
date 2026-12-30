"""Billing invoices, payments, reminders and holds (#872, part of #862): Lago's signed webhook (good, bad, replayed), the
invoice kept small, the month-end check, manual payments, the reminders on the 7th and the 14th once each, the hold on
the 21st for group and dealership payers, what a held dealership can and can't do, billing off, admin-only routes and
dealer tenancy. Lago is faked at the HTTP layer; nothing leaves the machine."""
import asyncio
import base64
import contextvars
import hashlib
import hmac
import json
import os
from collections import Counter
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi import FastAPI

import governance
from billing import api as _api, balances, capture, clients, config, dunning, install, invoices, items, notices, suspension, webhooks  # noqa: F401
from billing import client as lago_client
from test_api_core import RECENT, URL, auth, run
from test_billing_core import FakeLago, _pass, _seed_prices, bill

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
KEY = "whk-test-key"
PORSCHE = {"make": "Porsche", "vin": "WP0ZZZ99ZTS392124", "report_type": "porsche_vin"}


def _on(monkeypatch):
    # The app is loaded first as the process has it (billing off): server.py installs billing at import while it is on.
    for k, v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused")):
        os.environ.setdefault(k, v)
    import server  # noqa: F401
    for k, v in {"BILLING_ENABLED": "true", "LAGO_API_URL": "https://lago.test", "LAGO_API_KEY": "test-api-key",
                 "LAGO_WEBHOOK_HMAC_KEY": KEY, "BILLING_ADMIN_EMAIL": "owner@tradeapp.example",
                 "BILLING_PAYMENT_DETAILS": "EFT to TradeApp, reference your invoice number"}.items():
        monkeypatch.setenv(k, v)


@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    items.forget()
    clients.forget()
    suspension.forget()
    monkeypatch.setattr(lago_client, "BACKOFF_S", 0)
    yield
    suspension.forget()


class Lago(FakeLago):
    """FakeLago plus webhook endpoints and invoice payment-status updates."""

    def __init__(self):
        super().__init__()
        self.endpoints, self.marked, self.invoices = [], [], {}

    def handler(self, request):
        path = request.url.path.removeprefix("/api/v1")
        body = json.loads(request.content or b"{}")
        if path.startswith("/webhook_endpoints"):
            self.calls.append((request.method, path, body))
            if request.method == "GET":
                return httpx.Response(200, json={"webhook_endpoints": self.endpoints})
            e = {**body["webhook_endpoint"], "lago_id": f"we-{len(self.endpoints)}"}
            if request.method == "POST":
                if any(x["webhook_url"] == e["webhook_url"] for x in self.endpoints):
                    return httpx.Response(422, json={"error_details": {"webhook_url": ["value_already_exist"]}})
                self.endpoints.append(e)
            else:
                self.endpoints = [e if x["lago_id"] == path.rsplit("/", 1)[1] else x for x in self.endpoints]
            return httpx.Response(200, json={"webhook_endpoint": e})
        if path.startswith("/invoices/") and request.method == "PUT":
            self.calls.append((request.method, path, body))
            self.marked.append((path.rsplit("/", 1)[1], body["invoice"]["payment_status"]))
            return httpx.Response(200, json={"invoice": {}})
        if path.startswith("/invoices/") and request.method == "GET":
            self.calls.append((request.method, path, body))
            inv = self.invoices.get(path.rsplit("/", 1)[1])
            if isinstance(inv, int):  # a status to answer with, e.g. 401 for a bad key
                return httpx.Response(inv, json={"status": inv})
            return httpx.Response(200, json={"invoice": inv}) if inv else httpx.Response(404, json={"status": 404})
        return super().handler(request)


def lago_invoice(lago_id="inv-1", payer="dlr-DA", *, issuing="2026-12-01", units=None, payment_status="pending",
                 status="finalized", updated="2026-12-01T00:05:00Z", total=11500, vat=1500, number="TRA-0001"):
    """Lago v1.57's invoice as its webhooks send it (V1::InvoiceSerializer with customer, billing periods and fees)."""
    fees = [{"lago_id": "f-sub", "item": {"type": "subscription", "code": config.plan_code(payer), "name": "TradeApp monthly",
                                          "invoice_display_name": config.SUBSCRIPTION_NAME},
             "units": "1.0", "amount_cents": 10000, "taxes_amount_cents": 1500, "precise_unit_amount": "100.0",
             "events_count": None, "from_date": "2026-11-01T00:00:00+02:00", "to_date": "2026-11-30T23:59:59+02:00"}]
    for code, n in (units or {}).items():
        fees.append({"lago_id": f"f-{code}", "item": {"type": "charge", "code": code, "name": code,
                                                       "invoice_display_name": items.ITEMS[code]},
                     "units": f"{n}.0", "amount_cents": 0, "taxes_amount_cents": 0, "events_count": n})
    return {"lago_id": lago_id, "billing_entity_code": "tradeapp", "sequential_id": 1, "number": number,
            "issuing_date": issuing, "payment_due_date": issuing, "net_payment_term": 0, "invoice_type": "subscription",
            "status": status, "payment_status": payment_status, "payment_overdue": False, "currency": "ZAR",
            "fees_amount_cents": total - vat, "taxes_amount_cents": vat, "total_amount_cents": total,
            "total_due_amount_cents": total, "file_url": "https://lago.test/files/inv-1.pdf", "created_at": updated,
            "updated_at": updated, "customer": {"lago_id": "c-1", "external_id": payer, "name": "A Motors",
                                                "email": "secret-billing@a.example", "tax_identification_number": "4123"},
            "subscriptions": [{"external_id": f"sub-{payer}", "plan": {"charges": []}}],
            "billing_periods": [{"external_subscription_id": f"sub-{payer}", "subscription_from_datetime": "2026-10-31T22:00:00Z",
                                 "subscription_to_datetime": "2026-11-30T21:59:59Z", "charges_from_datetime": "2026-10-31T22:00:00Z",
                                 "charges_to_datetime": "2026-11-30T21:59:59Z", "invoicing_reason": "subscription_periodic"}],
            "fees": fees, "credits": [], "applied_taxes": [{"tax_code": "vat_za", "amount_cents": vat}]}


def delivery(kind, inv):
    return json.dumps({"webhook_type": kind, "object_type": "invoice", "organization_id": "org-1", "invoice": inv}).encode()


def sign(body: bytes, key: str = KEY) -> dict:
    sig = base64.b64encode(hmac.new(key.encode(), body, hashlib.sha256).digest()).decode()
    return {"X-Lago-Signature": sig, "X-Lago-Signature-Algorithm": "hmac", "X-Lago-Unique-Key": "d-1",
            "Content-Type": "application/json"}


def with_app(monkeypatch, scenario):
    """`scenario(api, tokens, db)` against an app with the billing routes installed (as server.py does while it is on)."""
    _on(monkeypatch)

    async def go(_api, tokens, db):
        app = FastAPI()
        assert install(app, set())
        client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t")
        try:
            return await scenario(client, tokens, db)
        finally:
            await client.aclose()
    return run(monkeypatch, go)


async def post(api, kind, inv, headers=None):
    body = delivery(kind, inv)
    return await api.post(config.WEBHOOK_PATH, content=body, headers=headers if headers is not None else sign(body))


async def outbox(db, prefix="billing:"):
    rows = await db.notify_outbox.find({}, {"_id": 0, "id": 1, "to": 1, "payload": 1}).to_list(None)
    return [r for r in rows if r["id"].startswith(prefix)]


async def open_invoice(db, lago_id="inv-1", payer="dlr-DA", due="2026-12-07", total=11500, **extra):
    await db.billing_invoices.insert_one({"id": lago_id, "number": f"TRA-{lago_id}", "payer": payer, "type": "subscription",
                                          "issuing_date": "2026-12-01", "due_date": due, "total_cents": total, "vat_cents": 1500,
                                          "subtotal_cents": total - 1500, "paid_cents": 0, "state": "open", "lines": [],
                                          "check": "done", **extra})


def sast(day: str, hour: int = 9) -> datetime:
    return datetime.fromisoformat(f"{day}T{hour:02d}:00:00+02:00").astimezone(timezone.utc)


# ---------------------------------------------------------------- the webhook

def test_the_webhook_takes_a_signed_delivery_once_and_refuses_bad_or_unsigned_ones(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        inv = lago_invoice(units={"vin_report": 2})
        body = delivery("invoice.created", inv)
        out = {"good": await api.post(config.WEBHOOK_PATH, content=body, headers=sign(body))}
        out["replayed"] = await api.post(config.WEBHOOK_PATH, content=body, headers={**sign(body), "X-Lago-Unique-Key": "other"})
        out["bad"] = await api.post(config.WEBHOOK_PATH, content=body, headers=sign(body, "wrong-key"))
        tampered = body.replace(b"11500", b"115")
        out["tampered"] = await api.post(config.WEBHOOK_PATH, content=tampered, headers=sign(body))
        out["unsigned"] = await api.post(config.WEBHOOK_PATH, content=body, headers={"Content-Type": "application/json"})
        out["jwt"] = await api.post(config.WEBHOOK_PATH, content=body, headers={**sign(body), "X-Lago-Signature-Algorithm": "jwt"})
        big = b'{"pad":"' + b"x" * (webhooks.MAX_BYTES + 1) + b'"}'
        out["too big"] = await api.post(config.WEBHOOK_PATH, content=big, headers=sign(big))
        out["not json"] = await api.post(config.WEBHOOK_PATH, content=b"nope", headers=sign(b"nope"))
        out["rows"] = await db.billing_invoices.count_documents({})
        out["deliveries"] = await db.billing_webhook_deliveries.count_documents({})
        monkeypatch.delenv("LAGO_WEBHOOK_HMAC_KEY")
        out["no key"] = await api.post(config.WEBHOOK_PATH, content=body, headers=sign(body))
        return out

    out = with_app(monkeypatch, scenario)
    assert out["good"].status_code == 200 and out["good"].json() == {"ok": True}
    assert out["replayed"].status_code == 200 and out["replayed"].json()["duplicate"] is True
    assert [out[k].status_code for k in ("bad", "tampered", "unsigned", "jwt")] == [401] * 4
    assert out["too big"].status_code == 413 and out["not json"].status_code == 400 and out["no key"].status_code == 503
    assert out["rows"] == 1 and out["deliveries"] == 1
    assert out["good"].headers["cache-control"] == "no-store" and "11500" not in out["good"].text


def test_an_invoice_is_kept_trimmed_with_its_due_date_on_the_7th(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db)
        r = await post(api, "invoice.created", lago_invoice(units={"vin_report": 2, "trust_report": 1}))
        return r.status_code, await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0})

    code, row = with_app(monkeypatch, scenario)
    assert code == 200
    issued_at = row.pop("issued_at")
    assert issued_at and row == {
        "id": "inv-1", "number": "TRA-0001", "payer": "dlr-DA", "type": "subscription", "currency": "ZAR",
        "period_from": "2026-10-31T22:00:00Z", "period_to": "2026-11-30T21:59:59Z", "issuing_date": "2026-12-01",
        "due_date": "2026-12-07", "subtotal_cents": 10000, "vat_cents": 1500, "total_cents": 11500,
        "lines": [{"type": "subscription", "code": config.plan_code("dlr-DA"), "name": config.SUBSCRIPTION_NAME, "units": 1.0,
                   "amount_cents": 10000, "vat_cents": 1500},
                  {"type": "charge", "code": "vin_report", "name": "Spec data report", "units": 2.0, "amount_cents": 0,
                   "vat_cents": 0},
                  {"type": "charge", "code": "trust_report", "name": "Trust Report fee", "units": 1.0, "amount_cents": 0,
                   "vat_cents": 0}],
        "lago_status": "finalized", "lago_payment_status": "pending", "lago_updated_at": "2026-12-01T00:05:00Z",
        "state": "open", "paid_cents": 0, "check": "pending"}
    assert "secret-billing" not in json.dumps(row) and "file_url" not in json.dumps(row)  # no PDF, no customer copy


def test_lago_marking_an_invoice_paid_reinstates_and_an_older_copy_never_overwrites(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await post(api, "invoice.created", lago_invoice())
        await db.billing_holds.insert_one({"id": "dlr-DA", "active": True, "reason": "unpaid", "invoice_id": "inv-1",
                                           "since": "2026-12-21T07:00:00+00:00"})
        paid = lago_invoice(payment_status="succeeded", updated="2026-12-22T10:00:00Z")
        for k in ("billing_periods", "subscriptions"):  # Lago v1.57's payment-status payload has customer and fees only
            paid.pop(k)
        await post(api, "invoice.payment_status_updated", paid)
        older = lago_invoice(payment_status="pending", updated="2026-12-02T10:00:00Z")
        await post(api, "invoice.payment_overdue", older)
        row = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1, "paid_at": 1, "period_from": 1,
                                                                   "period_to": 1, "lines": 1})
        return row, await db.billing_holds.find_one({"id": "dlr-DA"}, {"_id": 0, "active": 1}), await outbox(db)

    row, hold, sent = with_app(monkeypatch, scenario)
    assert row["state"] == "paid" and row["paid_at"] and hold == {"active": False}
    # The payment-status payload has no billing period: the one from invoice.created is kept.
    assert row["period_from"] == "2026-10-31T22:00:00Z" and row["period_to"] == "2026-11-30T21:59:59Z" and row["lines"]
    kinds = sorted({r["id"].split(":")[1] if not r["id"].startswith("billing:owner") else "owner-" + r["id"].split(":")[2]
                    for r in sent})
    assert kinds == ["owner-paid", "paid", "reinstated"]


def _partial(**kw) -> dict:
    """Lago v1.57's payment-status payload: customer and fees, no billing_periods or subscriptions."""
    inv = lago_invoice(**kw)
    for k in ("billing_periods", "subscriptions"):
        inv.pop(k)
    return inv


def test_a_payment_update_ahead_of_invoice_created_gets_its_period_when_created_arrives(monkeypatch):
    """Lago retries each delivery on its own, so invoice.created can arrive after a newer payment-status update."""
    async def scenario(api, tokens, db):
        await bill(db)
        await post(api, "invoice.payment_status_updated", _partial(payment_status="succeeded", updated="2026-12-02T10:00:00Z"))
        first = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0})
        await post(api, "invoice.created", lago_invoice(updated="2026-12-01T00:05:00Z"))
        return first, await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0})

    first, row = with_app(monkeypatch, scenario)
    assert first["check"] == "incomplete" and "period_from" not in first and first["state"] == "paid"
    assert row["period_from"] == "2026-10-31T22:00:00Z" and row["period_to"] == "2026-11-30T21:59:59Z"
    assert row["state"] == "paid" and row["lago_payment_status"] == "succeeded" and row["check"] == "pending"  # newer state kept


def test_an_invoice_still_missing_its_period_is_read_from_lago_once(monkeypatch):
    fake = Lago()
    fake.invoices["inv-1"] = lago_invoice(payment_status="succeeded", updated="2026-12-02T10:00:00Z")
    fake.invoices["inv-2"] = None  # Lago no longer has it: checked without a period, not asked again

    async def scenario(api, tokens, db):
        await bill(db)
        await post(api, "invoice.payment_status_updated", _partial(payment_status="succeeded", updated="2026-12-02T10:00:00Z"))
        await post(api, "invoice.payment_status_updated", _partial(lago_id="inv-2", number="TRA-0002", updated="2026-12-02T10:00:00Z"))
        async with fake.lago() as lago:
            await dunning.fetch_incomplete(lago)
            await dunning.fetch_incomplete(lago)
        rows = {r["id"]: r for r in await db.billing_invoices.find({}, {"_id": 0}).to_list(None)}
        return rows

    rows = with_app(monkeypatch, scenario)
    assert rows["inv-1"]["period_from"] == "2026-10-31T22:00:00Z" and rows["inv-1"]["check"] == "pending"
    assert "period_from" not in rows["inv-2"] and rows["inv-2"]["check"] == "pending"
    assert [p for m, p, _ in fake.calls if m == "GET" and p.startswith("/invoices/")] == ["/invoices/inv-1", "/invoices/inv-2"]


def test_a_bad_lago_key_keeps_the_invoice_incomplete_until_it_is_fixed(monkeypatch):
    """Only "Lago has no such invoice" lets it be checked without a period; a 401/403 is reported and tried again."""
    fake = Lago()
    fake.invoices["inv-1"] = 401

    async def scenario(api, tokens, db):
        await bill(db)
        await post(api, "invoice.payment_status_updated", _partial(payment_status="succeeded", updated="2026-12-02T10:00:00Z"))
        async with fake.lago() as lago:
            with pytest.raises(lago_client.LagoRefused):
                await dunning.fetch_incomplete(lago)
            refused = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0})
            fake.invoices["inv-1"] = lago_invoice(payment_status="succeeded", updated="2026-12-02T10:00:00Z")  # key repaired
            await dunning.fetch_incomplete(lago)
        return refused, await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0})

    refused, row = with_app(monkeypatch, scenario)
    assert refused["check"] == "incomplete" and "period_from" not in refused
    assert row["check"] == "pending" and row["period_from"] == "2026-10-31T22:00:00Z" and row["state"] == "paid"


# ---------------------------------------------------------------- month-end

def test_charges_an_invoice_missed_are_billed_on_the_next_one_and_the_owner_told(monkeypatch):
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db)
        nov = "2026-11-30T21:5{}:00.250000+00:00"
        for i in range(3):  # three VIN reports in November, Lago billed two (the last arrived after the invoice)
            await db.billing_charges.insert_one({"_id": f"report:v{i}", "id": f"report:v{i}", "item": "vin_report", "payer": "dlr-DA",
                                                 "dealership_id": "DA", "at": nov.format(i), "status": "sent"})
        await db.billing_charges.insert_one({"_id": "trust:s1", "id": "trust:s1", "item": "trust_report", "payer": "dlr-DA",
                                             "dealership_id": "DA", "at": nov.format(5), "status": "pending"})  # never sent in time
        await db.billing_charges.insert_one({"_id": "report:dec", "id": "report:dec", "item": "vin_report", "payer": "dlr-DA",
                                             "dealership_id": "DA", "at": "2026-12-01T08:00:00+00:00", "status": "sent"})
        await db.billing_charges.insert_one({"_id": "report:bad", "id": "report:bad", "item": "vin_report", "payer": "dlr-DA",
                                             "dealership_id": "DA", "at": nov.format(1), "status": "rejected"})
        await post(api, "invoice.created", lago_invoice(units={"vin_report": 2}))
        async with fake.lago() as lago:
            await dunning.run_checks()
            await dunning.send_late(lago)
            await dunning.send_late(lago)  # nothing left: no second send
        rows = {r["id"]: r for r in await db.billing_charges.find({}, {"_id": 0}).to_list(None)}
        inv = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "check": 1, "missed": 1})
        # December's invoice carries them: the check counts them in December, so it finds nothing missing.
        dec_inv = lago_invoice("inv-2", issuing="2027-01-01", units={"vin_report": 3, "trust_report": 1})
        dec_inv["billing_periods"][0].update(charges_from_datetime="2026-11-30T22:00:00Z", charges_to_datetime="2099-12-31T21:59:59Z")
        await post(api, "invoice.created", dec_inv)
        await dunning.run_checks()
        later = await db.billing_invoices.find_one({"id": "inv-2"}, {"_id": 0, "missed": 1, "check": 1})
        return rows, inv, later, await outbox(db, "billing:owner:missed")

    rows, inv, later, owner = with_app(monkeypatch, scenario)
    assert inv == {"check": "done", "missed": {"vin_report": 2, "trust_report": 1}}
    late = {k: r["late"] for k, r in rows.items() if r.get("late")}
    # The VIN report Lago refused, the newest of the others, and the one never sent (#1499: a refused one is carried too).
    assert sorted(late) == ["report:bad", "report:v2", "trust:s1"] and {rows[k]["status"] for k in late} == {"sent"}
    assert {v["state"] for v in late.values()} == {"sent"} and all(v["from_invoice"] == "inv-1" for v in late.values())
    assert sorted(fake.events) == ["report:bad:late", "report:v2:late", "trust:s1:late"] and fake.paths("POST").count("/events/batch") == 1
    e = fake.events["trust:s1:late"]
    assert (e["code"], e["external_subscription_id"]) == ("trust_report", "sub-dlr-DA") and e["timestamp"] > 1_790_000_000
    assert "late" not in rows["report:dec"]  # December's own: untouched
    assert len(owner) == 1 and "Spec data report" in owner[0]["payload"]["html"] and owner[0]["to"] == "owner@tradeapp.example"
    assert later == {"missed": None, "check": "done"}


def test_a_charge_that_cant_be_carried_is_kept_and_the_owner_told(monkeypatch):
    fake = Lago()
    fake.reject = {"report:v0:late"}

    async def scenario(api, tokens, db):
        await bill(db)
        await db.billing_charges.insert_one({"_id": "report:v0", "id": "report:v0", "item": "vin_report", "payer": "dlr-DA",
                                             "at": "2026-11-30T21:00:00+00:00", "status": "sent"})
        await post(api, "invoice.created", lago_invoice())
        async with fake.lago() as lago:
            await dunning.run_checks()
            await dunning.send_late(lago)
        return (await db.billing_charges.find_one({"_id": "report:v0"}, {"_id": 0, "late": 1}))["late"], \
            await outbox(db, "billing:owner:late-refused")

    late, owner = with_app(monkeypatch, scenario)
    assert late["state"] == "refused" and late["reason"] and len(owner) == 1


def _month_end_charge(db, key="report:bad", **extra):
    return db.billing_charges.insert_one({"_id": key, "id": key, "item": "vin_report", "payer": "dlr-DA", "dealership_id": "DA",
                                          "at": "2026-11-30T20:00:00+00:00", "status": "rejected", "attempts": 1,
                                          "reason": "code: does_not_exist", **extra})


def _november(n, status, minute=0):
    """`n` VIN reports of one November day; a higher `minute` is newer."""
    return [{"_id": f"report:{status}{minute}-{i}", "id": f"report:{status}{minute}-{i}", "item": "vin_report", "payer": "dlr-DA",
             "dealership_id": "DA", "at": f"2026-11-20T08:{minute:02d}:00+00:00", "status": status} for i in range(n)]


async def _checked(db):
    """(how many of each status are marked late, the invoice's check) after one more pass."""
    await dunning.run_checks()
    marked = Counter(r["status"] for r in await db.billing_charges.find({"late.from_invoice": "inv-1"}, {"_id": 0, "status": 1}).to_list(None))
    return dict(marked), await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "check": 1, "missed": 1})


@pytest.mark.parametrize("charges, units, marked", [
    (_november(5001, "rejected"), 0, {"rejected": 5001}),  # more than the old limit of 5,000, none of them billed
    (_november(1, "rejected") + _november(5000, "sent", 9), 5000, {"rejected": 1}),  # the one refused is the oldest
], ids=["5001 refused", "one refused before 5000 billed"])
def test_the_month_end_check_carries_every_missed_charge_and_no_billed_one(monkeypatch, charges, units, marked):
    async def scenario(api, tokens, db):
        await bill(db)
        await db.billing_charges.insert_many(charges)
        await post(api, "invoice.created", lago_invoice(units={"vin_report": units}))
        return await _checked(db)

    got, inv = with_app(monkeypatch, scenario)
    assert got == marked and inv == {"check": "done", "missed": {"vin_report": sum(marked.values())}}


def test_a_month_end_check_that_stops_half_way_goes_on_where_it_was(monkeypatch):
    """Five to carry, two at a time. The pass stops after the first page, then a page finds its charges changed. No
    charge is marked twice, the check stays open until all five are, and the owner is told of all five."""
    from docstore import Collection
    monkeypatch.setattr(invoices, "CARRY_PAGE", 2)
    real, pages = Collection.update_many, []

    async def update_many(self, flt, update, **kw):
        if self.name == "billing_charges":
            pages.append(len(flt["_id"]["$in"]))
            if len(pages) == 2:
                raise ConnectionError("the database went away")
        return await real(self, flt, update, **kw)

    async def scenario(api, tokens, db):
        await bill(db)
        await db.billing_charges.insert_many(_november(4, "rejected") + _november(3, "sent", 9))
        await post(api, "invoice.created", lago_invoice(units={"vin_report": 2}))
        monkeypatch.setattr(Collection, "update_many", update_many)
        with pytest.raises(ConnectionError):
            await dunning.run_checks()
        half = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "check": 1})
        return half, await _checked(db), await _checked(db), await outbox(db, "billing:owner:missed")

    half, first, again, owner = with_app(monkeypatch, scenario)
    assert half == {"check": "pending"}
    assert first == again == ({"rejected": 4, "sent": 1}, {"check": "done", "missed": {"vin_report": 5}})
    assert pages == [2, 2, 2, 1] and len(owner) == 1 and "5 x " in owner[0]["payload"]["html"]


def test_the_check_stays_open_while_its_own_charges_are_not_carried_and_says_what_was_lost_before(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db)
        await db.billing_charges.insert_many(_november(2, "rejected"))
        # Carried from October's invoice, taken by Lago, and still not on November's.
        await db.billing_charges.insert_one({**_november(1, "sent", 5)[0], "at": "2026-10-20T08:00:00+00:00", "late": {
            "state": "sent", "from_invoice": "inv-0", "at": "2026-11-02T08:00:00+00:00"}})
        await post(api, "invoice.created", lago_invoice(units={}))
        real = invoices._carry

        async def beaten(mine, want, invoice_id):
            return 0  # each was changed just before it was marked
        monkeypatch.setattr(invoices, "_carry", beaten)
        open_ = await _checked(db)
        monkeypatch.setattr(invoices, "_carry", real)
        return open_, await _checked(db), await outbox(db, "billing:owner:missed")

    open_, done, owner = with_app(monkeypatch, scenario)
    assert open_ == ({}, {"check": "pending"})
    assert done == ({"rejected": 2}, {"check": "done", "missed": {"vin_report": 2}})
    assert sorted("by hand (" in r["payload"]["subject"] for r in owner) == [False, True]


@pytest.mark.parametrize("stops", ["_carry", "lock"], ids=["after it counted", "before its turn"])
def test_two_month_end_checks_at_once_carry_only_what_was_refused(monkeypatch, stops):
    """One report refused, one billed, one unit on the invoice. The loop's lease runs out under the first worker, and the
    next one checks the same invoice. The first must not go by what it knew before: that billed the second report again."""
    async def scenario(api, tokens, db):
        await bill(db)
        await db.billing_charges.insert_many(_november(1, "rejected") + _november(1, "sent", 9))
        await post(api, "invoice.created", lago_invoice(units={"vin_report": 1}))
        real, stopped, go = getattr(invoices, stops), asyncio.Event(), asyncio.Event()

        async def slow(*args):
            if stops == "_carry" and args[0]["item"] != "vin_report":
                return await real(*args)
            monkeypatch.setattr(invoices, stops, real)  # only the first worker stands still
            stopped.set()
            await go.wait()
            return await real(*args)
        monkeypatch.setattr(invoices, stops, slow)
        first = asyncio.create_task(dunning.run_checks())
        await asyncio.wait_for(stopped.wait(), 10)
        second = asyncio.create_task(dunning.run_checks())
        await asyncio.wait({second}, timeout=1)  # done by then, unless the first holds the invoice
        go.set()
        await asyncio.gather(first, second)
        return await _checked(db), await outbox(db, "billing:owner:missed")

    checked, owner = with_app(monkeypatch, scenario)
    assert checked == ({"rejected": 1}, {"check": "done", "missed": {"vin_report": 1}})
    assert len(owner) == 1 and "1 x " in owner[0]["payload"]["html"]


def test_a_charge_refused_at_month_end_goes_on_the_next_invoice_once(monkeypatch):
    """Refused on the month's last day, invoiced without it. It is sent once, dated now; never again under its own date,
    which Lago would take without a word and never bill."""
    fake = Lago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db)
        await _month_end_charge(db)
        await _month_end_charge(db, "report:never", status="pending", attempts=0)
        await post(api, "invoice.created", lago_invoice(units={}))
        await dunning.run_checks()
        old = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
        await db.billing_state.update_one({"id": "reconcile"}, {"$set": {"at": old}}, upsert=True)
        await _pass(fake)  # the daily sync, with its reconciliation, before the late charges went
        async with fake.lago() as lago:
            await dunning.send_late(lago)
            await dunning.send_late(lago)
        await db.billing_state.update_one({"id": "reconcile"}, {"$set": {"at": old}}, upsert=True)
        await _pass(fake)
        rows = await db.billing_charges.find({}, {"_id": 0, "id": 1, "status": 1, "late.state": 1}).sort("id", 1).to_list(None)
        return rows, await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "missed": 1}), await dunning.pending_lago()

    rows, inv, waiting = with_app(monkeypatch, scenario)
    assert inv == {"missed": {"vin_report": 2}}
    assert sorted(fake.events) == ["report:bad:late", "report:never:late"]  # each once, and only as a late one
    assert rows == [{"id": i, "status": "sent", "late": {"state": "sent"}} for i in ("report:bad", "report:never")]
    assert waiting is False


@pytest.mark.parametrize("ended", ["left", "ending"])
def test_a_missed_charge_of_an_ended_subscription_is_never_sent_and_the_owner_invoices_it_by_hand(monkeypatch, ended):
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db, active=False, synced=[] if ended == "left" else ["dlr-DA"],
                   ended={"dlr-DA": [{"asked": "2026-11-30T21:00:00+00:00", "at": "2026-11-30T21:00:01Z"}]})
        await _month_end_charge(db, attempts=5)
        await post(api, "invoice.created", lago_invoice(units={}))
        await dunning.run_checks()
        async with fake.lago() as lago:
            await dunning.send_late(lago)
        return await db.billing_charges.find_one({"id": "report:bad"}, {"_id": 0}), await outbox(db, "billing:owner:late-refused")

    row, owner = with_app(monkeypatch, scenario)
    assert fake.events == {} and row["status"] == "rejected" and row["late"]["state"] == "refused"
    assert len(owner) == 1 and "report:bad" in owner[0]["payload"]["html"] and "by hand" in owner[0]["payload"]["html"]


def test_charges_invoiced_by_hand_leave_the_counts_and_one_still_to_be_sent_never_does(monkeypatch):
    fake = Lago()
    monkeypatch.setattr(balances, "Lago", lambda url, key: fake.lago())

    async def scenario(api, tokens, db):
        a = auth(tokens["admin"])
        await _seed_prices(db)
        await bill(db, "dlr-DB")
        refused = {"state": "refused", "from_invoice": "inv-1", "at": None, "reason": "the client is no longer billed"}
        for key, extra in {
                "report:left": {"late": refused}, "report:late": {"late": refused, "status": "sent"},
                "report:waits": {"status": "pending"}, "report:again": {}, "report:used up": {"attempts": 5},
                "report:next": {"late": {**refused, "state": "pending"}}, "report:other": {"late": refused, "payer": "dlr-DB"}}.items():
            await _month_end_charge(db, key, **extra)

        async def by_hand(*ids, payer="dlr-DA", reference=" INV 77 ", headers=a):
            return (await api.post(f"/api/admin/billing/payers/{payer}/charges/by-hand", headers=headers,
                                   json={"ids": list(ids), "reference": reference})).status_code

        async def seen():
            row = next(r for r in (await api.get("/api/admin/billing/balances?defer=true", headers=a)).json()["payers"]
                       if r["payer"] == "dlr-DA")
            status = (await api.get("/api/admin/billing/status", headers=a)).json()
            return [ch["id"] for ch in row["by_hand"]], row["charges_waiting"], status["rejected_now"]
        out = {"before": await seen()}
        before = await charge_rows(db)
        out["no"] = [await by_hand("report:left", k) for k in ("report:waits", "report:again", "report:used up", "report:next",
                                                                "report:other", "report:nobody")]
        out["no"] += [await by_hand("report:left", payer="bogus"), await by_hand("report:left", reference="   "),
                      await by_hand("report:left", headers=auth(tokens["a"]))]
        out["untouched"] = await charge_rows(db) == before
        out["yes"], out["twice"] = await by_hand("report:left", "report:late"), await by_hand("report:left")
        out["after"], out["rows"] = await seen(), await charge_rows(db)
        async with fake.lago() as lago:  # nothing ever sends them afterwards
            await dunning.send_late(lago)
        await _pass(fake)
        out["events"] = sorted(fake.events)
        out["audit"] = await db[governance.AUDIT_COLLECTION].find({"event": "billing.charges_by_hand"}, {"_id": 0, "details": 1, "actor_id": 1}).to_list(None)
        return out

    async def charge_rows(db):
        return {r["id"]: r for r in await db.billing_charges.find({}, {"_id": 0}).to_list(None)}

    out = with_app(monkeypatch, scenario)
    assert out["before"] == (["report:late", "report:left"], 5, 5)
    assert out["no"] == [409] * 6 + [400, 400, 403] and out["untouched"]
    assert (out["yes"], out["twice"]) == (200, 409)
    assert out["after"] == ([], 4, 4)
    left, late = out["rows"]["report:left"], out["rows"]["report:late"]
    assert (left["status"], late["status"]) == ("by_hand", "sent")  # what had reached Lago still says so
    assert {r["late"]["state"] for r in (left, late)} == {"by_hand"} and left["by_hand"]["reference"] == "INV 77"
    assert not {"report:left", "report:left:late", "report:late:late"} & set(out["events"])
    assert len(out["audit"]) == 1 and out["audit"][0]["details"] == {"charges": ["report:late", "report:left"], "reference": "INV 77"}


def test_a_stopped_client_is_ended_only_once_its_missed_charges_went(monkeypatch):
    fake = Lago()

    async def scenario(api, tokens, db):
        await _seed_prices(db)
        await bill(db, synced=[], sync_pending=True)
        await _pass(fake)
        await _month_end_charge(db, attempts=5)
        await post(api, "invoice.created", lago_invoice(units={}))
        await dunning.run_checks()
        await db.billing_clients.update_one({"id": "dlr-DA"}, {"$set": {"active": False, "sync_pending": True}})
        await _pass(fake)
        before = list(fake.subs)
        async with fake.lago() as lago:
            await dunning.send_late(lago)
        await _pass(fake)
        return before, list(fake.subs)

    before, after = with_app(monkeypatch, scenario)
    assert before == ["sub-dlr-DA"] and after == [] and list(fake.events) == ["report:bad:late"]


# ---------------------------------------------------------------- payments

def test_a_manual_payment_marks_the_invoice_paid_reinstates_and_tells_lago(monkeypatch):
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        await db.billing_holds.insert_one({"id": "dlr-DA", "active": True, "reason": "unpaid", "invoice_id": "inv-1",
                                           "since": "2026-12-21T07:00:00+00:00"})
        a = auth(tokens["admin"])
        pay = lambda body: api.post("/api/admin/billing/invoices/inv-1/payments", headers=a, json=body)  # noqa: E731
        out = {"too much": (await pay({"amount_cents": 20000, "paid_on": "2026-12-10", "reference": "EFT 1"})).status_code,
               "future": (await pay({"amount_cents": 100, "paid_on": "2099-01-01", "reference": "EFT 1"})).status_code,
               "bad": (await pay({"amount_cents": 0, "paid_on": "2026-12-10", "reference": "EFT 1"})).status_code,
               "part": (await pay({"amount_cents": 5000, "paid_on": "2026-12-10", "reference": "EFT 1"})).json()}
        out["again"] = (await pay({"amount_cents": 5000, "paid_on": "2026-12-10", "reference": "eft 1"})).status_code
        out["held after part"] = await suspension.on_hold("DA")
        out["rest"] = (await pay({"amount_cents": 6500, "paid_on": "2026-12-11", "reference": "EFT 2"})).json()
        out["after"] = (await pay({"amount_cents": 1, "paid_on": "2026-12-11", "reference": "EFT 3"})).status_code
        out["held after full"] = await suspension.on_hold("DA")
        out["invoice"] = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1, "paid_cents": 1, "lago_mark": 1})
        out["payments"] = await db.billing_payments.count_documents({"invoice_id": "inv-1"})
        out["detail"] = (await api.get("/api/admin/billing/invoices/inv-1", headers=a)).json()
        async with fake.lago() as lago:
            await dunning.mark_paid(lago)
            await dunning.mark_paid(lago)
        out["marked"] = (await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "lago_mark": 1}))["lago_mark"]
        out["mail"] = await outbox(db)
        return out

    out = with_app(monkeypatch, scenario)
    assert (out["too much"], out["future"], out["bad"], out["again"], out["after"]) == (400, 400, 422, 409, 409)
    assert out["part"]["invoice"] == {"id": "inv-1", "state": "open", "paid_cents": 5000, "total_cents": 11500}
    assert out["held after part"] is True and out["held after full"] is False
    assert out["rest"]["invoice"]["state"] == "paid" and out["payments"] == 2
    assert out["invoice"] == {"state": "paid", "paid_cents": 11500, "lago_mark": "pending"}
    assert [p["reference"] for p in out["detail"]["payments"]] == ["EFT 1", "EFT 2"] and out["detail"]["hold"] is None
    assert fake.marked == [("inv-1", "succeeded")] and out["marked"] == "done"      # told once, the unlicensed way
    subjects = sorted(r["payload"]["subject"] for r in out["mail"] if r["to"] == "pay@a.example")
    assert subjects == ["Payment received for TradeApp invoice TRA-inv-1", "Payment received for TradeApp invoice TRA-inv-1",
                        "Your TradeApp account is active again"]
    html = " ".join(r["payload"]["html"] for r in out["mail"])
    assert "R50.00" in html and "R115.00 (including VAT of R15.00)" in html and "Lago" not in html


# ---------------------------------------------------------------- a payment reversed (#1615)

BASE = "/api/admin/billing/invoices/inv-1/payments"


async def _pay(api, a, amount, reference="EFT 1"):
    got = await api.post(BASE, headers=a, json={"amount_cents": amount, "paid_on": "2026-12-10", "reference": reference})
    assert got.status_code == 200, got.text
    return got.json()["id"]


async def _reverse(api, a, pid, reason="Wrong invoice"):
    return await api.post(f"{BASE}/{pid}/reverse", headers=a, json={"reason": reason})


def test_a_payment_recorded_by_mistake_is_reversed_everywhere_and_can_be_recorded_again(monkeypatch):
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        a, out = auth(tokens["admin"]), {}
        part, rest = await _pay(api, a, 5000), await _pay(api, a, 6500, "EFT 2")
        out["bad"] = [(await _reverse(api, a, rest, r)).status_code for r in ("", "   ")]
        out["wrong"] = [(await _reverse(api, a, "pay-none")).status_code,
                        (await api.post(f"/api/admin/billing/invoices/inv-9/payments/{rest}/reverse", headers=a,
                                        json={"reason": "Wrong"})).status_code]
        async with fake.lago() as lago:
            await dunning.mark_paid(lago)
            out["first"] = (await _reverse(api, a, rest)).json()
            out["twice"] = (await _reverse(api, a, rest)).status_code
            await dunning.mark_paid(lago)
            out["again"] = await _pay(api, a, 6500, "EFT 2")  # the same details: not taken for a repeat
            await dunning.mark_paid(lago)
            out["stale"] = (await _reverse(api, a, rest)).status_code  # asked for on a screen from before the new recording
            out["still"] = (await api.get("/api/admin/billing/invoices/inv-1", headers=a)).json()
            await _reverse(api, a, part, "Typed twice")
            await _reverse(api, a, out["again"])
            await dunning.mark_paid(lago)
        out["rest"] = rest
        out["row"] = (await api.get("/api/admin/billing/invoices/inv-1", headers=a)).json()
        out["listed"] = (await api.get("/api/admin/billing/invoices", headers=a)).json()["invoices"][0]
        await db.users.update_one({"id": "ua"}, {"$set": {"is_manager": True}})
        out["dealer"] = (await api.get("/api/billing/invoices/inv-1", headers=auth(tokens["a"]))).json()["invoice"]
        out["mail"] = await outbox(db)
        return out

    out = with_app(monkeypatch, scenario)
    assert out["bad"] == [422, 400] and out["wrong"] == [404, 404] and out["twice"] == 404
    assert out["first"]["invoice"] == {"id": "inv-1", "state": "open", "paid_cents": 5000, "total_cents": 11500}
    assert out["again"] != out["rest"] and out["stale"] == 404
    assert (out["still"]["invoice"]["state"], out["still"]["invoice"]["paid_cents"]) == ("paid", 11500)
    assert out["again"] in [p["id"] for p in out["still"]["payments"]]
    assert fake.marked == [("inv-1", s) for s in ("succeeded", "pending", "succeeded", "pending")]
    inv = out["row"]["invoice"]
    assert (inv["state"], inv["paid_cents"], inv["paid_at"], inv["lago_mark"]) == ("open", 0, None, "done")
    assert out["row"]["payments"] == []
    assert [(p["amount_cents"], p["reason"], p["reversed_by"]) for p in inv["reversed_payments"]] == [
        (6500, "Wrong invoice", "adm"), (5000, "Typed twice", "adm"), (6500, "Wrong invoice", "adm")]
    for seen in (out["listed"], out["dealer"]):  # why, and by whom, is on the admin's invoice only
        assert not {"reversed_payments", "reversals", "credits_back", "lago_unpaid_at", "chase_from"} & set(seen)
    client = [r["payload"] for r in out["mail"] if r["to"] == "pay@a.example"]
    subjects = Counter(p["subject"] for p in client)
    assert subjects == {"Payment received for TradeApp invoice TRA-inv-1": 3, "Payment reversed on TradeApp invoice TRA-inv-1": 3}
    html = " ".join(p["html"] for p in client if "reversed" in p["subject"])
    assert "R65.00" in html and "recorded by mistake" in html and "R115.00 is due on this invoice." in html
    assert "Wrong invoice" not in html and "Lago" not in html
    assert sum("Payment reversed on invoice" in r["payload"]["subject"] for r in out["mail"]) == 3  # the owner's


def _clock(monkeypatch, when):
    """`when[0]` is the time a payment is reversed."""
    real = dunning.next_daily
    monkeypatch.setattr(dunning, "next_daily", lambda now=None: real(now or when[0]))
    return when


def test_the_next_daily_run_is_todays_until_eight(monkeypatch):
    assert [dunning.next_daily(sast("2026-12-22", h)) for h in (7, 8, 15)] == ["2026-12-22", "2026-12-23", "2026-12-23"]


@pytest.mark.parametrize("held_before", [True, False])
def test_an_afternoon_reversal_is_not_chased_before_the_next_scheduled_run(monkeypatch, held_before):
    """The jobs loop wakes at once to tell Lago, and runs the daily steps on every pass after 08:00."""
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        a, clock, out = auth(tokens["admin"]), _clock(monkeypatch, [sast("2026-12-22", 12)]), []
        if held_before:
            await dunning.daily(sast("2026-12-21"))
        pid = await _pay(api, a, 11500)
        out.append((await api.get("/api/admin/billing/invoices/inv-1", headers=a)).json()["reversal"])
        await _reverse(api, a, pid)
        for when in (sast("2026-12-22", 12), sast("2026-12-22", 23), sast("2026-12-23", 7), sast("2026-12-23", 8)):
            clock[0] = when
            await dunning.daily(when)
            suspension.forget()
            out.append(await suspension.on_hold("DA"))
        return out

    assert with_app(monkeypatch, scenario) == [{"reopens": True, "credits": None, "hold": True}, False, False, False, True]


def test_with_two_invoices_overdue_the_reopened_one_holds_again_whichever_lifted_it(monkeypatch):
    """Paying A left the hold for B, and paying B lifted it. Reversing A must not leave the payer active for ever."""
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        await open_invoice(db, "inv-2")
        a, out = auth(tokens["admin"]), []
        _clock(monkeypatch, [sast("2026-12-21", 12)])

        async def held():
            suspension.forget()
            out.append(await suspension.on_hold("DA"))

        await dunning.daily(sast("2026-12-21"))
        pid = await _pay(api, a, 11500)
        await held()
        await invoices.record_payment("inv-2", 11500, "2026-12-21", "EFT B", {"id": "adm"})
        await held()
        await _reverse(api, a, pid)
        await dunning.daily(sast("2026-12-22"))
        await held()
        # An admin's own lift is final for the invoices overdue then, whatever is paid and reversed on them later.
        assert (await api.post("/api/admin/billing/payers/dlr-DA/reinstate", headers=a)).status_code == 200
        pid = await _pay(api, a, 11500)
        out.append((await api.get("/api/admin/billing/invoices/inv-1", headers=a)).json()["reversal"]["hold"])
        await _reverse(api, a, pid)
        await dunning.daily(sast("2026-12-23"))
        await held()
        return out

    assert with_app(monkeypatch, scenario) == [True, False, True, False, False]


def test_a_hold_the_reversed_payment_lifted_comes_back_at_the_next_daily_check(monkeypatch):
    """And the client is told again. One an admin lifted stays off, whatever is paid and reversed later."""
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        a, out = auth(tokens["admin"]), []

        async def held():
            suspension.forget()
            out.append(await suspension.on_hold("DA"))

        _clock(monkeypatch, [sast("2026-12-21", 12)])
        await dunning.daily(sast("2026-12-21"))
        await held()
        pid = await _pay(api, a, 11500)
        await held()
        await _reverse(api, a, pid)
        await held()  # not at once: the right payment is usually recorded next
        await dunning.daily(sast("2026-12-22"))
        await held()
        assert (await api.post("/api/admin/billing/payers/dlr-DA/reinstate", headers=a)).status_code == 200
        await _reverse(api, a, await _pay(api, a, 11500))
        await dunning.daily(sast("2026-12-23"))
        await held()
        return out, sum("is on hold" in r["payload"]["subject"] and r["to"] == "pay@a.example" for r in await outbox(db))

    assert with_app(monkeypatch, scenario) == ([True, False, False, True, False], 2)


@pytest.mark.parametrize("told", ["before Lago is told", "while Lago refuses", "after Lago is told"])
def test_a_late_paid_message_from_lago_never_undoes_a_reversal_but_a_new_payment_there_counts(monkeypatch, told):
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await post(api, "invoice.created", lago_invoice())
        a = auth(tokens["admin"])
        pid = await _pay(api, a, 11500)
        async with fake.lago() as lago:
            await dunning.mark_paid(lago)
            await _reverse(api, a, pid)

            async def put(method, path, body=None, **kw):
                if method == "GET":  # what it has after refusing: still paid
                    return {"invoice": {"payment_status": "succeeded", "updated_at": "2026-12-10T07:00:00Z"}}
                assert body["invoice"]["payment_status"] == "pending"
                if told == "while Lago refuses":
                    raise lago_client.LagoRefused("HTTP 405")
                return {"invoice": {"updated_at": "2026-12-10T09:00:00Z"}}
            if told != "before Lago is told":
                lago.ok = put
                await dunning.mark_paid(lago)
        await post(api, "invoice.payment_status_updated", _partial(payment_status="succeeded", updated="2026-12-10T08:00:00Z"))
        late = (await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1}))["state"]
        await post(api, "invoice.payment_status_updated", _partial(payment_status="succeeded", updated="2026-12-11T08:00:00Z"))
        new = (await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1}))["state"]
        return late, new, sum(":unpaid-refused:" in r["id"] for r in await outbox(db))

    late, new, owner = with_app(monkeypatch, scenario)
    assert late == "open" and new == ("paid" if told == "after Lago is told" else "open")
    assert owner == (1 if told == "while Lago refuses" else 0)


@pytest.mark.parametrize("acked, message", [("2026-12-10T09:00:00Z", "2026-12-10T09:00:00Z"), ("", "2026-12-10T09:00:00Z")])
@pytest.mark.parametrize("lago_has", ["pending", "succeeded"])
def test_a_paid_message_that_cant_be_dated_after_the_reversal_is_asked_of_lago(monkeypatch, acked, message, lago_has):
    """The same time as Lago's answer to the reversal, or no time in that answer: nothing is paid until Lago says so."""
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await post(api, "invoice.created", lago_invoice())
        a, row = auth(tokens["admin"]), lambda: db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1, "lago_mark": 1})
        pid = await _pay(api, a, 11500)
        async with fake.lago() as lago:
            await dunning.mark_paid(lago)
            await _reverse(api, a, pid)
            ok = lago.ok

            async def put(*args, **kw):
                await ok(*args, **kw)
                return {"invoice": {"updated_at": acked} if acked else {}}
            lago.ok = put
            await dunning.mark_paid(lago)
            lago.ok = ok
            await post(api, "invoice.payment_status_updated", _partial(payment_status="succeeded", updated=message))
            out = [await row(), await dunning.pending_lago()]
            fake.invoices["inv-1"] = lago_invoice(payment_status=lago_has, updated=message)
            await db.billing_invoices.update_one({"id": "inv-1"}, {"$set": {"check": "done"}})
            await dunning.verify(lago)
        return [*out, await row(), await dunning.pending_lago()]

    settled = {"state": "paid" if lago_has == "succeeded" else "open", "lago_mark": "done"}
    assert with_app(monkeypatch, scenario) == [{"state": "open", "lago_mark": "verify"}, True, settled, False]


@pytest.mark.parametrize("corrected", ["2026-12-11T08:00:00Z", "2026-12-10T07:00:00Z"])
def test_after_a_correction_by_hand_in_lago_a_payment_there_counts_again(monkeypatch, corrected):
    """Lago refused to show the invoice unpaid; the owner did it there, later or in the same second as the paid copy."""
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await post(api, "invoice.created", lago_invoice())
        a, out = auth(tokens["admin"]), []

        async def row():
            r = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1, "lago_mark": 1})
            out.append((r["state"], r["lago_mark"]))

        async def message(status, when):
            await post(api, "invoice.payment_status_updated", _partial(payment_status=status, updated=when))
            await row()
        pid = await _pay(api, a, 11500)
        async with fake.lago() as lago:
            await dunning.mark_paid(lago)
            await _reverse(api, a, pid)
            ok = lago.ok

            async def refuse(method, path, body=None, **kw):
                if method == "PUT":
                    raise lago_client.LagoRefused("HTTP 405")
                return await ok(method, path, body, **kw)
            lago.ok = refuse
            fake.invoices["inv-1"] = lago_invoice(payment_status="succeeded", updated="2026-12-10T07:00:00Z")
            await dunning.mark_paid(lago)
            await row()
            await message("pending", "2026-12-10T06:00:00Z")  # from before the payment: no correction
            fake.invoices["inv-1"] = lago_invoice(updated=corrected)
            await message("pending", corrected)
            await dunning.verify(lago)
            await row()
        await message("succeeded", "2026-12-12T08:00:00Z")
        return out

    assert with_app(monkeypatch, scenario) == [("open", "refused"), ("open", "refused"), ("open", "verify"), ("open", "done"), ("paid", "done")]


T9, T10, T11 = (f"2026-12-10T09:00:{s:02d}Z" for s in (9, 10, 11))


def _timed(monkeypatch, steps, refuse=False):
    """A credit invoice's payment (10 credits), told to Lago (09:00:09) and reversed; then `steps(ctx)`. Lago's own state is
    `ctx.now`, `ctx.on["GET" | "PUT"]` runs once after Lago has worked out that answer and before TradeApp has it, and
    ctx.message() delivers a webhook. It answers below the real client, so the client's own retries show in `ctx.calls`. Returns (state, mark, credits) and how many times the client was thanked."""
    from types import SimpleNamespace

    import docstore
    from billing import credits
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await docstore.prepare(db, credits.TABLES)
        asked = await credits.request("dlr-DA", {"id": "b1", "name": "Ten", "credits": 10, "price_cents": 10000}, "ua")
        await open_invoice(db, credit_request=asked["id"], credits=10)
        a = auth(tokens["admin"])
        ctx = SimpleNamespace(now=("succeeded", T9), on={}, calls=[], db=db)

        async def message(status, at):
            await post(api, "invoice.payment_status_updated", _partial(payment_status=status, updated=at))
        ctx.message = message

        async def answer(request):
            method = request.method
            ctx.calls.append(method)
            if method == "PUT":
                if refuse:
                    return httpx.Response(405, json={"status": 405})
                ctx.now = (json.loads(request.content)["invoice"]["payment_status"], T10)
            got = {"invoice": lago_invoice(payment_status=ctx.now[0], updated=ctx.now[1])}
            if method in ctx.on:
                got = await ctx.on.pop(method)() or got
            return got if isinstance(got, httpx.Response) else httpx.Response(200, json=got)
        pid = await _pay(api, a, 11500)
        async with fake.lago() as lago:
            await dunning.mark_paid(lago)
            assert (await _reverse(api, a, pid)).json()["credits_taken"] == 10
            lago._http._transport, ctx.lago = httpx.MockTransport(answer), lago

            async def run():
                await dunning.mark_paid(lago)
                await dunning.verify(lago)
            ctx.run = run
            await steps(ctx)
        r = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1, "lago_mark": 1})
        thanks = [x["id"] for x in await outbox(db) if ":paid:" in x["id"] and ":r1:" in x["id"] and ":owner:" not in x["id"]]
        return (r["state"], r["lago_mark"], await credits.balance("dlr-DA")), len(thanks)

    return with_app(monkeypatch, scenario)


@pytest.mark.parametrize("message_at", [T11, T10, ""])
def test_an_answer_from_lago_that_a_payment_overtook_is_not_used(monkeypatch, message_at):
    """Lago is asked and reads "pending"; the customer pays and that webhook lands before the answer does."""
    async def steps(ctx):
        async def undated():
            return {"invoice": {}}
        ctx.on["PUT"] = undated
        await ctx.run()
        await ctx.message("succeeded", T9)  # nothing says from when it is unpaid, so Lago is asked

        async def paid():
            ctx.now = ("succeeded", T11)
            await ctx.message("succeeded", message_at)
        ctx.on["GET"] = paid
        await dunning.verify(ctx.lago)
        assert (await ctx.db.billing_invoices.find_one({"id": "inv-1"}))["lago_mark"] == "verify"
        await ctx.run()
        await ctx.run()

    assert _timed(monkeypatch, steps) == (("paid", "done", 10), 1)


@pytest.mark.parametrize("own_message_first", [True, False])
def test_a_payment_arriving_while_lago_answers_the_reversal_is_kept(monkeypatch, own_message_first):
    async def steps(ctx):
        async def paid():
            if own_message_first:
                await ctx.message("pending", T10)
            ctx.now = ("succeeded", T11)
            await ctx.message("succeeded", T11)
        ctx.on["PUT"] = paid
        await ctx.run()

    assert _timed(monkeypatch, steps) == (("paid", "done", 10), 1)


def test_an_old_paid_message_arriving_while_lago_answers_the_reversal_pays_nothing(monkeypatch):
    async def steps(ctx):
        async def late():
            await ctx.message("succeeded", T9)
        ctx.on["PUT"] = late
        await ctx.run()

    assert _timed(monkeypatch, steps) == (("open", "done", 0), 0)


async def _lose_the_answer(ctx, how=httpx.ReadTimeout):
    """Lago takes the reversal, the customer pays there at once, and the answer to the reversal never arrives: the call
    times out, or this worker dies (any other error) and its claim runs out."""
    async def lost():
        ctx.now = ("succeeded", T11)
        raise how("lost")
    ctx.on["PUT"] = lost
    with pytest.raises(lago_client.LagoError if how is httpx.ReadTimeout else how):
        await dunning.mark_paid(ctx.lago)
    assert ctx.calls == ["GET", "PUT"]  # nothing is written again before a fresh read
    await ctx.db.billing_invoices.update_one({"id": "inv-1", "lago_mark": "sending"}, {"$set": {"lago_mark_until": ""}})


async def _asked_owner(ctx):
    return sum(":unpaid-refused:" in r["id"] for r in await outbox(ctx.db))


@pytest.mark.parametrize("how", [httpx.ReadTimeout, RuntimeError])
@pytest.mark.parametrize("message_first", [True, False])
def test_a_retry_after_a_lost_answer_never_takes_back_a_payment_made_since(monkeypatch, message_first, how):
    """Telling Lago "pending" again would undo the new payment. Without its "pending" message yet, the owner is asked; when
    it comes, the payment counts."""
    async def steps(ctx):
        await _lose_the_answer(ctx, how)
        if message_first:
            await ctx.message("pending", T10)
        await ctx.run()
        assert ctx.calls.count("PUT") == 1
        assert await _asked_owner(ctx) == (0 if message_first else 1)
        if not message_first:
            await ctx.message("pending", T10)
            await ctx.run()

    assert _timed(monkeypatch, steps) == (("paid", "done", 10), 1)


@pytest.mark.parametrize("message", [T10, T9, None])
@pytest.mark.parametrize("read", ["no time", "same second", "refused"])
def test_a_retry_that_cant_tell_never_sends_the_reversal_again(monkeypatch, read, message):
    """After a lost answer Lago's copy may have no time, the time of the reversed payment, or not be readable. With proof
    that Lago showed the invoice unpaid ("pending" from after the reversed payment) the new payment counts. Without it the
    owner is asked. A copy that can't be read says nothing, so it is read again."""
    async def steps(ctx):
        await _lose_the_answer(ctx)
        if message:
            await ctx.message("pending", message)

        async def inconclusive():
            return httpx.Response(401, json={"status": 401}) if read == "refused" else {"invoice": {
                "payment_status": "succeeded", **({"updated_at": T9} if read == "same second" else {})}}
        ctx.on["GET"] = inconclusive
        if read == "refused":
            with pytest.raises(lago_client.LagoRefused):
                await dunning.mark_paid(ctx.lago)
            r = await ctx.db.billing_invoices.find_one({"id": "inv-1"})
            assert (r["state"], r["lago_mark"], await _asked_owner(ctx)) == ("open", "pending", 0)
        await ctx.run()
        await ctx.run()
        assert ctx.calls.count("PUT") == 1
        assert await _asked_owner(ctx) == (0 if message == T10 else 1)

    assert _timed(monkeypatch, steps) == ((("paid", "done", 10), 1) if message == T10 else (("open", "refused", 0), 0))


def test_a_payment_told_to_lago_is_not_repeated_by_the_client_after_a_lost_answer(monkeypatch):
    """It may be reversed here by then: the next pass reads what is true now."""
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db)
        await open_invoice(db)
        await _pay(api, auth(tokens["admin"]), 11500)
        calls = []

        async def lost(request):
            calls.append(request.method)
            raise httpx.ReadTimeout("lost")
        async with fake.lago() as lago:
            lago._http._transport = httpx.MockTransport(lost)
            with pytest.raises(lago_client.LagoError):
                await dunning.mark_paid(lago)
        return calls, (await db.billing_invoices.find_one({"id": "inv-1"}))["lago_mark"]

    assert with_app(monkeypatch, scenario) == (["PUT"], "pending")


@pytest.mark.parametrize("order", [("pending", "succeeded"), ("succeeded", "pending")])
def test_a_correction_by_hand_and_the_payment_after_it_count_in_either_order(monkeypatch, order):
    async def steps(ctx):
        await ctx.run()
        await ctx.message("succeeded", "2026-12-10T09:00:08Z")  # from before the reversal: never a payment
        await ctx.run()
        r = await ctx.db.billing_invoices.find_one({"id": "inv-1"})
        assert (r["state"], r["lago_mark"]) == ("open", "refused")
        ctx.now = ("succeeded", T11)
        for status in order:
            await ctx.message(status, {"pending": T10, "succeeded": T11}[status])
        await ctx.run()

    assert _timed(monkeypatch, steps, refuse=True) == (("paid", "done", 10), 1)


@pytest.mark.parametrize("waived", [True, False])
def test_paying_the_invoice_that_caused_a_hold_lifts_it_unless_another_would_hold_too(monkeypatch, waived):
    """An invoice whose hold an admin lifted never causes one again, so it doesn't keep the next one either."""
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        a = auth(tokens["admin"])
        await dunning.daily(sast("2026-12-21"))
        if waived:
            assert (await api.post("/api/admin/billing/payers/dlr-DA/reinstate", headers=a)).status_code == 200
        await open_invoice(db, "inv-2")
        await dunning.daily(sast("2026-12-22"))
        suspension.forget()
        held = await suspension.on_hold("DA")
        await invoices.record_payment("inv-2", 11500, "2026-12-22", "EFT B", {"id": "adm"})
        suspension.forget()
        return held, await suspension.on_hold("DA")

    assert with_app(monkeypatch, scenario) == (True, not waived)


def test_a_refusal_overtaken_by_a_new_payment_asks_the_owner_for_nothing(monkeypatch):
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db)
        await open_invoice(db)
        a = auth(tokens["admin"])
        pid = await _pay(api, a, 11500)
        async with fake.lago() as lago:
            await dunning.mark_paid(lago)
            await _reverse(api, a, pid)

            async def refuse(method, path, body=None, **kw):
                if method == "GET":
                    return {"invoice": {"payment_status": "succeeded", "updated_at": "2026-12-10T07:00:00Z"}}
                await _pay(api, a, 11500, "The right one")
                raise lago_client.LagoRefused("HTTP 405")
            lago.ok = refuse
            await dunning.mark_paid(lago)
        inv = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1, "lago_mark": 1})
        return inv, sum(":unpaid-refused:" in r["id"] for r in await outbox(db))

    assert with_app(monkeypatch, scenario) == ({"state": "paid", "lago_mark": "pending"}, 0)


def test_a_payment_reversed_while_lago_is_being_told_is_still_told_to_lago(monkeypatch):
    fake = Lago()

    async def scenario(api, tokens, db):
        await bill(db)
        await open_invoice(db)
        a = auth(tokens["admin"])
        pid = await _pay(api, a, 11500)
        async with fake.lago() as lago:
            ok = lago.ok

            async def meanwhile(*args, **kw):
                lago.ok = ok
                assert (await _reverse(api, a, pid)).status_code == 200
                return await ok(*args, **kw)
            lago.ok = meanwhile
            await dunning.mark_paid(lago)
            waiting = await dunning.pending_lago()
            await dunning.mark_paid(lago)
        return waiting, fake.marked

    assert with_app(monkeypatch, scenario) == (True, [("inv-1", "succeeded"), ("inv-1", "pending")])


def test_a_part_payment_taken_off_an_invoice_lago_reported_paid_leaves_it_paid(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db)
        await post(api, "invoice.created", lago_invoice())
        a = auth(tokens["admin"])
        pid = await _pay(api, a, 5000)
        await post(api, "invoice.payment_status_updated", _partial(payment_status="succeeded", updated="2026-12-10T08:00:00Z"))
        told = (await api.get("/api/admin/billing/invoices/inv-1", headers=a)).json()["reversal"]
        return told, (await _reverse(api, a, pid)).json()["invoice"]

    assert with_app(monkeypatch, scenario) == ({"reopens": False, "credits": None, "hold": False},
                                               {"id": "inv-1", "state": "paid", "paid_cents": 0, "total_cents": 11500})


# ---------------------------------------------------------------- reminders and holds

def test_reminders_go_on_the_7th_and_the_14th_once_each(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await db.users.insert_one({"id": "um", "email": "Boss@A.example", "role": "dealer", "dealership_id": "DA",
                                   "is_manager": True, "active": True})
        await db.users.insert_one({"id": "ux", "email": "gone@a.example", "role": "dealer", "dealership_id": "DA",
                                   "is_manager": True, "active": False})
        await open_invoice(db)
        seen = {}
        for label, when in (("6th", sast("2026-12-06")), ("7th early", sast("2026-12-07", 7)), ("7th", sast("2026-12-07")),
                            ("7th again", sast("2026-12-07", 15)), ("10th", sast("2026-12-10")), ("14th", sast("2026-12-14")),
                            ("15th", sast("2026-12-15"))):
            await dunning.daily(when)
            seen[label] = sorted((r["to"], r["payload"]["subject"]) for r in await outbox(db) if ":summary:" not in r["id"])
        return seen

    seen = with_app(monkeypatch, scenario)
    due = "Your TradeApp invoice TRA-inv-1 is due today"
    overdue = "Your TradeApp invoice TRA-inv-1 is overdue"
    assert seen["6th"] == seen["7th early"] == []
    assert seen["7th"] == [("boss@a.example", due), ("pay@a.example", due)] == seen["7th again"] == seen["10th"]
    assert seen["14th"] == sorted([("boss@a.example", due), ("pay@a.example", due), ("boss@a.example", overdue),
                                   ("pay@a.example", overdue),
                                   ("owner@tradeapp.example", "Invoice TRA-inv-1 is overdue (dlr-DA)")]) == seen["15th"]


def test_a_reminder_after_a_part_payment_asks_for_what_is_still_due(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db, "part", paid_cents=5000)
        await open_invoice(db, "none", payer="dlr-DB")
        for day in ("2026-12-07", "2026-12-14", "2026-12-21"):
            await dunning.daily(sast(day))
        return {f"{'owner-' if 'owner' in r['id'] else ''}{kind}:{inv}": r["payload"]["html"] for r in await outbox(db)
                for kind in ("due", "overdue", "suspended") for inv in ("part", "none") if f":{kind}:{inv}" in r["id"]}

    sent = with_app(monkeypatch, scenario)
    kinds = ["due", "overdue", "suspended", "owner-overdue", "owner-suspended"]
    assert sorted(k for k in sent if k.endswith(":part")) == sorted(f"{k}:part" for k in kinds)
    for k in kinds:
        assert "We have received R50.00, so R65.00 is still due." in sent[f"{k}:part"], k
        assert "received" not in sent.get(f"{k}:none", ""), k  # nothing paid: the words stay as they were
    assert "is not paid in full yet." in sent["overdue:part"] and "still unpaid" not in sent["overdue:part"]


def test_an_invoice_for_nothing_thanks_nobody_for_a_payment(monkeypatch):
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await post(api, "invoice.created", lago_invoice(total=0, vat=0, payment_status="succeeded"))
        row = await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1})
        return row["state"], [r["payload"]["subject"] for r in await outbox(db)]

    assert with_app(monkeypatch, scenario) == ("paid", [])


def test_a_payer_is_put_on_hold_14_days_after_the_due_date_group_or_dealership(monkeypatch):
    async def scenario(api, tokens, db):
        await db.dealer_groups.insert_one({"id": "G1", "name": "The Group", "dealership_ids": ["DA", "DB"]})
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        await bill(db, "grp-G1", mode="group", billing_email="pay@group.example")
        await bill(db, "dlr-DC")
        await open_invoice(db, "inv-g", "grp-G1")
        await open_invoice(db, "inv-c", "dlr-DC", due="2026-12-08")
        out = {}
        await dunning.daily(sast("2026-12-20"))
        out["20th"] = [await suspension.on_hold(d) for d in ("DA", "DB", "DC")]
        await dunning.daily(sast("2026-12-21"))
        suspension.forget()
        out["21st"] = [await suspension.on_hold(d) for d in ("DA", "DB", "DC")]
        await dunning.daily(sast("2026-12-22"))
        suspension.forget()
        out["22nd"] = [await suspension.on_hold(d) for d in ("DA", "DB", "DC")]
        # An admin lifts the group's hold: the next day's pass doesn't put it back for the same invoice.
        r = await api.post("/api/admin/billing/payers/grp-G1/reinstate", headers=auth(tokens["admin"]))
        out["lift"] = r.status_code
        await dunning.daily(sast("2026-12-23"))
        out["after lift"] = [await suspension.on_hold(d) for d in ("DA", "DB", "DC")]
        out["mail"] = sorted({r["payload"]["subject"] for r in await outbox(db) if "suspended" in r["id"] or "reinstated" in r["id"]})
        return out

    out = with_app(monkeypatch, scenario)
    assert out["20th"] == [False, False, False]
    assert out["21st"] == [True, True, False]                 # the group's invoice: both its dealerships
    assert out["22nd"] == [True, True, True]                  # the lone dealership's, due a day later
    assert out["lift"] == 200 and out["after lift"] == [False, False, True]
    assert out["mail"] == ["Account on hold: dlr-DC", "Account on hold: grp-G1", "Your TradeApp account is active again",
                           "Your TradeApp account is on hold"]


def test_voiding_the_overdue_invoice_lifts_its_hold(monkeypatch):
    """Not while another invoice is also past its hold date, and never a hold an admin set."""
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        await open_invoice(db, "inv-2")
        await dunning.daily(sast("2026-12-21"))
        out = []

        async def void(iid):
            await post(api, "invoice.voided", lago_invoice(iid, status="voided", updated="2026-12-21T10:00:00Z"))
            suspension.forget()
            out.append(await suspension.on_hold("DA"))
        await void("inv-1")
        await void("inv-2")
        mails = await outbox(db, "billing:reinstated")
        await open_invoice(db, "inv-3")
        await suspension.hold("dlr-DA", "admin", None, "adm")
        await void("inv-3")
        return out, mails

    held, mails = with_app(monkeypatch, scenario)
    assert held == [True, False, True] and [m["to"] for m in mails] == ["pay@a.example"]


@pytest.mark.parametrize("how", ["paid", "voided"])
def test_two_overdue_invoices_settled_at_the_same_moment_lift_the_hold(monkeypatch, how):
    """Each looks at the payer's other open invoices before the other's transaction has committed."""
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        await open_invoice(db, "inv-2")
        await dunning.daily(sast("2026-12-21"))
        held = await suspension.on_hold("DA")
        await webhooks.docstore.prepare(db, (webhooks.DELIVERIES, *invoices.TABLES))  # set up first, so nothing else makes them queue
        real, reads, both = invoices.overdue_for_hold, [], asyncio.Event()

        async def overdue(*a, **k):
            found = await real(*a, **k)
            reads.append(found)
            if len(reads) == 2:
                both.set()
            try:  # the first waits for the second to read too, as long as nothing makes that one queue
                await asyncio.wait_for(both.wait(), 1)
            except asyncio.TimeoutError:
                pass
            return found
        monkeypatch.setattr(invoices, "overdue_for_hold", overdue)

        async def settle(iid):
            if how == "paid":
                await invoices.record_payment(iid, 11500, "2026-12-21", f"EFT {iid}", {"id": "adm"})
            else:
                await post(api, "invoice.voided", lago_invoice(iid, status="voided", updated="2026-12-21T10:00:00Z"))
        await asyncio.gather(settle("inv-1"), settle("inv-2"))
        suspension.forget()
        states = [r["state"] for r in await db.billing_invoices.find({}, {"_id": 0, "state": 1}).to_list(None)]
        return held, await suspension.on_hold("DA"), states, len(await outbox(db, "billing:reinstated"))

    state = {"paid": "paid", "voided": "void"}[how]
    assert with_app(monkeypatch, scenario) == (True, False, [state, state], 1)


@pytest.mark.parametrize("by_hand", [False, True])
@pytest.mark.parametrize("day, step", [("2026-12-07", "due"), ("2026-12-14", "overdue"), ("2026-12-21", "suspended")])
@pytest.mark.parametrize("how", ["paid", "voided"])
def test_an_invoice_settled_while_the_daily_job_runs_gets_no_reminder_and_no_hold(monkeypatch, how, day, step, by_hand):
    """The job has listed the open invoices; a payment or a void commits before it reaches this one. A hold an admin set
    stays as it is."""
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        if by_hand:
            await suspension.hold("dlr-DA", "admin", None, "adm")
        real, listed = dunning._dun, []

        async def settled_first(invoice_id, *rest):
            listed.append(invoice_id)
            await post(api, *(("invoice.payment_status_updated", lago_invoice(payment_status="succeeded", updated=f"{day}T10:00:00Z"))
                              if how == "paid" else ("invoice.voided", lago_invoice(status="voided", updated=f"{day}T10:00:00Z"))))
            await real(invoice_id, *rest)
        monkeypatch.setattr(dunning, "_dun", settled_first)
        await dunning.daily(sast(day))
        suspension.forget()
        hold = await suspension.state("dlr-DA")
        state = (await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "state": 1}))["state"]
        return listed, state, (hold or {}).get("reason"), await outbox(db, f"billing:{step}")

    assert with_app(monkeypatch, scenario) == (["inv-1"], {"paid": "paid", "voided": "void"}[how], "admin" if by_hand else None, [])


@pytest.mark.parametrize("how", ["paid", "voided"])
def test_a_settlement_that_starts_during_the_hold_waits_and_lifts_it(monkeypatch, how):
    """The other order: the job holds the invoice's lock when the payment or the void arrives."""
    async def scenario(api, tokens, db):
        await bill(db, billing_email="pay@a.example")
        await open_invoice(db)
        await webhooks.docstore.prepare(db, (webhooks.DELIVERIES, *invoices.TABLES))
        real, tasks = dunning._suspend, []

        async def settle():
            if how == "paid":
                await invoices.record_payment("inv-1", 11500, "2026-12-21", "EFT 1", {"id": "adm"})
            else:
                await post(api, "invoice.voided", lago_invoice(status="voided", updated="2026-12-21T10:00:00Z"))

        async def suspend(inv):
            tasks.append(asyncio.create_task(settle(), context=contextvars.Context()))  # a request of its own, not in this transaction
            done, _ = await asyncio.wait(tasks, timeout=0.5)
            assert not done  # it waits for the job's transaction to end
            await real(inv)
        monkeypatch.setattr(dunning, "_suspend", suspend)
        await dunning.daily(sast("2026-12-21"))
        await asyncio.gather(*tasks)
        suspension.forget()
        return await suspension.on_hold("DA"), len(await outbox(db, "billing:reinstated"))

    assert with_app(monkeypatch, scenario) == (False, 1)


def test_an_admin_can_put_on_hold_and_lift_by_hand(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["admin"])
        out = [(await api.post("/api/admin/billing/payers/dlr-DA/suspend", headers=a)).status_code,
               (await api.post("/api/admin/billing/payers/dlr-DA/suspend", headers=a)).status_code,
               await suspension.on_hold("DA"),
               (await api.post("/api/admin/billing/payers/dlr-nobody/suspend", headers=a)).status_code,
               (await api.post("/api/admin/billing/payers/bogus/suspend", headers=a)).status_code,
               (await api.post("/api/admin/billing/payers/dlr-DA/reinstate", headers=a)).status_code,
               await suspension.on_hold("DA"),
               (await api.post("/api/admin/billing/payers/dlr-DA/reinstate", headers=a)).status_code]
        return out

    assert with_app(monkeypatch, scenario) == [200, 409, True, 404, 400, 200, False, 409]


def test_a_client_says_who_is_on_hold_and_a_deleted_ones_hold_can_be_lifted(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["admin"])
        await db.dealer_groups.insert_one({"id": "G1", "name": "The Group", "dealership_ids": ["DA"]})
        for p in ("grp-G1", "dlr-DA", "dlr-DB"):
            assert (await api.post(f"/api/admin/billing/payers/{p}/suspend", headers=a)).status_code == 200
        held = {c["id"]: c["on_hold"] for c in (await api.get("/api/admin/billing/clients", headers=a)).json()["clients"]}
        await db.dealer_groups.delete_one({"id": "G1"})
        await db.dealerships.delete_one({"id": "DB"})
        gone = [(await api.post(f"/api/admin/billing/payers/{p}/reinstate", headers=a)).status_code
                for p in ("grp-G1", "dlr-DB", "dlr-DB", "bogus")]
        return held, gone, [h["id"] async for h in db.billing_holds.find({"active": True}, {"_id": 0, "id": 1})]

    held, gone, left = with_app(monkeypatch, scenario)
    assert held == {"grp-G1": ["grp-G1", "dlr-DA"], "dlr-DB": ["dlr-DB"]}
    assert gone == [200, 200, 409, 400] and left == ["dlr-DA"]


# ---------------------------------------------------------------- what a held dealership can do

def test_a_held_dealership_can_view_but_not_submit_order_cover_or_download(monkeypatch):
    _on(monkeypatch)

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "sub-a", "reference": "TA-1", "dealership_id": "DA", "dealer_id": "ua",
                                         "status": "pending", "vin": "WVWZZZ1KZAW000001", "created_at": RECENT})
        await db.billing_holds.insert_one({"id": "dlr-DA", "active": True, "reason": "unpaid", "since": RECENT})
        h = auth(tokens["a"])
        out = {
            "submit": await api.post("/api/submissions", headers=h, json={}),
            "resubmit": await api.post("/api/submissions/sub-a/resubmit", headers=h, json={}),
            "report order": await api.post("/api/submissions/sub-a/reports", headers=h, json={"type": "porsche_vin"}),
            "vin order": await api.post("/api/vin-reports/order", headers=h, json=PORSCHE),
            "history lookup": await api.post("/api/kredo/vin-history", headers=h, json={"vin": "WVWZZZ1KZAW000001"}),
            "give cover": await api.post("/api/submissions/sub-b/covers", headers=h, json={"price_zar": 100000}),
            "decline cover": await api.post("/api/cover/submissions/sub-b/decline", headers=h, json={}),
            "trust report": await api.get("/api/submissions/sub-a/valuation.pdf", headers=h),
            "report pdf": await api.get("/api/submissions/sub-a/reports/porsche_vin.pdf", headers=h),
            "vin pdf": await api.get("/api/vin-reports/o-1/pdf", headers=h),
            "pdf link": await api.post("/api/auth/download-grant", headers=h, json={"path": "/api/submissions/sub-a/valuation.pdf"}),
            "own invoice details link": await api.post("/api/auth/download-grant", headers=h,
                                                       json={"path": "/api/my-dealership/invoice-details.pdf"}),
            "view car": await api.get("/api/submissions/sub-a", headers=h),
            "list cars": await api.get("/api/submissions/my", headers=h),
            "own invoice details": await api.get("/api/my-dealership/invoice-details.pdf", headers=h),
            "record outcome": await api.patch("/api/submissions/sub-a/deal", headers=h, json={"dealer_offer_zar": 250000}),
            "decline a cover on own car": await api.post("/api/submissions/sub-a/covers/c-1/decline", headers=h, json={}),
            "other dealer orders": await api.post("/api/vin-reports/order", headers=auth(tokens["b"]), json=PORSCHE),
        }
        return {k: (r.status_code, r.json().get("detail") if r.headers.get("content-type", "").startswith("application/json") else None)
                for k, r in out.items()}

    out = run(monkeypatch, scenario)
    blocked = ("submit", "resubmit", "report order", "vin order", "history lookup", "give cover", "decline cover",
               "trust report", "report pdf", "vin pdf", "pdf link")
    assert {k: out[k] for k in blocked} == {k: (402, config.HOLD_MESSAGE) for k in blocked}
    assert out["own invoice details link"][0] == 200  # a link for a download it may make is still given (#887)
    assert out["view car"][0] == 200 and out["list cars"][0] == 200
    assert out["own invoice details"][0] != 402 and out["other dealer orders"][0] == 200
    # Closing off a car already loaded stays open (owner, 11 Dec 2026).
    assert out["record outcome"][0] != 402 and out["decline a cover on own car"][0] != 402
    assert "Lago" not in config.HOLD_MESSAGE


def test_billing_off_changes_nothing(monkeypatch):
    for k in ("BILLING_ENABLED", "LAGO_API_URL", "LAGO_API_KEY"):
        monkeypatch.delenv(k, raising=False)
    import server
    # Only the read-only Operations status survives. No business or webhook routes.
    paths = server.app.openapi()["paths"]
    wall = "/api/operations/billing/wall"
    assert {p for p in paths if "/billing" in p} == {wall}
    assert set(paths[wall]) == {"get"}

    async def scenario(api, tokens, db):
        await db.billing_holds.insert_one({"id": "dlr-DA", "active": True, "reason": "unpaid", "since": RECENT})
        status = await api.get(wall + "?details=true", headers=auth(tokens["admin"]))
        assert status.status_code == 200
        assert set(status.json()) == {"enabled", "today"} and status.json()["enabled"] is False
        h = auth(tokens["a"])
        return ((await api.post("/api/vin-reports/order", headers=h, json=PORSCHE)).status_code,
                (await api.get("/api/billing/invoices", headers=h)).status_code,
                (await api.post(config.WEBHOOK_PATH, content=b"{}")).status_code,
                await suspension.on_hold("DA"))

    order, invoices_route, webhook, held = run(monkeypatch, scenario)
    assert order == 200 and invoices_route == 404 and webhook in (404, 405) and held is False


# ---------------------------------------------------------------- access

ADMIN_ROUTES = [("get", "/api/admin/billing/invoices", None), ("get", "/api/admin/billing/invoices/inv-1", None),
                ("post", "/api/admin/billing/invoices/inv-1/payments", {"amount_cents": 1, "paid_on": "2026-12-01", "reference": "x"}),
                ("get", "/api/admin/billing/overdue", None), ("post", "/api/admin/billing/payers/dlr-DA/suspend", None),
                ("post", "/api/admin/billing/payers/dlr-DA/reinstate", None),
                ("post", "/api/admin/billing/invoices/inv-1/payments/pay-none/reverse", {"reason": "Wrong invoice"})]


def test_invoice_payment_and_hold_routes_are_for_admins_only(monkeypatch):
    async def scenario(api, tokens, db):
        await open_invoice(db)
        out = {(who, m, p): (await api.request(m, p, headers=auth(tokens[who]), json=b)).status_code
               for who in ("a", "b") for m, p, b in ADMIN_ROUTES}
        out["anonymous"] = [(await api.request(m, p, json=b)).status_code for m, p, b in ADMIN_ROUTES]
        out["admin"] = [(await api.request(m, p, headers=auth(tokens["admin"]), json=b)).status_code for m, p, b in ADMIN_ROUTES]
        out["payments"] = await db.billing_payments.count_documents({})
        return out

    out = with_app(monkeypatch, scenario)
    assert {v for k, v in out.items() if isinstance(k, tuple)} == {403} and set(out["anonymous"]) <= {401, 403}
    assert out["admin"] == [200, 200, 200, 200, 200, 200, 404] and out["payments"] == 1  # the admin's only


def test_the_admin_list_is_the_newest_invoices_up_to_the_limit(monkeypatch):
    async def scenario(api, tokens, db):
        for n, issued in enumerate(("2026-11-01", "2026-12-01", None, "2026-12-01", "2026-10-01")):
            await open_invoice(db, f"i{n}", "dlr-DA")
            await db.billing_invoices.update_one({"id": f"i{n}"}, {"$set": {"issuing_date": issued}})
        return [[i["id"] for i in (await api.get(f"/api/admin/billing/invoices?limit={n}", headers=auth(tokens["admin"]))).json()["invoices"]]
                for n in (1, 3, 500)]

    assert with_app(monkeypatch, scenario) == [["i1"], ["i1", "i3", "i0"], ["i1", "i3", "i0", "i4", "i2"]]


def test_dealers_see_only_their_own_invoices_and_hold(monkeypatch):
    async def scenario(api, tokens, db):
        await open_invoice(db, "inv-a", "dlr-DA")
        await open_invoice(db, "inv-b", "dlr-DB")
        await open_invoice(db, "inv-g", "grp-G1")
        await open_invoice(db, "inv-v", "dlr-DA", state="void")
        await db.billing_invoices.update_one({"id": "inv-a"}, {"$set": {"lines": [
            {"type": "charge", "code": "vin_report", "name": "VIN report", "units": 1.0, "amount_cents": 2500, "vat_cents": 375}]}})
        await db.billing_holds.insert_one({"id": "dlr-DB", "active": True, "reason": "unpaid", "since": RECENT})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        not_manager = [(await api.get(p, headers=a)).status_code for p in ("/api/billing/invoices", "/api/billing/invoices/inv-a",
                                                                            "/api/billing/account")]
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_manager": True}})  # managers only (owner, 11 Dec)
        return {"not manager": not_manager, "a list": [i["id"] for i in (await api.get("/api/billing/invoices", headers=a)).json()["invoices"]],
                "a own": (await api.get("/api/billing/invoices/inv-a", headers=a)).json()["invoice"],
                "a other": (await api.get("/api/billing/invoices/inv-b", headers=a)).status_code,
                "a group": (await api.get("/api/billing/invoices/inv-g", headers=a)).status_code,
                "a void": (await api.get("/api/billing/invoices/inv-v", headers=a)).status_code,
                "a account": (await api.get("/api/billing/account", headers=a)).json(),
                "b account": (await api.get("/api/billing/account", headers=b)).json(),
                "admin": (await api.get("/api/billing/invoices", headers=auth(tokens["admin"]))).status_code,
                "anonymous": (await api.get("/api/billing/invoices")).status_code}

    out = with_app(monkeypatch, scenario)
    assert out["not manager"] == [403, 403, 403]
    assert out["a list"] == ["inv-a"] and out["a other"] == out["a group"] == out["a void"] == 404
    assert out["a own"]["lines"] == [{"name": "VIN report", "units": 1.0, "amount_cents": 2500, "vat_cents": 375}]
    assert "payer" not in out["a own"] and "lago_status" not in out["a own"]
    assert out["a account"]["on_hold"] is False and out["a account"]["outstanding"][0]["due_cents"] == 11500
    assert out["b account"]["on_hold"] is True and out["b account"]["message"] == config.HOLD_MESSAGE
    assert out["b account"]["how_to_pay"].startswith("EFT") and out["admin"] == 403 and out["anonymous"] in (401, 403)


# ---------------------------------------------------------------- the webhook endpoint in Lago

def test_the_webhook_endpoint_is_registered_once(monkeypatch):
    fake = Lago()
    monkeypatch.setenv("BILLING_WEBHOOK_URL", "https://dev.tradeapp.example/api/billing/lago/webhook")

    async def scenario(api, tokens, db):
        async with fake.lago() as lago:
            await dunning.register_webhook(lago)
            await dunning.register_webhook(lago)  # the same address: Lago isn't asked again
        return [m for m, p, _ in fake.calls if p.startswith("/webhook_endpoints")], fake.endpoints

    calls, endpoints = with_app(monkeypatch, scenario)
    assert calls == ["GET", "POST"] and len(endpoints) == 1
    assert endpoints[0]["event_types"] == list(webhooks.INVOICE_EVENTS)
    for bad in ("http://x.example/api/billing/lago/webhook", "https://x.example/other", "https://u:p@x.example/api/billing/lago/webhook"):
        monkeypatch.setenv("BILLING_WEBHOOK_URL", bad)
        assert config.webhook_url() == ""
