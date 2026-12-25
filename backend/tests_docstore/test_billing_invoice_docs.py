"""#892 (billing #862): each issued invoice's tax invoice PDF is built once, off the request path, kept out of the invoice
record, announced to the client, and served to the payer's managers (also on hold) and to admins. Postgres."""
import json

from billing import config, invoice_docs, invoices
from test_api_core import RECENT, auth
from test_billing_payments import outbox, with_app

SELLER = {"legal_name": "SAMPLE TradeApp (Pty) Ltd", "vat_number": "4000000000", "registration_number": "2026/000000/07",
          "address": "1 Sample Road, Sampletown"}
LINES = [{"type": "subscription", "code": "monthly", "name": "TradeApp monthly subscription", "units": 1.0,
          "amount_cents": 10000, "vat_cents": 1500}]


async def issued(db, inv_id="inv-1", payer="dlr-DA", subtotal=10000, **extra):
    await db.billing_invoices.insert_one({
        "id": inv_id, "number": f"TRA-{inv_id}", "payer": payer, "type": "subscription", "currency": "ZAR",
        "issuing_date": "2026-12-01", "due_date": "2026-12-07", "period_from": "2026-10-31T22:00:00Z",
        "period_to": "2026-11-30T21:59:59Z", "lines": LINES, "subtotal_cents": subtotal, "vat_cents": 1500,
        "total_cents": 11500, "paid_cents": 0, "state": "open", "check": "done", **extra})


def _seller(monkeypatch, value=SELLER):
    monkeypatch.setenv("BILLING_SELLER", json.dumps(value) if value else "")


def test_no_seller_details_no_tax_invoice_and_the_owner_is_told(monkeypatch):
    async def scenario(api, tokens, db):
        _seller(monkeypatch, {**SELLER, "vat_number": ""})
        await issued(db)
        built = await invoice_docs.build_missing()
        return built, await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0, "pdf_at": 1}), await outbox(db)

    built, inv, sent = with_app(monkeypatch, scenario)
    assert built == 0 and inv == {} and config.seller() is None
    assert [r["to"] for r in sent] == ["owner@tradeapp.example"] and "BILLING_SELLER" in json.dumps(sent[0]["payload"])


def test_an_invoice_is_drawn_once_kept_apart_announced_and_served(monkeypatch):
    async def scenario(api, tokens, db):
        _seller(monkeypatch)
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_manager": True}})
        await issued(db)
        await issued(db, "inv-bad", subtotal=9999)  # lines don't add up: never drawn
        await issued(db, "inv-wait")
        await db.billing_invoices.update_one({"id": "inv-wait"}, {"$set": {"check": "incomplete"}, "$unset": {"period_from": ""}})
        first, again = await invoice_docs.build_missing(), await invoice_docs.build_missing()
        a, b = auth(tokens["a"]), auth(tokens["b"])
        own = await api.get("/api/billing/invoices/inv-1/pdf", headers=a)
        await db.billing_holds.insert_one({"id": "dlr-DA", "active": True, "reason": "unpaid", "since": RECENT})
        from billing import suspension
        suspension.forget()
        held = await api.get("/api/billing/invoices/inv-1/pdf", headers=a)
        return {
            "built": (first, again),
            "inv": await db.billing_invoices.find_one({"id": "inv-1"}, {"_id": 0}),
            "bad": await db.billing_invoices.find_one({"id": "inv-bad"}, {"_id": 0, "pdf_error": 1, "pdf_at": 1}),
            "wait": await db.billing_invoices.find_one({"id": "inv-wait"}, {"_id": 0, "pdf_error": 1, "pdf_at": 1}),
            "kept": await db.billing_invoice_pdfs.count_documents({}),
            "sent": [(r["to"], r["payload"]["subject"]) for r in await outbox(db)],
            "own": (own.status_code, own.content[:5], own.headers.get("cache-control")),
            "held": held.status_code,
            "other": (await api.get("/api/billing/invoices/inv-1/pdf", headers=b)).status_code,
            "list": (await api.get("/api/billing/invoices", headers=a)).json()["invoices"][0],
            "admin": (await api.get("/api/admin/billing/invoices/inv-1/pdf", headers=auth(tokens["admin"]))).status_code,
            "not ready": (await api.get("/api/admin/billing/invoices/inv-bad/pdf", headers=auth(tokens["admin"]))).status_code,
        }

    out = with_app(monkeypatch, scenario)
    assert out["built"] == (1, 0) and out["kept"] == 1
    assert "pdf_at" in out["inv"] and "pdf" not in out["inv"]  # the stored PDF is never in the invoice record
    assert out["bad"]["pdf_error"] and "pdf_at" not in out["bad"]
    assert out["wait"] == {}  # still waiting for its period: not drawn, no error
    assert ("a@example.com", "Your TradeApp invoice TRA-inv-1") in out["sent"]
    assert any(subject.startswith("Invoice TRA-inv-bad could not be drawn") for _, subject in out["sent"])
    assert out["own"] == (200, b"%PDF-", "no-store") and out["held"] == 200 and out["other"] == 404
    assert "pdf_at" in out["list"] and out["admin"] == 200 and out["not ready"] == 404


def test_the_document_matches_the_stored_invoice():
    doc = invoice_docs.document({"number": "TRA-1", "issuing_date": "2026-12-01", "due_date": "2026-12-07",
                                 "period_from": "2026-10-31T22:00:00Z", "period_to": "2026-11-30T21:59:59Z",
                                 "lines": [{"name": "Ownership report", "units": 3.0, "amount_cents": 7500}],
                                 "subtotal_cents": 7500, "vat_cents": 1125, "total_cents": 8625})
    assert doc["lines"] == [{"description": "Ownership report", "quantity": 3.0, "unit_price_cents": 2500, "amount_cents": 7500}]
    assert (doc["period_from"], doc["period_to"], doc["paid_cents"]) == ("2026-11-01", "2026-11-30", 0)
    assert invoices.PDFS == "billing_invoice_pdfs"


def test_the_period_is_printed_as_the_dates_lago_billed():
    """Lago without a licence bills UTC months (#1207): its December period ends at 23:59:59Z, which is 1 January in
    SAST. The invoice says 31 December, as Lago billed it, on the tax invoice and on the screens."""
    utc = {"number": "TRA-2", "issuing_date": "2027-01-01", "due_date": "2027-01-07", "period_from": "2026-12-12T17:33:06Z",
           "period_to": "2026-12-31T23:59:59Z", "lines": [], "subtotal_cents": 0, "vat_cents": 0, "total_cents": 0}
    doc = invoice_docs.document(utc)
    assert (doc["period_from"], doc["period_to"]) == ("2026-12-12", "2026-12-31")
    assert {k: invoices.dated(utc)[k] for k in ("period_from", "period_to")} == {"period_from": "2026-12-12", "period_to": "2026-12-31"}
    waiting = {k: v for k, v in utc.items() if k != "period_from"}       # no period yet: as it is, the issue date printed
    assert invoices.dated(waiting) == waiting and invoice_docs.document(waiting)["period_from"] == "2027-01-01"
