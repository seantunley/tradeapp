"""Generated PDFs kept on the car's record, versioned (#383), behind STORED_DOCUMENTS_ENABLED.

Off: built fresh every time and nothing stored, as before. On: an unchanged car's PDF is served from its stored copy
without a rebuild; a change makes a new version and the old one stays; simultaneous builds never serve a PDF that
wasn't stored; a car deleted, or access lost, during a build stores nothing; a failed store fails the download;
owner and cover-agent copies are kept apart; the audit trail never holds the bytes; versions and size are bounded."""
import asyncio
import base64
import json

import pytest

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

FLAG = "STORED_DOCUMENTS_ENABLED"
VAL = "/api/submissions/sub-b/valuation.pdf"
REPORT = "/api/submissions/sub-b/reports/outvin_spec.pdf"
ORDER = {"id": "ro-1", "submission_id": "sub-b", "dealer_id": "ub", "dealership_id": "DB", "vin": "WVWZZZ1KZAW000001",
         "type": "outvin_spec", "name": "Outvin", "status": "delivered", "ordered_at": "2026-12-01T00:00:00+00:00",
         "delivered_at": "2026-12-01T00:00:01+00:00", "result_data": {"status": "ok", "make": "VW", "options": [{"code": "X1"}]}}


@pytest.fixture
def on(monkeypatch):
    monkeypatch.setenv(FLAG, "1")


def builder(monkeypatch, module, name, delay=0.0, during=None):
    """Replace a PDF builder with one that counts its calls: build n returns b"%PDF-n". `during()` runs mid-build."""
    calls = []

    async def build(*args, **kwargs):
        calls.append(args)
        n = len(calls)
        await asyncio.sleep(delay)
        if during:
            await during()
        return f"%PDF-{n}".encode()
    monkeypatch.setattr(module, name, build)
    return calls


def val_builder(monkeypatch, **kw):
    from routes import submission_pdfs
    return builder(monkeypatch, submission_pdfs, "_build_valuation_pdf", **kw)


async def rows(db, **flt):
    return await db.stored_documents.find({"submission_id": "sub-b", **flt}, {"_id": 0}).sort("version", 1).to_list(None)


def pdf_of(row):
    return base64.b64decode(row["stored"]["pdf_b64"])


def test_off_by_default_builds_every_time_and_stores_nothing(monkeypatch):
    monkeypatch.delenv(FLAG, raising=False)
    calls = val_builder(monkeypatch)

    async def scenario(api, tokens, db):
        got = [await api.get(VAL, headers=auth(tokens["b"])) for _ in range(2)]
        return got, await rows(db)

    got, stored = run(monkeypatch, scenario)
    assert [g.content for g in got] == [b"%PDF-1", b"%PDF-2"] and len(calls) == 2   # as before #383
    assert stored == []
    assert "no-store" in got[0].headers["cache-control"]


def test_valuation_pdf_is_stored_reused_and_versioned(monkeypatch, on):
    calls = val_builder(monkeypatch)

    async def scenario(api, tokens, db):
        b = auth(tokens["b"])
        first = await api.get(VAL, headers=b)
        again = (await api.get(VAL, headers=b)).content
        unchanged = len(calls)
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "sub-b", "dealer_id": "ua", "amount_zar": 90000,
                                          "created_at": "2026-12-02T00:00:00+00:00"})  # a new cover
        covered = (await api.get(VAL, headers=b)).content
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 81000}})  # edited details
        edited = (await api.get(VAL, headers=b)).content
        return first, again, unchanged, covered, edited, await rows(db, kind="valuation")

    first, again, unchanged, covered, edited, stored = run(monkeypatch, scenario)
    assert first.content == again == b"%PDF-1" and unchanged == 1     # the second download was the stored copy
    assert "no-store" in first.headers["cache-control"]
    assert covered == b"%PDF-2" and edited == b"%PDF-3" and len(calls) == 3
    assert [r["version"] for r in stored] == [1, 2, 3]                # each change a new version, the old ones kept
    assert len({r["fingerprint"] for r in stored}) == 3
    assert all(r["audience"] == "owner" and r["dealership_id"] == "DB" and r["requested_by"]["id"] == "ub"
               and r["created_at"] and r["size_bytes"] == 6 for r in stored)
    assert [pdf_of(r) for r in stored] == [b"%PDF-1", b"%PDF-2", b"%PDF-3"]   # each exactly as served


def test_simultaneous_builds_serve_only_stored_copies_and_the_database_enforces_versions(monkeypatch, on):
    from pymongo.errors import DuplicateKeyError

    from core import stored_documents as sd

    class NoLocks:  # as if each download ran in its own process: only the database's lock is left
        def setdefault(self, key, lock):
            return lock
    monkeypatch.setattr(sd, "_locks", NoLocks())
    user = {"id": "ub", "role": "dealer"}

    async def yes(sub):
        return True

    def download(kind, fp, content):
        async def build():
            await asyncio.sleep(0.05)  # both builds are under way before either is stored
            return content
        return sd.stored_pdf("sub-b", kind, "owner", fp, build, requested_by=user, allowed=yes)

    async def scenario(api, tokens, db):
        from unique_indexes import ensure_unique_indexes
        assert await ensure_unique_indexes(db) == []
        different = await asyncio.gather(download("valuation", "fp-a", b"%PDF-a"), download("valuation", "fp-b", b"%PDF-b"))
        same = await asyncio.gather(download("profit", "fp-c", b"%PDF-c1"), download("profit", "fp-c", b"%PDF-c2"))
        with pytest.raises(DuplicateKeyError):  # the unique index is really there
            await db.stored_documents.insert_one({"id": "x", "submission_id": "sub-b", "kind": "valuation",
                                                  "audience": "owner", "version": 1})
        return different, same, await rows(db, kind="valuation"), await rows(db, kind="profit")

    different, same, val, profit = run(monkeypatch, scenario)
    assert different == [b"%PDF-a", b"%PDF-b"]                        # each served its own build...
    assert [r["version"] for r in val] == [1, 2]                      # ...stored as its own version
    assert {r["fingerprint"]: pdf_of(r) for r in val} == {"fp-a": b"%PDF-a", "fp-b": b"%PDF-b"}
    assert len(profit) == 1 and same == [pdf_of(profit[0])] * 2       # same inputs: one copy, served to both


def test_same_fingerprint_at_once_is_built_once(monkeypatch, on):
    calls = val_builder(monkeypatch, delay=0.1)

    async def scenario(api, tokens, db):
        b = auth(tokens["b"])
        got = await asyncio.gather(*(api.get(VAL, headers=b) for _ in range(3)))
        return [g.content for g in got], await rows(db)

    got, stored = run(monkeypatch, scenario)
    assert got == [b"%PDF-1"] * 3 and len(calls) == 1 and len(stored) == 1


def test_car_deleted_during_the_build_stores_nothing(monkeypatch, on):
    import trash

    async def delete_car():
        from core.db import db
        if len(calls) == 2:  # the second build: the car goes to the trash while it runs
            await trash.move_to_trash(db, "submissions", {"id": "sub-b"}, label="TA-9", reason="test",
                                      related=[("stored_documents", {"submission_id": "sub-b"})])
    calls = val_builder(monkeypatch, during=delete_car)

    async def scenario(api, tokens, db):
        b = auth(tokens["b"])
        await api.get(VAL, headers=b)                                      # version 1 stored
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 1}})
        gone = await api.get(VAL, headers=b)                               # deleted mid-build
        left = await rows(db)
        entry = await db.trash.find_one({}, {"_id": 0})
        back = await api.post(f"/api/admin/trash/{entry['id']}/restore", headers=auth(tokens["admin"]))
        return gone.status_code, left, entry["counts"], back.status_code, await rows(db)

    gone, left, counts, back, after = run(monkeypatch, scenario)
    assert gone == 404 and left == []                                       # no orphan stored after the delete
    assert counts.get("stored_documents") == 1                              # the trash holds version 1 only
    assert back == 200 and [r["version"] for r in after] == [1]


def test_access_lost_during_the_build_stores_and_serves_nothing(monkeypatch, on):
    async def move_car():
        from core.db import db
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"dealership_id": "DA"}})
    val_builder(monkeypatch, during=move_car)

    async def scenario(api, tokens, db):
        r = await api.get(VAL, headers=auth(tokens["b"]))
        return r, await rows(db)

    r, stored = run(monkeypatch, scenario)
    assert r.status_code == 403 and b"%PDF" not in r.content and stored == []


def test_a_failed_store_fails_the_download_with_a_plain_message(monkeypatch, on):
    from core import stored_documents as sd
    val_builder(monkeypatch)

    def broken(pdf, key):
        raise RuntimeError("bucket secret-internals unavailable")
    monkeypatch.setattr(sd, "store_pdf", broken)

    async def scenario(api, tokens, db):
        r = await api.get(VAL, headers=auth(tokens["b"]))
        return r, await rows(db)

    r, stored = run(monkeypatch, scenario)
    assert r.status_code == 500 and "secret-internals" not in r.text and b"%PDF" not in r.content
    assert stored == []


def test_report_errors_are_plain(monkeypatch, on):
    from routes import vehicle_reports

    async def boom(*a, **k):
        raise RuntimeError("vendor secret-internals")
    monkeypatch.setattr(vehicle_reports, "_build_report_pdf", boom)

    async def scenario(api, tokens, db):
        await db.report_orders.insert_one(dict(ORDER))
        return await api.get(REPORT, headers=auth(tokens["b"]))

    r = run(monkeypatch, scenario)
    assert r.status_code == 500 and "secret-internals" not in r.text


def test_report_pdfs_kept_per_audience_and_an_agent_never_gets_the_owners_copy(monkeypatch, on):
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


def test_another_dealership_gets_no_stored_pdf(monkeypatch, on):
    from routes import vehicle_reports
    val_calls = val_builder(monkeypatch)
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


def test_trash_and_restore_take_the_stored_pdfs_with_the_car(monkeypatch, on):
    val_builder(monkeypatch)

    async def scenario(api, tokens, db):
        await api.get(VAL, headers=auth(tokens["b"]))
        before = await rows(db)
        admin = auth(tokens["admin"])
        gone = await api.delete("/api/admin/submissions/sub-b", headers=admin)
        trashed = await rows(db)
        back = await api.post(f"/api/admin/trash/{gone.json()['trash_id']}/restore", headers=admin)
        return gone.status_code, before, trashed, back.status_code, await rows(db), await db.trash.count_documents({})

    gone, before, trashed, back, after, in_trash = run(monkeypatch, scenario)
    assert gone == 200 and len(before) == 1 and trashed == []
    assert back == 200 and after == before and in_trash == 0      # moved back exactly, no second copy left behind


def test_audit_trail_never_holds_the_pdf_bytes(monkeypatch, on):
    import docstore
    import governance
    from core import stored_documents as sd
    monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)  # the audit trail, as at server start
    monkeypatch.setattr(sd, "MAX_VERSIONS", 1)                              # so a version is pruned (deleted) too
    made = []

    async def build(*a, **k):
        made.append(b"%PDF-" + f"canary-{len(made)}-".encode() * 40)
        return made[-1]
    from routes import submission_pdfs
    monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", build)

    async def scenario(api, tokens, db):
        b, admin = auth(tokens["b"]), auth(tokens["admin"])
        await api.get(VAL, headers=b)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 2}})
        await api.get(VAL, headers=b)                                      # version 2 stored, version 1 pruned
        gone = await api.delete("/api/admin/submissions/sub-b", headers=admin)
        await api.post(f"/api/admin/trash/{gone.json()['trash_id']}/restore", headers=admin)
        return await db.audit_events.find({}, {"_id": 0}).to_list(None)

    every = run(monkeypatch, scenario)
    entries = [e for e in every if e.get("collection") == "stored_documents"]
    dump = json.dumps(every, default=str)
    assert {e["op"] for e in entries} >= {"insert", "delete"}               # the metadata is recorded...
    assert any((e.get("document") or {}).get("version") == 2 for e in entries)
    assert "pdf_b64" not in dump and '"stored"' not in dump                 # ...never the bytes
    for pdf in made:
        assert base64.b64encode(pdf).decode()[:60] not in dump


def test_versions_and_size_are_bounded_and_a_damaged_copy_is_never_served(monkeypatch, on):
    from core import stored_documents as sd
    monkeypatch.setattr(sd, "MAX_VERSIONS", 2)
    calls = val_builder(monkeypatch)

    async def scenario(api, tokens, db):
        b = auth(tokens["b"])
        for mileage in (1, 2, 3):
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": mileage}})
            await api.get(VAL, headers=b)
        kept = [r["version"] for r in await rows(db)]
        # The latest copy damaged: never served, a new version is built instead.
        await db.stored_documents.update_one({"submission_id": "sub-b", "version": 3},
                                             {"$set": {"stored": {"pdf_b64": base64.b64encode(b"%PDF-bad").decode()}}})
        repaired = (await api.get(VAL, headers=b)).content
        after_repair = [r["version"] for r in await rows(db)]
        monkeypatch.setattr(sd, "MAX_PDF_BYTES", 3)                         # too big to store: served, not stored
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 4}})
        big = (await api.get(VAL, headers=b)).content
        return kept, repaired, after_repair, big, [r["version"] for r in await rows(db)]

    kept, repaired, after_repair, big, final = run(monkeypatch, scenario)
    assert kept == [2, 3]                                   # only the latest MAX_VERSIONS kept
    assert repaired == b"%PDF-4" and after_repair == [3, 4]
    assert big == b"%PDF-5" and final == [3, 4] and len(calls) == 5
