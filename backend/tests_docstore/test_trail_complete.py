"""The trail is complete (#294): a document handed out is recorded whatever its path is called (#279), and a bulk
update or delete keeps each record's old values (#285)."""
from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness


def _app(content_type: bytes, extra=()):
    async def app(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", content_type), *extra]})
        await send({"type": "http.response.body", "body": b"x"})
    return app


def test_a_download_is_recorded_whatever_its_path_is_called(monkeypatch):
    async def scenario(db, governance):
        async def get(path, content_type, extra=()):
            sent = []

            async def send(message):
                sent.append(message)
            scope = {"type": "http", "method": "GET", "path": path, "headers": [], "query_string": b"", "client": ("203.0.113.9", 1)}
            await governance.GovernanceMiddleware(_app(content_type, extra))(scope, None, send)

        await get("/api/vin-reports/o1/pdf", b"application/pdf")  # the three routes #279 found unrecorded
        await get("/api/kredo/cartrust/pdf/s1", b"application/pdf")
        await get("/api/public/valuation/TA-1/pdf", b"application/pdf")
        await get("/api/anything/sheet", b"application/json", [(b"content-disposition", b'attachment; filename="x.json"')])
        await get("/api/submissions", b"application/json")  # an ordinary read: not recorded
        await get("/api/submissions/s1/photo", b"image/jpeg")  # a photo on a screen is not a document
        return await db.audit_events.find({"event": "api.request"}, {"_id": 0}).sort("at", 1).to_list(None)

    entries = run(monkeypatch, scenario)
    assert [e["path"] for e in entries] == ["/api/vin-reports/o1/pdf", "/api/kredo/cartrust/pdf/s1",
                                            "/api/public/valuation/TA-1/pdf", "/api/anything/sheet"]
    assert all(e["details"]["document"] is True and e["ip"] == "203.0.113.9" for e in entries)


def test_a_bulk_update_or_delete_keeps_each_records_values(monkeypatch):
    async def scenario(db, governance):
        await db.covers.insert_many([{"id": f"c{i}", "price": 100 + i} for i in range(60)])
        await db.covers.update_many({}, {"$set": {"status": "expired"}})
        await db.covers.delete_many({})
        await db.vehicle_specs.insert_many([{"id": f"v{i}"} for i in range(60)])
        await db.vehicle_specs.delete_many({})  # the catalogue, replaced wholesale: summary only
        return await db.audit_events.find({}, {"_id": 0}).to_list(None)

    entries = run(monkeypatch, scenario)
    by_event = {}
    for e in entries:
        by_event.setdefault(e["event"], []).append(e)
    assert {k: len(v) for k, v in by_event.items()} == {
        "covers.bulk_insert": 1, "covers.bulk_update": 1, "covers.update": 60, "covers.bulk_delete": 1, "covers.delete": 60,
        "vehicle_specs.bulk_insert": 1, "vehicle_specs.bulk_delete": 1}
    update_summary, delete_summary = by_event["covers.bulk_update"][0], by_event["covers.bulk_delete"][0]
    assert update_summary["count"] == 60 and len(update_summary["entity_ids"]) == 60
    assert {e["bulk_id"] for e in by_event["covers.update"]} == {update_summary["id"]}
    assert all(e["changes"]["status"] == [None, "expired"] for e in by_event["covers.update"])
    gone = {e["entity_id"]: e["document"] for e in by_event["covers.delete"]}
    assert gone["c7"] == {"id": "c7", "price": 107, "status": "expired"} and len(gone) == 60  # can be rebuilt
    assert {e["bulk_id"] for e in by_event["covers.delete"]} == {delete_summary["id"]}


def test_a_bulk_insert_that_meets_a_duplicate_is_still_one_entry(monkeypatch):
    async def scenario(db, governance):
        from pymongo.errors import DuplicateKeyError
        await db.covers.insert_one({"_id": 7, "id": "c7"})
        try:
            await db.covers.insert_many([{"_id": i, "id": f"c{i}"} for i in range(60)], ordered=False)
        except DuplicateKeyError:
            return await db.audit_events.find({}, {"_id": 0}).to_list(None)

    entries = run(monkeypatch, scenario)
    assert sorted((e["event"], e.get("count")) for e in entries) == [("covers.bulk_insert", 59), ("covers.insert", None)]
