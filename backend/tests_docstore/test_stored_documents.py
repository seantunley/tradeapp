"""Generated PDFs kept on the car's record, versioned (#383), behind STORED_DOCUMENTS_ENABLED.

Off: built fresh every time and nothing stored, as before. On: an unchanged car's PDF is served from its stored copy
without a rebuild; a change makes a new version and the old one stays; simultaneous builds never serve a PDF that
wasn't stored; a car deleted, or access lost, during a build stores nothing; a failed store fails the download;
owner and cover-agent copies are kept apart; the audit trail never holds the bytes; versions and size are bounded.
Every copy served (stored, new, or too big to store) is checked again with the user read afresh: lost access, a
suspended account or dealership, a group change, a deleted or changed car, and nothing is served or stored. Builds at
once and versions per car are bounded, and a restore from the trash never brings back more than the bounds."""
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


def same_user(monkeypatch):
    """For stored_pdf called directly with a made-up user: reading the user afresh gives the same user."""
    from core import stored_documents as sd

    async def same(user):
        return user
    monkeypatch.setattr(sd, "reload_user", same)


def unchanged(aud, fp):
    """A route recheck that finds the car as it was and the caller still allowed."""
    async def recheck(user):
        return aud, fp
    return recheck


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


def test_every_owner_edition_reuses_the_pdf_without_reloading_originals(monkeypatch, on):
    from core import photo_store, user_photos
    from routes import submission_pdfs
    from test_open_car_fast import FRONT, DISC, PIC
    from test_recon_photos import BARE, LINES
    reads, builds = [], []
    fetch = photo_store.BLOBS.get_many

    async def tracked(keys):
        if keys:
            reads.append(set(keys))
        return await fetch(keys)

    async def build(sub, reports, **kwargs):
        builds.append((sub, kwargs))
        return f"%PDF-{len(builds)}".encode()

    monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", build)

    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "dealer_offer_zar": 85000, photo_store.RECON: BARE}})
        await photo_store.save("sub-b", photos={"front": FRONT}, license_disk_photo=DISC)
        await photo_store.put("sub-b", await photo_store.prepare_recon(LINES))
        await user_photos.save("ub", profile_pic=PIC)
        monkeypatch.setattr(photo_store.BLOBS, "get_many", tracked)
        b = auth(tokens["b"])
        for n, suffix in enumerate(("", "-with-offer", "-dealer-file"), 1):
            url = VAL.replace(".pdf", suffix + ".pdf")
            first = await api.get(url, headers=b)
            again = await api.get(url, headers=b)
            assert first.content == again.content == f"%PDF-{n}".encode()
            assert len(reads) == n  # one deduplicated batch per build, none on either recheck or a hit
            assert (await api.get(url, headers=auth(tokens["a"]))).status_code == 403
            car, options = builds[-1]
            assert car["photos"] == {"front": FRONT} and car["license_disk_photo"] == DISC
            assert car[photo_store.RECON] == LINES and options["submitter"]["profile_pic"] == PIC
        # Original identities include slot positions, prefixes, ordered recon photos and the profile picture.
        await photo_store.save("sub-b", photos={"rear": FRONT})
        assert (await api.get(VAL, headers=b)).content == b"%PDF-4"
        await photo_store.save("sub-b", photos={"rear": FRONT.split(",", 1)[1]})
        assert (await api.get(VAL, headers=b)).content == b"%PDF-5"
        changed = [{**LINES[0], "photos": list(reversed(LINES[0]["photos"]))}, *LINES[1:]]
        await photo_store.put("sub-b", await photo_store.prepare_recon(changed))
        assert (await api.get(VAL, headers=b)).content == b"%PDF-6"
        await user_photos.save("ub", profile_pic=FRONT)
        assert (await api.get(VAL, headers=b)).content == b"%PDF-7"
        # Overlap with an old server: the inline value must win even though a manifest also exists.
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"photos": {"front": DISC}}})
        assert (await api.get(VAL, headers=b)).content == b"%PDF-8"
        assert builds[-1][0]["photos"] == {"front": DISC}

    run(monkeypatch, scenario)


@pytest.mark.parametrize("storage", ["0", "1"])
def test_media_changed_during_render_or_read_is_not_served(monkeypatch, storage):
    from core import photo_store, stored_documents
    from test_open_car_fast import FRONT, DISC
    monkeypatch.setenv(FLAG, storage)

    async def scenario(api, tokens, db):
        async def edit():
            await photo_store.save("sub-b", photos={"front": DISC})

        b = auth(tokens["b"])
        await photo_store.save("sub-b", photos={"front": FRONT})
        val_builder(monkeypatch, during=edit)
        assert (await api.get(VAL, headers=b)).status_code == 409
        assert await rows(db) == []
        if storage == "1":
            calls = val_builder(monkeypatch)
            assert (await api.get(VAL, headers=b)).content == b"%PDF-1"
            read = stored_documents.load_pdf

            async def change_on_hit(stored):
                await photo_store.save("sub-b", photos={"front": FRONT})
                return await read(stored)

            monkeypatch.setattr(stored_documents, "load_pdf", change_on_hit)
            assert (await api.get(VAL, headers=b)).status_code == 409
            assert len(calls) == 1 and len(await rows(db)) == 1

    run(monkeypatch, scenario)


def test_a_missing_or_different_original_cannot_poison_a_stored_report(monkeypatch, on):
    from core import photo_store
    from test_open_car_fast import FRONT
    calls = val_builder(monkeypatch)

    async def scenario(api, tokens, db):
        await photo_store.save("sub-b", photos={"front": FRONT})
        for bad in (None, b"changed"):
            async def broken(keys):
                return {k: (bad, "image/jpeg") for k in keys} if bad else {}

            monkeypatch.setattr(photo_store.BLOBS, "get_many", broken)
            assert (await api.get(VAL, headers=auth(tokens["b"]))).status_code == 500
            assert await rows(db) == [] and not calls

    run(monkeypatch, scenario)


def test_simultaneous_builds_serve_only_stored_copies_and_the_database_enforces_versions(monkeypatch, on):
    from pymongo.errors import DuplicateKeyError

    from core import stored_documents as sd

    class NoLocks:  # as if each download ran in its own process: only the database's lock is left
        def setdefault(self, key, lock):
            return lock
    monkeypatch.setattr(sd, "_locks", NoLocks())
    user = {"id": "ub", "role": "dealer"}
    same_user(monkeypatch)

    def download(kind, fp, content):
        async def build():
            await asyncio.sleep(0.05)  # both builds are under way before either is stored
            return content
        return sd.stored_pdf("sub-b", kind, "owner", fp, build, requested_by=user, recheck=unchanged("owner", fp))

    async def scenario(api, tokens, db):
        from unique_indexes import ensure_unique_indexes
        assert await ensure_unique_indexes(db) == []
        different = await asyncio.gather(download("valuation", "fp-a", b"%PDF-a"), download("valuation", "fp-b", b"%PDF-b"))
        same = await asyncio.gather(download("reconditioning", "fp-c", b"%PDF-c1"), download("reconditioning", "fp-c", b"%PDF-c2"))
        with pytest.raises(DuplicateKeyError):  # the unique index is really there
            await db.stored_documents.insert_one({"id": "x", "submission_id": "sub-b", "kind": "valuation",
                                                  "audience": "owner", "version": 1})
        return different, same, await rows(db, kind="valuation"), await rows(db, kind="reconditioning")

    different, same, val, recon = run(monkeypatch, scenario)
    assert different == [b"%PDF-a", b"%PDF-b"]                        # each served its own build...
    assert [r["version"] for r in val] == [1, 2]                      # ...stored as its own version
    assert {r["fingerprint"]: pdf_of(r) for r in val} == {f"fp-a:{sd.BUILDER_CODE}": b"%PDF-a",
                                                          f"fp-b:{sd.BUILDER_CODE}": b"%PDF-b"}
    assert len(recon) == 1 and same == [pdf_of(recon[0])] * 2       # same inputs: one copy, served to both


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

    async def broken(pdf):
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
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Toyota"}})  # a make the report covers (#1601)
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
        preview = await api.get(f"/api/admin/trash/{gone.json()['trash_id']}", headers=admin)
        back = await api.post(f"/api/admin/trash/{gone.json()['trash_id']}/restore", headers=admin)
        return gone.status_code, before, trashed, preview, back.status_code, await rows(db), await db.trash.count_documents({})

    gone, before, trashed, preview, back, after, in_trash = run(monkeypatch, scenario)
    assert gone == 200 and len(before) == 1 and trashed == []
    shown = {p["collection"]: p["documents"] for p in preview.json()["preview"]}
    assert shown["stored_documents"][0]["version"] == 1                    # the admin sees the copy's metadata...
    assert "pdf_b64" not in preview.text and "stored" not in shown["stored_documents"][0]   # ...never its bytes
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


def test_a_stored_copy_is_never_served_once_access_or_the_account_is_gone(monkeypatch, on):
    from fastapi import HTTPException

    from core import stored_documents as sd
    from core.auth import _user_from_token
    from routes import submission_pdfs as sp
    calls = val_builder(monkeypatch)

    async def scenario(api, tokens, db):
        await api.get(VAL, headers=auth(tokens["b"]))                      # version 1 stored
        codes = []
        for revoke, undo in (
            (("submissions", "sub-b", {"dealership_id": "DA"}), {"dealership_id": "DB"}),   # the car moved on
            (("users", "ub", {"active": False}), {"active": True}),                          # the account suspended
            (("dealerships", "DB", {"active": False}), {"active": True}),                    # the dealership suspended
        ):
            user = await _user_from_token(tokens["b"])
            aud, fp, build, _ = await sp._valuation("sub-b", user)          # the request's own checks pass...
            coll, row_id, change = revoke
            await db[coll].update_one({"id": row_id}, {"$set": change})     # ...then access goes, before serving
            try:
                await sd.stored_pdf("sub-b", "valuation", aud, fp, build, requested_by=user,
                                    recheck=lambda u: sp._valuation("sub-b", u))
                codes.append(200)
            except HTTPException as e:
                codes.append(e.status_code)
            await db[coll].update_one({"id": row_id}, {"$set": undo})
        return codes, len(calls), await rows(db)

    codes, built, stored = run(monkeypatch, scenario)
    assert codes == [403, 401, 401]                                       # the stored copy was there, never served
    assert built == 1 and [r["version"] for r in stored] == [1]


@pytest.mark.parametrize("coll, row_id, change, status", [
    ("users", "ub", {"$set": {"active": False}}, 401),                    # account suspended
    ("users", "ub", {"$inc": {"session_gen": 1}}, 401),                   # signed out everywhere
    ("dealerships", "DB", {"$set": {"active": False}}, 401),              # dealership suspended
])
def test_suspension_during_the_build_stores_and_serves_nothing(monkeypatch, on, coll, row_id, change, status):
    async def suspend():
        from core.db import db
        await db[coll].update_one({"id": row_id}, change)
    val_builder(monkeypatch, during=suspend)

    async def scenario(api, tokens, db):
        r = await api.get(VAL, headers=auth(tokens["b"]))
        return r, await rows(db)

    r, stored = run(monkeypatch, scenario)
    assert r.status_code == status and b"%PDF" not in r.content and stored == []


def test_group_reach_removed_during_the_build_stores_and_serves_nothing(monkeypatch, on):
    async def leave():
        from core.db import db
        await db.dealer_groups.update_one({"id": "g1"}, {"$set": {"dealership_ids": ["DA"]}})
    calls = val_builder(monkeypatch, during=leave)

    async def scenario(api, tokens, db):
        await db.dealer_groups.insert_one({"id": "g1", "name": "North", "dealership_ids": ["DA", "DB"]})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealer_group_id": "g1"}})  # a manages DA and DB
        r = await api.get(VAL, headers=auth(tokens["a"]))                  # B's car, through the group
        return r, await rows(db)

    r, stored = run(monkeypatch, scenario)
    assert len(calls) == 1                                                  # allowed when it started
    assert r.status_code == 403 and b"%PDF" not in r.content and stored == []


def test_an_oversized_pdf_is_not_served_when_the_car_is_deleted_during_its_build(monkeypatch, on):
    import trash

    from core import stored_documents as sd
    monkeypatch.setattr(sd, "MAX_PDF_BYTES", 3)                             # too big to store

    async def delete_car():
        from core.db import db
        await trash.move_to_trash(db, "submissions", {"id": "sub-b"}, label="TA-9", reason="test")
    val_builder(monkeypatch, during=delete_car)

    async def scenario(api, tokens, db):
        return await api.get(VAL, headers=auth(tokens["b"]))

    r = run(monkeypatch, scenario)
    assert r.status_code == 404 and b"%PDF" not in r.content


def test_a_car_changed_during_the_build_stores_and_serves_nothing(monkeypatch, on):
    async def edit():
        from core.db import db
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 99}})
    val_builder(monkeypatch, during=edit)

    async def scenario(api, tokens, db):
        r = await api.get(VAL, headers=auth(tokens["b"]))
        return r, await rows(db)

    r, stored = run(monkeypatch, scenario)
    assert r.status_code == 409 and b"%PDF" not in r.content and stored == []


def test_distinct_builds_at_once_are_bounded(monkeypatch, on):
    from fastapi import HTTPException

    from core import stored_documents as sd
    same_user(monkeypatch)
    monkeypatch.setattr(sd, "MAX_BUILDS", 2)
    running, peak = [0], [0]

    def download(kind):
        async def build():
            running[0] += 1
            peak[0] = max(peak[0], running[0])
            await asyncio.sleep(0.1)
            running[0] -= 1
            return f"%PDF-{kind}".encode()
        return sd.stored_pdf("sub-b", kind, "owner", kind, build, requested_by={"id": "ub", "role": "dealer"},
                             recheck=unchanged("owner", kind))

    async def scenario(api, tokens, db):
        got = await asyncio.gather(*(download(f"k{i}") for i in range(5)))  # five different PDFs at once
        stored = await db.stored_documents.count_documents({"submission_id": "sub-b"})
        sd._slots.clear()
        monkeypatch.setattr(sd, "MAX_BUILDS", 1)
        monkeypatch.setattr(sd, "ADMISSION_WAIT", 0.02)                     # no slot soon enough: 503, not a pile-up
        busy = await asyncio.gather(download("x1"), download("x2"), return_exceptions=True)
        return got, stored, busy

    got, stored, busy = run(monkeypatch, scenario)
    assert got == [f"%PDF-k{i}".encode() for i in range(5)] and stored == 5
    assert peak[0] == 2                                                     # never more than MAX_BUILDS at once
    assert sorted(b.status_code if isinstance(b, HTTPException) else 200 for b in busy) == [200, 503]


def test_per_car_quota_and_restore_never_exceed_the_bounds(monkeypatch, on):
    from core import stored_documents as sd
    same_user(monkeypatch)
    monkeypatch.setattr(sd, "MAX_VERSIONS", 2)
    monkeypatch.setattr(sd, "MAX_PER_CAR", 3)

    async def store(kind, fp):
        async def build():
            return f"%PDF-{kind}-{fp}".encode()
        await sd.stored_pdf("sub-b", kind, "owner", fp, build, requested_by={"id": "ub", "role": "dealer"},
                            recheck=unchanged("owner", fp))

    async def kept(db):
        return sorted((r["kind"], r["version"]) for r in await rows(db))

    async def scenario(api, tokens, db):
        for fp in ("1", "2", "3"):
            await store("valuation", fp)
        per_kind = await kept(db)                                           # 2 per kind and audience
        await store("reconditioning", "1")
        await store("reconditioning", "2")
        per_car = await kept(db)                                            # 3 per car: the oldest went
        admin = auth(tokens["admin"])
        gone = await api.delete("/api/admin/submissions/sub-b", headers=admin)
        monkeypatch.setattr(sd, "MAX_PER_CAR", 1)                           # bounds lowered while in the trash
        back = await api.post(f"/api/admin/trash/{gone.json()['trash_id']}/restore", headers=admin)
        return per_kind, per_car, back.status_code, await kept(db)

    per_kind, per_car, back, restored = run(monkeypatch, scenario)
    assert per_kind == [("valuation", 2), ("valuation", 3)]
    assert per_car == [("reconditioning", 1), ("reconditioning", 2), ("valuation", 3)]
    assert back == 200 and restored == [("reconditioning", 2)]                      # a restore never brings back more


def test_stored_bytes_are_bounded_per_car_and_in_all(monkeypatch, on):
    """Review of #430: a byte limit per car (the newest copy always kept) and in all; past the total, a PDF is
    served as built and not stored."""
    from core import stored_documents as sd
    same_user(monkeypatch)
    monkeypatch.setattr(sd, "MAX_CAR_BYTES", 20)                            # one of these small PDFs fits, two don't

    async def store(kind, fp):
        async def build():
            return f"%PDF-{kind}-{fp}".encode()
        return await sd.stored_pdf("sub-b", kind, "owner", fp, build, requested_by={"id": "ub", "role": "dealer"},
                                   recheck=unchanged("owner", fp))

    async def scenario(api, tokens, db):
        await store("valuation", "1")
        await store("reconditioning", "1")
        per_car = sorted(r["kind"] for r in await rows(db))
        monkeypatch.setattr(sd, "MAX_TOTAL_BYTES", 1)                       # no room left anywhere
        served = await store("valuation", "2")
        return per_car, served, sorted((r["kind"], r["version"]) for r in await rows(db))

    per_car, served, after = run(monkeypatch, scenario)
    assert per_car == ["reconditioning"]                                            # the older copy went
    assert served == b"%PDF-valuation-2" and after == [("reconditioning", 1)]       # served, not stored


def test_the_total_is_checked_one_store_at_a_time_and_counts_what_a_copy_adds(monkeypatch, on):
    """Review of #430: the total is checked inside each store's transaction, one store at a time across cars, after
    the car's own pruning, in what the copies take in the database (base64)."""
    from core import stored_documents as sd
    same_user(monkeypatch)
    monkeypatch.setattr(sd, "MAX_VERSIONS", 1)
    pdf = b"%PDF-" + b"x" * 295                                             # 300 bytes: 400 stored as base64

    async def store(sub_id, kind, fp):
        async def build():
            return pdf
        return await sd.stored_pdf(sub_id, kind, "owner", fp, build, requested_by={"id": "ub", "role": "dealer"},
                                   recheck=unchanged("owner", fp))

    async def stored(db):
        return sorted((r["submission_id"], r["kind"], r["version"])
                      for r in await db.stored_documents.find({}, {"_id": 0, "stored": 0}).to_list(None))

    async def scenario(api, tokens, db):
        await db.submissions.insert_one({"id": "sub-c", "reference": "TA-10", "dealership_id": "DB", "dealer_id": "ub"})
        monkeypatch.setattr(sd, "MAX_TOTAL_BYTES", 600)                     # room for one copy, not two
        await store("sub-b", "valuation", "1")
        await store("sub-b", "valuation", "2")                              # replaces version 1: adds nothing
        replaced = await stored(db)
        await db.stored_documents.delete_many({})
        both = await asyncio.gather(store("sub-b", "reconditioning", "1"), store("sub-c", "reconditioning", "1"))  # two cars at once
        return replaced, both, await stored(db)

    replaced, both, kept = run(monkeypatch, scenario)
    assert replaced == [("sub-b", "valuation", 2)]
    assert both == [pdf, pdf] and len(kept) == 1                            # both served, only one stored


def test_a_stale_copy_is_checked_without_reading_its_pdf(monkeypatch, on):
    """#557: the latest copy's fingerprint is read first, from its small row; its PDF is read only when it matches."""
    import docstore
    seen: list = []
    real = docstore._load
    monkeypatch.setattr(docstore, "_load", lambda raw: (seen.append(raw), real(raw))[1])
    calls = val_builder(monkeypatch)
    first_b64, second_b64 = (base64.b64encode(f"%PDF-{n}".encode()).decode() for n in (1, 2))

    async def scenario(api, tokens, db):
        b = auth(tokens["b"])
        await api.get(VAL, headers=b)                                       # version 1 stored
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"mileage": 81000}})
        seen.clear()
        changed = (await api.get(VAL, headers=b)).content                  # version 1 no longer matches
        stale_reads = list(seen)
        seen.clear()
        again = (await api.get(VAL, headers=b)).content                    # version 2 matches: served
        return changed, stale_reads, again, list(seen)

    changed, stale_reads, again, match_reads = run(monkeypatch, scenario)
    assert changed == b"%PDF-2" and again == b"%PDF-2" and len(calls) == 2
    assert not any(first_b64 in raw for raw in stale_reads)                # the stale copy's PDF never left Postgres
    assert sum(second_b64 in raw for raw in match_reads) == 1              # the matching one read once
