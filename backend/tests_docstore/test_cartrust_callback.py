"""CarTrust callbacks: matched by client_guid before VIN (never to another dealership's order), and a later
callback can only add to a completed report, never demote, refund or re-date it."""
from conftest import use_test_db
import asyncio
import json
import os
import uuid

import httpx
import pytest

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def run(monkeypatch, scenario):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    import server
    from routes import cartrust
    from docstore import AsyncIOMotorClient

    async def fake_fetch(_ref, url):
        if "broken" in url:
            raise RuntimeError("download failed")
        return {"pdf_b64": "JVBERi0=", "size_bytes": 5, "pdf_public_id": None}

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        use_test_db(monkeypatch, db)
        await db.users.insert_one({"id": "adm", "email": "admin@example.com", "role": "admin", "active": True})
        monkeypatch.setattr(cartrust, "_verify_cartrust_signature", lambda *a, **k: True)
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", fake_fetch)
        api = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://t")

        async def callback(**payload):
            r = await api.post("/api/kredo/cartrust/callback", content=json.dumps(payload))
            return r.json()

        try:
            return await scenario(db, callback)
        finally:
            await api.aclose()
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()

    return asyncio.run(go())


VIN = "WVWZZZ1KZAW000001"
ADMIN = {"id": "adm", "role": "admin", "_session": {"sv": 0}}  # a live admin session (re-checked under lock)


def order(oid, dealership, guid, status="pending", age_days=0):
    from datetime import datetime, timedelta, timezone
    return {"id": oid, "report_type": "kredo_cartrust", "vin": VIN, "dealership_id": dealership,
            "kredo_client_guid": guid, "status": status,
            "ordered_at": (datetime.now(timezone.utc) - timedelta(days=age_days)).isoformat()}


def test_matched_by_client_guid_not_by_vin(monkeypatch):
    async def scenario(db, callback):
        # Two dealerships ordered CarTrust on the same VIN; the callback is for the second one.
        await db.vin_report_orders.insert_many([order("A", "D1", "guid-a"), order("B", "D2", "guid-b")])
        res = await callback(vin=VIN, client_guid="guid-b", download_url="https://k/ok.pdf", status="completed")
        return res, {o["id"]: o for o in await db.vin_report_orders.find({}, {"_id": 0}).to_list(None)}

    res, rows = run(monkeypatch, scenario)
    assert res["matched"] is True
    assert rows["B"]["status"] == "completed" and rows["B"]["billing_charge_cents"] == 10000
    assert rows["A"]["status"] == "pending"  # the other dealership's order is untouched


def test_ambiguous_vin_without_guid_is_not_guessed(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_many([order("A", "D1", "guid-a"), order("B", "D2", "guid-b")])
        res = await callback(vin=VIN, download_url="https://k/ok.pdf", status="completed")
        return res, await db.vin_report_orders.count_documents({"status": "pending"})

    res, pending = run(monkeypatch, scenario)
    assert res["matched"] is False and pending == 2


def test_second_callback_never_demotes_or_refunds(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))
        await callback(vin=VIN, client_guid="guid-a", download_url="https://k/ok.pdf", status="completed")
        first = await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})
        await callback(vin=VIN, client_guid="guid-a", download_url="https://k/broken.pdf", status="completed")
        await callback(vin=VIN, client_guid="guid-a", status="failed")
        await callback(vin=VIN, client_guid="guid-a", download_url="https://k/ok.pdf", status="completed")
        return first, await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    first, last = run(monkeypatch, scenario)
    assert last["status"] == "completed" and last["billing_charge_cents"] == 10000 and last["billed"] is True
    assert last["completed_at"] == first["completed_at"]  # the charge stays in its invoice month


def test_unmatched_callbacks_are_quarantined_never_matched_by_vin(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))   # the only order for this VIN
        no_guid = await callback(vin=VIN, download_url="https://k/ok.pdf", status="completed")
        wrong_guid = await callback(vin=VIN, client_guid="guid-x", download_url="https://k/ok.pdf", status="completed")
        a = await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})
        q = await db.cartrust_unmatched_callbacks.find({}, {"_id": 0}).to_list(None)
        return no_guid, wrong_guid, a, q

    no_guid, wrong_guid, a, q = run(monkeypatch, scenario)
    assert no_guid["quarantined"] and wrong_guid["quarantined"]
    assert a["status"] == "pending"                                      # not given someone's report by VIN
    assert sorted(x["reason"] for x in q) == ["no client_guid", "no order with this client_guid"]


OWNERS = {"cartrust_json": {"ownership": {"OwnerSurname": "SMITH", "PreviousOwnerDate": "2024-01-02"}}}
NO_OWNERS = {"cartrust_json": {"ownership": {"OwnerSurname": "No Record Found"}}}


def test_failed_fetch_racing_a_completion_never_overwrites_it(monkeypatch):
    """#37 RR-5: callback A sees the report open, then callback B completes it while A's PDF fetch fails."""
    from routes import cartrust

    async def scenario(db, callback):
        await db.submissions.insert_one({"id": "S1", "reports": {"kredo_cartrust": {"status": "requested",
                                                                                    "ack": {"client_guid": "g1"}}}})

        async def fetch_while_b_completes(_ref, url):
            await db.submissions.update_one({"id": "S1"}, {"$set": {  # B finishes first, with a verified PDF
                "reports.kredo_cartrust.status": "completed", "reports.kredo_cartrust.pdf_url": "https://k/b.pdf",
                "reports.kredo_cartrust.fetch_error": None, "reports.kredo_cartrust.ownership_status": "populated",
                "reports.kredo_cartrust.ownership_summary": {"count": 2}}})
            raise RuntimeError("download failed")
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", fetch_while_b_completes)
        await callback(client_guid="g1", download_url="https://k/a.pdf", status="completed", **NO_OWNERS)
        return (await db.submissions.find_one({"id": "S1"}, {"_id": 0}))["reports"]["kredo_cartrust"]

    report = run(monkeypatch, scenario)
    assert report["status"] == "completed" and report["pdf_url"] == "https://k/b.pdf"
    assert report["fetch_error"] is None and report["ownership_status"] == "populated"
    assert report["ownership_summary"] == {"count": 2}


def test_later_callback_never_removes_ownership(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))
        await db.submissions.insert_one({"id": "S1", "reports": {"kredo_cartrust": {"status": "requested",
                                                                                    "ack": {"client_guid": "g1"}}}})
        for guid in ("guid-a", "g1"):
            await callback(client_guid=guid, download_url="https://k/ok.pdf", status="completed", **OWNERS)
            await callback(client_guid=guid, download_url="https://k/ok2.pdf", status="completed", **NO_OWNERS)
        a = await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})
        s = (await db.submissions.find_one({"id": "S1"}, {"_id": 0}))["reports"]["kredo_cartrust"]
        return a, s

    a, s = run(monkeypatch, scenario)
    assert a["result_data"]["pdf_url"] == "https://k/ok2.pdf" and a["result_data"]["ownership_status"] == "populated"
    assert s["pdf_url"] == "https://k/ok2.pdf" and s["ownership_status"] == "populated"


def test_completion_is_set_once_and_charged_once(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))
        await callback(client_guid="guid-a", download_url="https://k/ok.pdf", status="completed")
        first = await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})
        late_fail = await callback(client_guid="guid-a", status="failed")
        await callback(client_guid="guid-a", download_url="https://k/ok2.pdf", status="completed")
        after = await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})
        charges = await db.report_orders.count_documents({"vin_report_order_id": "A"})
        return first, late_fail, after, charges

    first, late_fail, after, charges = run(monkeypatch, scenario)
    assert late_fail.get("ignored") and after["status"] == "completed"   # a failure never undoes a delivered report
    assert after["completed_at"] == first["completed_at"] and after["billing_charge_cents"] == 10000
    assert after["result_data"]["pdf_url"] == "https://k/ok2.pdf"       # the ownership update refreshes the content
    assert charges == 1                                                  # one billing row, however many callbacks

def test_late_report_after_release_is_reauthorised_or_held(monkeypatch):
    """#37 RR-23: an order released uncharged (no callback for 7 days) whose report arrives later is charged only if
    a new purchase would be allowed now; otherwise it is held, uncharged, until an admin charges or waives it."""
    from routes import late_reports, vin_reports

    async def scenario(db, callback):
        await db.dealerships.insert_many([{"id": "D1", "name": "Spent"}, {"id": "D2", "name": "Funded"}])
        await db.dealer_payments.insert_many([{"id": "p1", "dealership_id": "D1", "amount_cents": 10000, "wallet_credit_cents": 10000},
                                              {"id": "p2", "dealership_id": "D2", "amount_cents": 50000, "wallet_credit_cents": 50000}])
        # D1 spent the released R100 on something else before the late report arrived.
        await db.report_orders.insert_one({"id": "spend", "dealership_id": "D1", "billing_charge_cents": 10000, "status": "delivered"})
        await db.vin_report_orders.insert_many([order("A", "D1", "guid-a", "expired"), order("B", "D2", "guid-b", "expired"),
                                                order("C", "D1", "guid-c", "expired")])
        for guid in ("guid-a", "guid-b", "guid-c"):
            await callback(client_guid=guid, download_url="https://k/ok.pdf", status="completed")
        again = await callback(client_guid="guid-a", download_url="https://k/ok2.pdf", status="completed")  # stays held
        await callback(client_guid="guid-a", status="failed")                                            # never demotes it
        rows = {o["id"]: o for o in await db.vin_report_orders.find({}, {"_id": 0}).to_list(None)}
        held = (await late_reports.list_held(current={"id": "adm"}))["held"]
        await db.vin_report_orders.update_one({"id": "A"}, {"$set": {"user_id": "u1"}})
        dealer_view = (await vin_reports.get_order("A", current={"id": "u1", "role": "dealer"}))["order"]
        admin_view = (await vin_reports.get_order("A", current={"id": "adm", "role": "admin"}))["order"]
        waive = await late_reports.resolve_held("A", late_reports.ResolveBody(action="waive", note="Our delay"), current=ADMIN)
        charge = await late_reports.resolve_held("C", late_reports.ResolveBody(action="charge", note="Agreed with dealer"),
                                                 current=ADMIN)
        twice = None
        try:
            await late_reports.resolve_held("C", late_reports.ResolveBody(action="waive", note="again"), current=ADMIN)
        except Exception as e:
            twice = getattr(e, "status_code", e)
        after = {o["id"]: o for o in await db.vin_report_orders.find({}, {"_id": 0}).to_list(None)}
        charges = {r["id"] for r in await db.report_orders.find({"vin_report_order_id": {"$exists": True}}, {"_id": 0}).to_list(None)}
        return again, rows, held, waive, charge, twice, after, charges, dealer_view, admin_view

    again, rows, held, waive, charge, twice, after, charges, dealer_view, admin_view = run(monkeypatch, scenario)
    assert "result_data" not in dealer_view and admin_view["result_data"]["pdf_b64"]   # held: not handed over unpaid
    assert rows["B"]["status"] == "completed" and rows["B"]["billing_charge_cents"] == 10000   # funds available: charged
    for oid in ("A", "C"):                                                                     # D1 has nothing left: held
        assert rows[oid]["status"] == "late_held" and rows[oid]["billing_charge_cents"] == 0 and rows[oid]["billed"] is False
    assert rows["A"]["result_data"]["pdf_url"] == "https://k/ok2.pdf"        # a later callback refreshes the held content only
    assert sorted(h["id"] for h in held) == ["A", "C"] and "result_data" not in held[0]
    assert waive == {"status": "completed", "charged": False} and after["A"]["billing_charge_cents"] == 0
    assert after["A"]["late_resolution"]["note"] == "Our delay" and after["A"]["late_resolution"]["by"] == "adm"
    assert charge == {"status": "completed", "charged": True} and after["C"]["billing_charge_cents"] == 10000
    assert twice == 409
    assert charges == {"B", "C"}                                             # billing rows only for what was charged



def test_late_completion_is_decided_on_the_locked_current_reservation(monkeypatch):
    """#37 RR-29: whether a completion needs re-authorising is decided on the locked row, by whether the reservation
    is still counted against the wallet, not by an earlier status: a failure then a success, an order past its
    time limit that the sweep hasn't marked yet, and a failure on an expired order (which stays expired). The
    admin's charge waits for the dealership's wallet lock."""
    import asyncio
    import contextvars
    import docstore
    from routes import late_reports

    async def scenario(db, callback):
        await db.dealerships.insert_many([{"id": "D1", "name": "Spent"}, {"id": "D2", "name": "Funded"}])
        await db.dealer_payments.insert_many([{"id": "p1", "dealership_id": "D1", "amount_cents": 10000, "wallet_credit_cents": 10000},
                                              {"id": "p2", "dealership_id": "D2", "amount_cents": 50000, "wallet_credit_cents": 50000}])
        await db.vin_report_orders.insert_many([
            order("F", "D1", "g-f"),                         # valid when ordered; the vendor first reports a failure
            order("T", "D1", "g-t", age_days=8),             # past the 7-day limit, not yet swept: no longer counted
            order("E", "D1", "g-e", "expired"),              # released; a failure then a success arrive
            order("V", "D2", "g-v", age_days=1)])            # still counted: completes and is charged as reserved
        await callback(client_guid="g-f", status="failed")
        await db.report_orders.insert_one({"id": "spend", "dealership_id": "D1", "billing_charge_cents": 10000, "status": "delivered"})
        await callback(client_guid="g-e", status="failed")
        after_fail = (await db.vin_report_orders.find_one({"id": "E"}, {"_id": 0}))
        for guid in ("g-f", "g-t", "g-e", "g-v"):
            await callback(client_guid=guid, download_url="https://k/ok.pdf", status="completed")
        rows = {o["id"]: o for o in await db.vin_report_orders.find({}, {"_id": 0}).to_list(None)}

        # An admin charging a held report waits while a purchase holds the dealership's wallet lock.
        order_of_events = []

        async def purchase_holding_the_lock():
            async with docstore.transaction(db):
                await docstore.lock("wallet-spend:D1")
                order_of_events.append("purchase has the lock")
                await asyncio.sleep(0.5)
                order_of_events.append("purchase commits")
        holder = asyncio.get_running_loop().create_task(purchase_holding_the_lock(), context=contextvars.Context())
        await asyncio.sleep(0.1)
        await late_reports.resolve_held("F", late_reports.ResolveBody(action="charge", note="Agreed"), current=ADMIN)
        order_of_events.append("admin charge done")
        await holder
        return after_fail, rows, order_of_events

    after_fail, rows, events = run(monkeypatch, scenario)
    assert after_fail["status"] == "expired" and after_fail["vendor_error"]       # a failure keeps it released
    for oid in ("F", "T", "E"):                                                    # not counted any more, D1 spent
        assert rows[oid]["status"] == "late_held" and rows[oid]["billing_charge_cents"] == 0, oid
    assert rows["V"]["status"] == "completed" and rows["V"]["billing_charge_cents"] == 10000
    assert events == ["purchase has the lock", "purchase commits", "admin charge done"]
