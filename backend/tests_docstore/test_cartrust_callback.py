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


def order(oid, dealership, guid, status="pending"):
    return {"id": oid, "report_type": "kredo_cartrust", "vin": VIN, "dealership_id": dealership,
            "kredo_client_guid": guid, "status": status}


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