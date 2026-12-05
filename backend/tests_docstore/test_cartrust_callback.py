"""CarTrust callbacks: matched by client_guid before VIN (never to another dealership's order), and a later
callback can only add to a completed report, never demote or re-date it."""
from conftest import use_test_db
import asyncio
import docstore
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
        return {"pdf_b64": "JVBERi0=", "size_bytes": 5}

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        use_test_db(monkeypatch, db)
        await db.users.insert_one({"id": "adm", "email": "admin@example.com", "role": "admin", "active": True})
        monkeypatch.setenv("KREDO_API_KEY", "test-key")  # configured: without a key callbacks get 503 (#189)
        monkeypatch.setattr(cartrust, "_verify_cartrust_signature", lambda *a, **k: True)
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", fake_fetch)
        api = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://t")

        async def callback(**payload):
            # Each a separate delivery: the same signed callback twice is applied once (#185).
            headers = {cartrust.CARTRUST_HMAC_HEADER: uuid.uuid4().hex, cartrust.CARTRUST_TIMESTAMP_HEADER: "1"}
            r = await api.post("/api/kredo/cartrust/callback", content=json.dumps(payload), headers=headers)
            return r.json()

        try:
            return await scenario(db, callback)
        finally:
            await api.aclose()
            pool = await client._pool.get()
            async with pool.acquire() as c:
                await c.execute(f'DROP SCHEMA IF EXISTS "{db._schema}" CASCADE')
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    return asyncio.run(go())


VIN = "WVWZZZ1KZAW000001"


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
    assert rows["B"]["status"] == "completed"
    assert rows["A"]["status"] == "pending"  # the other dealership's order is untouched


def test_ambiguous_vin_without_guid_is_not_guessed(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_many([order("A", "D1", "guid-a"), order("B", "D2", "guid-b")])
        res = await callback(vin=VIN, download_url="https://k/ok.pdf", status="completed")
        return res, await db.vin_report_orders.count_documents({"status": "pending"})

    res, pending = run(monkeypatch, scenario)
    assert res["matched"] is False and pending == 2


def test_second_callback_never_demotes(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))
        await callback(vin=VIN, client_guid="guid-a", download_url="https://k/ok.pdf", status="completed")
        first = await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})
        await callback(vin=VIN, client_guid="guid-a", download_url="https://k/broken.pdf", status="completed")
        await callback(vin=VIN, client_guid="guid-a", status="failed")
        await callback(vin=VIN, client_guid="guid-a", download_url="https://k/ok.pdf", status="completed")
        return first, await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    first, last = run(monkeypatch, scenario)
    assert last["status"] == "completed"
    assert last["completed_at"] == first["completed_at"]  # the delivery date is set once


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


def test_completion_is_set_once(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))
        await callback(client_guid="guid-a", download_url="https://k/ok.pdf", status="completed")
        first = await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})
        late_fail = await callback(client_guid="guid-a", status="failed")
        await callback(client_guid="guid-a", download_url="https://k/ok2.pdf", status="completed")
        after = await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})
        return first, late_fail, after

    first, late_fail, after = run(monkeypatch, scenario)
    assert late_fail.get("ignored") and after["status"] == "completed"   # a failure never undoes a delivered report
    assert after["completed_at"] == first["completed_at"]
    assert after["result_data"]["pdf_url"] == "https://k/ok2.pdf"       # the ownership update refreshes the content

def test_a_report_arriving_after_its_order_expired_is_delivered(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a", status="expired", age_days=9))
        await callback(client_guid="guid-a", download_url="https://k/ok.pdf", status="completed")
        return await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    row = run(monkeypatch, scenario)
    assert row["status"] == "completed" and row["result_data"]["pdf_url"] == "https://k/ok.pdf"
