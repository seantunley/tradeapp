"""CarTrust callbacks: matched by client_guid before VIN (never to another dealership's order), and a later
callback can only add to a completed report, never demote or re-date it."""
from conftest import use_test_db
import asyncio
import docstore
import itertools
import json
import os
import uuid

import httpx
import pytest

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")



def size_of(url: str) -> int:
    """The fake download's size for a link: each link its own, so a test can tell which delivery's PDF is kept."""
    import zlib
    return zlib.crc32(url.encode()) % 100000 + 10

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
        return {"pdf_b64": "JVBERi0=", "size_bytes": size_of(url)}

    async def go():
        client = AsyncIOMotorClient(URL)
        db = client[f"t_{uuid.uuid4().hex[:10]}"]
        use_test_db(monkeypatch, db)
        await db.users.insert_one({"id": "adm", "email": "admin@example.com", "role": "admin", "active": True})
        monkeypatch.setenv("KREDO_API_KEY", "test-key")  # configured: without a key callbacks get 503 (#189)
        monkeypatch.setattr(cartrust, "_verify_cartrust_signature", lambda *a, **k: True)
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", fake_fetch)
        api = httpx.AsyncClient(transport=httpx.ASGITransport(app=server.app), base_url="http://t")

        sent = itertools.count(1000)

        async def callback(_ts=None, **payload):
            # Each a separate delivery signed after the last (the same signed callback twice is applied once, #185,
            # and an older one never overwrites a newer one), unless _ts names when it was signed.
            ts = str(_ts if _ts is not None else next(sent))
            headers = {cartrust.CARTRUST_HMAC_HEADER: "sig", cartrust.CARTRUST_TIMESTAMP_HEADER: ts}
            r = await api.post("/api/kredo/cartrust/callback", content=json.dumps(payload), headers=headers)
            return {**r.json(), "_code": r.status_code}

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
                "reports.kredo_cartrust.status": "completed", "reports.kredo_cartrust.pdf_size_bytes": size_of("https://k/b.pdf"),
                "reports.kredo_cartrust.fetch_error": None, "reports.kredo_cartrust.ownership_status": "populated",
                "reports.kredo_cartrust.ownership_summary": {"count": 2}}})
            raise RuntimeError("download failed")
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", fetch_while_b_completes)
        await callback(client_guid="g1", download_url="https://k/a.pdf", status="completed", **NO_OWNERS)
        return (await db.submissions.find_one({"id": "S1"}, {"_id": 0}))["reports"]["kredo_cartrust"]

    report = run(monkeypatch, scenario)
    assert report["status"] == "completed" and report["pdf_size_bytes"] == size_of("https://k/b.pdf")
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
    assert a["result_data"]["pdf_size_bytes"] == size_of("https://k/ok2.pdf") and a["result_data"]["ownership_status"] == "populated"
    assert s["pdf_size_bytes"] == size_of("https://k/ok2.pdf") and s["ownership_status"] == "populated"
    assert "pdf_url" not in a["result_data"] and "pdf_url" not in s  # no link is kept (#466)


def test_a_late_ownership_update_is_taken_and_an_unreadable_one_keeps_what_was_known(monkeypatch):
    """#473 review: a first delivery whose PDF can't be read and whose JSON is empty is "unknown", never "no record";
    a later delivery with owners makes it populated; an unreadable one after that keeps the owners."""
    async def scenario(db, callback):
        await db.submissions.insert_one({"id": "S1", "reports": {"kredo_cartrust": {"status": "requested",
                                                                                    "ack": {"client_guid": "g1"}}}})
        states = []
        for payload in (NO_OWNERS, OWNERS, NO_OWNERS):
            await callback(client_guid="g1", download_url="https://k/ok.pdf", status="completed", **payload)
            states.append((await db.submissions.find_one({"id": "S1"}))["reports"]["kredo_cartrust"]["ownership_status"])
        return states

    assert run(monkeypatch, scenario) == ["unknown", "populated", "populated"]


def test_a_callback_never_parses_past_the_derivation_slots(monkeypatch):
    """#473 re-review: the callback's derivation goes through the same bounded admission. All slots busy: the report
    is still applied, left unstamped, and the background worker is asked to derive it, which it does once free."""
    import docstore
    from routes import cartrust_reports as cr
    from services import cartrust_ownership as co
    asked = []  # asked only after the commit (#473 re-review): never inside the callback's transaction
    monkeypatch.setattr(cr, "start_ownership_rederive", lambda background: asked.append(docstore._TX_CONN.get() is None))

    async def scenario(db, callback):
        await db.submissions.insert_one({"id": "S1", "reports": {"kredo_cartrust": {"status": "requested",
                                                                                    "ack": {"client_guid": "g1"}}}})
        co._derive_slots.acquire()
        try:
            res = await callback(client_guid="g1", download_url="https://k/ok.pdf", status="completed", **OWNERS)
        finally:
            co._derive_slots.release()
        busy = (await db.submissions.find_one({"id": "S1"}))["reports"]["kredo_cartrust"]
        await cr.rederive_stored_ownership()
        done = (await db.submissions.find_one({"id": "S1"}))["reports"]["kredo_cartrust"]
        return res, busy, done

    res, busy, done = run(monkeypatch, scenario)
    assert res["_code"] == 200 and busy["status"] == "completed" and busy.get("ownership_derivation") is None
    assert "ownership_status" not in busy and asked == [True]
    assert done["ownership_status"] == "populated" and done["ownership_derivation"]["v"] >= 3


def test_a_refresh_not_derived_inline_unstamps_the_report_and_asks_the_worker_after_the_commit(monkeypatch):
    """#473 re-review: a later delivery whose ownership isn't populated is applied without its ownership fields; the
    report as persisted is unstamped, so the worker is asked, after the commit, and derives it from what is stored."""
    import docstore
    from routes import cartrust_reports as cr
    asked = []
    monkeypatch.setattr(cr, "start_ownership_rederive", lambda background: asked.append(docstore._TX_CONN.get() is None))

    async def scenario(db, callback):
        await db.submissions.insert_one({"id": "S1", "reports": {"kredo_cartrust": {"status": "requested",
                                                                                    "ack": {"client_guid": "g1"}}}})
        await callback(client_guid="g1", download_url="https://k/ok.pdf", status="completed", **OWNERS)
        first = list(asked)
        await callback(client_guid="g1", download_url="https://k/ok.pdf", status="completed", **NO_OWNERS)
        report = (await db.submissions.find_one({"id": "S1"}))["reports"]["kredo_cartrust"]
        await cr.rederive_stored_ownership()
        after = (await db.submissions.find_one({"id": "S1"}))["reports"]["kredo_cartrust"]
        return first, list(asked), report, after

    first, asked_now, report, after = run(monkeypatch, scenario)
    assert first == []  # derived inline and stamped: nothing to ask
    assert asked_now == [True] and report.get("ownership_derivation") is None
    assert report["ownership_status"] == "populated"  # owners once seen are kept
    assert after["ownership_status"] == "populated" and after["ownership_derivation"]["v"] >= 3


def test_a_cars_report_arriving_starts_no_tyre_job_and_is_charged_as_it_was_ordered(monkeypatch):
    """#1479: the tyres and recall analysis is made only when the dealer picks it, never after the report (it was
    #633's job). The report is charged once, at its first delivery, as what it was ordered for: the ownership report,
    finance history (the title holders) or both; an order from before #1479 as the ownership report alone. Finance
    history with no bank or finance house on record isn't charged, until a later delivery brings one. Nothing is
    charged for a failed delivery."""
    from billing import capture, config
    from routes import cartrust
    owner = {"name": "SMITH", "kind": "current", "role": "owner", "date_iso": "2024-01-02"}
    bank = {"name": "EXAMPLE BANK", "kind": "current", "role": "title_holder", "date_iso": "2024-01-02"}
    found = {"callback:S2": [[owner], [owner], [owner, bank]], "callback:S3": [[owner, bank], [owner, bank]]}

    async def derived(key, load, known_source=None):
        rows = found.get(key) or [[owner]]
        return "populated", {"count": 1, "timeline": rows.pop(0)}, f"source-{key}-{len(rows)}"
    monkeypatch.setattr(cartrust, "derive_bounded", derived)
    charged, before = [], []

    async def record(key, item, dealership_id, actor):
        row = (key, item, dealership_id, (actor or {}).get("id"))
        if row not in charged:  # as the charge's own key refuses a second one
            charged.append(row)
        return True
    monkeypatch.setattr(config, "enabled", lambda: True)
    monkeypatch.setattr(capture, "record", record)

    def car(sid, guid, **kct):
        return {"id": sid, "dealership_id": "D1", "reports": {"kredo_cartrust": {
            "status": "pending", "ack": {"client_guid": guid}, "ordered_by_id": "u1", "ordered_by_role": "dealer",
            **kct}}}

    async def scenario(db, callback):
        await db.submissions.insert_many([car("S1", "g1"), car("S2", "g2", sections=["finance"]),
                                          car("S3", "g3", sections=["ownership", "finance"]),
                                          car("S4", "g4", sections=["ownership"])])
        for guid in ("g1", "g2", "g3", "g2"):
            await callback(client_guid=guid, download_url="https://k/ok.pdf", status="completed")
        before.extend(charged)  # S2: delivered twice, no bank or finance house on record yet
        await callback(client_guid="g2", download_url="https://k/ok3.pdf", status="completed")
        await callback(client_guid="g3", download_url="https://k/ok2.pdf", status="completed", **OWNERS)
        await callback(client_guid="g4", status="failed")
        return await db.report_ai_jobs.count_documents({})

    assert run(monkeypatch, scenario) == 0
    assert "finance:S2" not in [key for key, *_ in before]
    assert sorted(charged) == [("finance:S2", "finance_history", "D1", "u1"),
                               ("finance:S3", "finance_history", "D1", "u1"),
                               ("report:g1", "ownership_report", "D1", "u1"),
                               ("report:g3", "ownership_report", "D1", "u1")]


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
    assert after["result_data"]["pdf_size_bytes"] == size_of("https://k/ok2.pdf")  # the ownership update refreshes it

def test_a_report_arriving_after_its_order_expired_is_delivered(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a", status="expired", age_days=9))
        await callback(client_guid="guid-a", download_url="https://k/ok.pdf", status="completed")
        return await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    row = run(monkeypatch, scenario)
    assert row["status"] == "completed" and row["result_data"]["pdf_size_bytes"] == size_of("https://k/ok.pdf")


def test_an_older_callback_arriving_late_never_overwrites_a_newer_one(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))
        await callback(_ts=2000, client_guid="guid-a", download_url="https://k/new.pdf", status="completed", **OWNERS)
        late = await callback(_ts=1500, client_guid="guid-a", download_url="https://k/old.pdf", status="completed",
                              **NO_OWNERS)
        late_fail = await callback(_ts=1600, client_guid="guid-a", status="failed")
        return late, late_fail, await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    late, late_fail, row = run(monkeypatch, scenario)
    assert late.get("ignored") and late_fail.get("ignored")
    assert row["status"] == "completed" and row["result_data"]["pdf_size_bytes"] == size_of("https://k/new.pdf")
    assert row["callback_signed_at"] == 2000


def test_a_callback_for_a_replaced_order_never_lands_on_the_new_one(monkeypatch):
    """The dealer re-orders (a new client_guid) while the old order's callback is downloading its PDF."""
    from routes import cartrust

    async def scenario(db, callback):
        await db.submissions.insert_one({"id": "S1", "reports": {"kredo_cartrust": {"status": "pending",
                                                                                    "ack": {"client_guid": "g1"}}}})

        async def fetch_while_reordered(_ref, url):
            await db.submissions.update_one({"id": "S1"}, {"$set": {"reports.kredo_cartrust": {
                "status": "pending", "ack": {"client_guid": "g2"}}}})
            return {"pdf_b64": "JVBERi0=", "size_bytes": size_of(url)}
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", fetch_while_reordered)
        res = await callback(client_guid="g1", download_url="https://k/old.pdf", status="completed")
        kept = await db.cartrust_unmatched_callbacks.find({}, {"_id": 0}).to_list(None)
        return res, (await db.submissions.find_one({"id": "S1"}, {"_id": 0}))["reports"]["kredo_cartrust"], kept

    res, report, kept = run(monkeypatch, scenario)
    assert res.get("quarantined")  # it was paid for: kept for staff, never dropped (#1499)
    assert [k["client_guid"] for k in kept] == ["g1"] and kept[0]["has_report"] is True
    assert report == {"status": "pending", "ack": {"client_guid": "g2"}}   # the new order untouched


def test_a_callback_whose_vin_differs_from_the_order_is_quarantined(monkeypatch):
    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))
        res = await callback(vin="AHTZZZ1KZAW000002", client_guid="guid-a", download_url="https://k/ok.pdf")
        q = await db.cartrust_unmatched_callbacks.find({}, {"_id": 0}).to_list(None)
        return res, await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0}), q

    res, a, q = run(monkeypatch, scenario)
    assert res["quarantined"] and a["status"] == "pending"
    assert [x["reason"] for x in q] == ["the VIN differs from the order's"]


def test_a_download_that_fails_for_now_keeps_nothing_and_the_same_delivery_is_applied_on_retry(monkeypatch):
    from routes import cartrust

    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))
        tries = []

        async def flaky(_ref, url):
            tries.append(url)
            if len(tries) == 1:
                raise cartrust.CartrustPdfUnavailable("storage answered 503")
            return {"pdf_b64": "JVBERi0=", "size_bytes": size_of(url)}
        monkeypatch.setattr(cartrust, "_fetch_and_host_cartrust_pdf", flaky)
        first = await callback(_ts=3000, client_guid="guid-a", download_url="https://k/ok.pdf")
        after_first = await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})
        retry = await callback(_ts=3000, client_guid="guid-a", download_url="https://k/ok.pdf")  # Kredo's retry
        return first, after_first, retry, await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    first, after_first, retry, row = run(monkeypatch, scenario)
    assert first["_code"] == 503 and after_first["status"] == "pending" and "result_data" not in after_first
    assert retry["_code"] == 200 and row["status"] == "completed"


def test_a_vendor_failure_shows_our_message_never_the_vendors(monkeypatch):
    from routes import cartrust

    async def scenario(db, callback):
        await db.vin_report_orders.insert_one(order("A", "D1", "guid-a"))
        await callback(client_guid="guid-a", status="failed", error="Kredo upstream NaTIS timeout")
        return await db.vin_report_orders.find_one({"id": "A"}, {"_id": 0})

    row = run(monkeypatch, scenario)
    assert row["status"] == "failed" and row["error"] == cartrust.OWNERSHIP_FAILED
    assert "Kredo" not in str(row)


def test_an_unmatched_report_is_kept_sealed_and_staff_are_told_once(monkeypatch):
    """#1499: its link lapses in 15 minutes, so the PDF is kept with it, inside the sealed content; staff get one
    finding and one email for it, however often the supplier sends it."""
    from services.cartrust_store import envelope_ok, payload_content

    async def scenario(db, callback):
        for _ in range(2):
            await callback(vin=VIN, client_guid="guid-x", download_url="https://k/ok.pdf", status="completed")
        await callback(vin=VIN, client_guid="guid-y", status="failed")
        return (await db.cartrust_unmatched_callbacks.find({}, {"_id": 0}).sort("received_at", 1).to_list(None),
                await db.audit_findings.find({"rule": "ownership_report_unmatched"}, {"_id": 0}).to_list(None),
                await db.notify_outbox.find({"channel": "email"}, {"_id": 0}).to_list(None))

    rows, findings, emails = run(monkeypatch, scenario)
    assert [r["has_report"] for r in rows] == [True, True, False]
    assert envelope_ok(rows[0]["payload"]) and "JVBERi0=" not in str(rows[0])
    assert payload_content(rows[0]["payload"])["report_pdf_b64"] == "JVBERi0="
    assert "https://" not in str(payload_content(rows[0]["payload"]))
    assert len(findings) == 2 and len(emails) == 2
