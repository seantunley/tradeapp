"""Generated PDFs kept on the car's record, versioned (#383): an unchanged car's PDF is served from its stored copy
without a rebuild; a change makes a new version and the old one stays; owner and cover-agent copies are kept apart;
report PDFs the same; report data is never overwritten; another dealership gets nothing; trash and restore take the
stored PDFs with the car."""
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

VAL = "/api/submissions/sub-b/valuation.pdf"
REPORT = "/api/submissions/sub-b/reports/outvin_spec.pdf"
ORDER = {"id": "ro-1", "submission_id": "sub-b", "dealer_id": "ub", "dealership_id": "DB", "vin": "WVWZZZ1KZAW000001",
         "type": "outvin_spec", "name": "Outvin", "status": "delivered", "ordered_at": "2026-12-01T00:00:00+00:00",
         "delivered_at": "2026-12-01T00:00:01+00:00", "result_data": {"status": "ok", "make": "VW", "options": [{"code": "X1"}]}}


def builder(monkeypatch, module, name):
    """Replace a PDF builder with one that counts its calls: build n returns b"%PDF-n"."""
    calls = []

    async def build(*args, **kwargs):
        calls.append(args)
        return f"%PDF-{len(calls)}".encode()
    monkeypatch.setattr(module, name, build)
    return calls


async def rows(db, **flt):
    return await db.stored_documents.find({"submission_id": "sub-b", **flt}, {"_id": 0}).sort("version", 1).to_list(None)


def test_valuation_pdf_is_stored_reused_and_versioned(monkeypatch):
    from routes import submission_pdfs
    calls = builder(monkeypatch, submission_pdfs, "_build_valuation_pdf")

    async def scenario(api, tokens, db):
        b = auth(tokens["b"])
        first = (await api.get(VAL, headers=b)).content
        again = (await api.get(VAL, headers=b)).content
        unchanged = len(calls)
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "sub-b", "dealer_id": "ua", "amount_zar": 90000,
                                          "created_at": "2026-12-02T00:00:00+00:00"})  # a new cover
        covered = (await api.get(VAL, headers=b)).content
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 81000}})  # edited details
        edited = (await api.get(VAL, headers=b)).content
        return first, again, unchanged, covered, edited, await rows(db, kind="valuation")

    first, again, unchanged, covered, edited, stored = run(monkeypatch, scenario)
    assert first == again == b"%PDF-1" and unchanged == 1          # the second download was the stored copy
    assert covered == b"%PDF-2" and edited == b"%PDF-3" and len(calls) == 3
    assert [r["version"] for r in stored] == [1, 2, 3]             # each change a new version, the old ones kept
    assert len({r["fingerprint"] for r in stored}) == 3
    assert all(r["audience"] == "owner" and r["dealership_id"] == "DB" and r["requested_by"]["id"] == "ub"
               and r["created_at"] for r in stored)
    import base64
    assert base64.b64decode(stored[0]["stored"]["pdf_b64"]) == b"%PDF-1"   # version 1 exactly as served


def test_report_pdfs_kept_per_audience_and_an_agent_never_gets_the_owners_copy(monkeypatch):
    from routes import vehicle_reports
    calls = builder(monkeypatch, vehicle_reports, "_build_report_pdf")

    async def scenario(api, tokens, db):
        await db.report_orders.insert_one(dict(ORDER))
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})  # A prices B's car for cover
        owner = [(await api.get(REPORT, headers=auth(tokens["b"]))).content for _ in range(2)]
        agent = [(await api.get(REPORT, headers=auth(tokens["a"]))).content for _ in range(2)]
        owner_after = (await api.get(REPORT, headers=auth(tokens["b"]))).content
        return owner, agent, owner_after, await rows(db, kind="report:outvin_spec")

    owner, agent, owner_after, stored = run(monkeypatch, scenario)
    assert owner == [b"%PDF-1", b"%PDF-1"] and owner_after == b"%PDF-1"   # built once, then reused
    assert agent == [b"%PDF-2", b"%PDF-2"]                                  # the agent's own copy, never the owner's
    assert len(calls) == 2
    assert sorted(r["audience"] for r in stored) == ["agent:ua", "owner"]


def test_report_data_is_never_overwritten(monkeypatch):
    async def scenario(api, tokens, db):
        await db.report_orders.insert_one(dict(ORDER))
        again = await api.post("/api/submissions/sub-b/reports", headers=auth(tokens["b"]), json={"type": "outvin_spec"})
        return again.status_code, await db.report_orders.find({"submission_id": "sub-b"}, {"_id": 0}).to_list(None)

    code, orders = run(monkeypatch, scenario)
    assert code == 409 and orders == [ORDER]   # a second order is refused; the delivered data is as it was


def test_another_dealership_gets_no_stored_pdf(monkeypatch):
    from routes import submission_pdfs, vehicle_reports
    val_calls = builder(monkeypatch, submission_pdfs, "_build_valuation_pdf")
    builder(monkeypatch, vehicle_reports, "_build_report_pdf")

    async def scenario(api, tokens, db):
        await db.report_orders.insert_one(dict(ORDER))
        await api.get(VAL, headers=auth(tokens["b"]))              # stored for the owner
        await api.get(REPORT, headers=auth(tokens["b"]))
        a = auth(tokens["a"])                                      # another dealership, not pricing for cover
        return [(await api.get(p, headers=a)) for p in (VAL, REPORT)], await rows(db)

    (val, rep), stored = run(monkeypatch, scenario)
    assert val.status_code == 403 and rep.status_code == 403
    assert b"%PDF" not in val.content and b"%PDF" not in rep.content
    assert len(val_calls) == 1 and len(stored) == 2               # nothing built or stored for them


def test_trash_and_restore_take_the_stored_pdfs_with_the_car(monkeypatch):
    from routes import submission_pdfs
    builder(monkeypatch, submission_pdfs, "_build_valuation_pdf")

    async def scenario(api, tokens, db):
        await api.get(VAL, headers=auth(tokens["b"]))
        before = await rows(db)
        admin = auth(tokens["admin"])
        gone = await api.delete("/api/admin/submissions/sub-b", headers=admin)
        trashed = await rows(db)
        back = await api.post(f"/api/admin/trash/{gone.json()['trash_id']}/restore", headers=admin)
        return gone.status_code, before, trashed, back.status_code, await rows(db)

    gone, before, trashed, back, after = run(monkeypatch, scenario)
    assert gone == 200 and len(before) == 1 and trashed == []
    assert back == 200 and after == before                       # restored exactly as it was
