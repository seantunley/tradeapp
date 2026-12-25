"""#588: the supplier's ownership PDF and certificate on a car, kept in the photo store (sealed; R2 with MEDIA_STORE=r2)
with only a key on the record, once the cutover is recorded by a build whose sweep knows them. Before that every write
is as before (sealed in place), so an older server never loses a PDF. Served only through the permission-checked
routes: the dealer gets TradeAPP's own report, admins alone the original and the certificate, a cover agent neither.
The one sweep keeps what a live or trashed car names; the move and the way back go both ways, exactly."""
import asyncio
import base64
import hashlib
import json

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_cartrust_at_rest import (CERT_PDF, REPORT_PDF, _fake_downloads, _keyed, _order, _sign, leaks,
                                   supplier_callback)
from test_r2_storage import fake  # noqa: F401  (the fake R2 fixture)

PDF_URL = "/api/kredo/cartrust/pdf/sub-b"

def _fresh(monkeypatch):
    from services import cartrust_files
    monkeypatch.setattr(cartrust_files, "_RECORDED", [None])  # nothing recorded; restored after the test


async def _callback(api, guid="g-1", **more):
    body = json.dumps(supplier_callback(guid=guid, **more)).encode()
    return await api.post("/api/kredo/cartrust/callback", content=body, headers=_sign(body))


async def _report(db):
    return (await db.submissions.find_one({"id": "sub-b"}))["reports"]["kredo_cartrust"]


def test_before_the_cutover_a_callback_writes_as_before_and_after_it_only_a_key(monkeypatch):
    import test_cartrust_at_rest
    from test_ownership_report import VENDOR  # a report with owners in it, so the dealer's own render has facts
    monkeypatch.setattr(test_cartrust_at_rest, "REPORT_PDF", VENDOR)  # what the fake download returns
    _keyed(monkeypatch)
    _fresh(monkeypatch)

    async def scenario(api, tokens, db):
        from core.storage import PostgresBlobs
        from services import cartrust_files
        _fake_downloads(monkeypatch, {}, [])
        await _order(db)
        await _callback(api)
        before = await _report(db)
        before_files = await PostgresBlobs().keys()
        await cartrust_files.confirm_cutover("test")
        await _order(db, guid="g-2")
        await _callback(api, guid="g-2", request_id="r-2")
        after = await _report(db)
        files = {k: (await PostgresBlobs().get(k))[0] for k in await PostgresBlobs().keys()}
        h = {who: auth(tokens[who]) for who in ("admin", "a", "b")}
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})  # dealer A covers cars
        served = {
            "admin": ((await api.get(f"{PDF_URL}?original=1", headers=h["admin"])).content,
                      (await api.get(f"{PDF_URL}?certificate=1", headers=h["admin"])).content),
            "owner": [(r.status_code, r.content) for r in (
                await api.get(PDF_URL, headers=h["b"]), await api.get(f"{PDF_URL}?original=1", headers=h["b"]),
                await api.get(f"{PDF_URL}?certificate=1", headers=h["b"]))],
            "agent": [(await api.get(f"{PDF_URL}{q}", headers=h["a"])).status_code
                      for q in ("", "?original=1", "?certificate=1")],
        }
        views = {who: (await api.get("/api/submissions/sub-b", headers=h[who])).json()["submission"]
                 for who in ("admin", "a", "b")}
        status = {who: (await api.get("/api/kredo/cartrust/status/sub-b", headers=h[who])).json() for who in ("b",)}
        return before, before_files, after, files, served, views, status

    before, before_files, after, files, served, views, status = run(monkeypatch, scenario)
    # Before: sealed in place, exactly as an older server writes and reads it; nothing in the store.
    assert before["pdf_b64"].startswith("fe1:") and before["certificate_b64"].startswith("fe1:")
    assert not before.get("pdf_key") and not before.get("certificate_key") and before_files == set()
    # After: only keys on the record; each file sealed in the store, under its hash, never the PDF itself.
    assert after.get("pdf_b64") is None and after.get("certificate_b64") is None
    pdf_key, cert_key = after["pdf_key"], after["certificate_key"]
    assert pdf_key.startswith("cartrust/pdf/") and cert_key.startswith("cartrust/certificate/")
    assert set(files) == {pdf_key, cert_key}
    for key, data in files.items():
        assert data.startswith(b"fe1:") and b"%PDF" not in data
        assert hashlib.sha256(data).hexdigest()[:40] == key.rsplit("/", 1)[-1]
    # Served through the routes: the admin the originals; the owner TradeAPP's own report only; an agent nothing.
    assert served["admin"] == (VENDOR, CERT_PDF)
    (code, body), original, certificate = served["owner"]
    assert code == 200 and body.startswith(b"%PDF") and body != VENDOR
    assert original[1] != VENDOR and certificate[0] == 403  # ?original=1 is ignored for a dealer
    assert served["agent"] == [403, 403, 403]
    admin = views["admin"]["reports"]["kredo_cartrust"]
    assert (admin["has_original_pdf"], admin["has_certificate"]) == (True, True)
    for who in ("a", "b"):  # the owner and a cover agent: no key, no flag, no bytes
        kct = views[who].get("reports", {}).get("kredo_cartrust") or {}
        assert not {"pdf_key", "certificate_key", "has_original_pdf", "has_certificate"} & set(kct)
        assert not leaks(views[who]), who
    assert not {"pdf_key", "certificate_key"} & set(status["b"]["report"] or {})


def test_the_sweep_keeps_what_live_and_trashed_cars_name_and_waits_for_a_restore(monkeypatch):
    """The one sweep (core/photo_store) keeps a file a live car names and one a trashed car names; deletes one nobody
    names. A car restored from the trash (even with no photo manifest) holds the sweep lock, so a sweep started
    mid-restore waits and keeps its file."""
    async def scenario(api, tokens, db):
        import docstore
        import trash
        from core import photo_store
        from services import cartrust_files
        k = {}
        for n in ("live", "trashed", "unused"):
            k[n], blob = cartrust_files._sealed_file(f"%PDF {n}".encode(), "pdf_b64")
            await photo_store.BLOBS.put(k[n], blob, "application/pdf")
        await db.submissions.insert_one({"id": "car-t", "dealership_id": "DB",
                                         "reports": {"kredo_cartrust": {"status": "completed", "pdf_key": k["trashed"]}}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": {
            "status": "completed", "pdf_key": k["live"]}}})
        entry = await trash.move_to_trash(db, "submissions", {"id": "car-t"}, label="t", reason="test")
        swept = await photo_store.sweep()
        left = await photo_store.BLOBS.keys()
        reached, release = asyncio.Event(), asyncio.Event()
        real = docstore.Collection.insert_many

        async def paused(self, *a, **kw):
            if self.name == "submissions":
                reached.set()
                await release.wait()
            return await real(self, *a, **kw)
        monkeypatch.setattr(docstore.Collection, "insert_many", paused)
        restoring = asyncio.ensure_future(trash.restore(db, entry["id"]))
        await reached.wait()
        await photo_store.BLOBS.put("original/unnamed", b"x" * 400, "image/jpeg")  # with nothing to delete it never waits
        sweeping = asyncio.ensure_future(photo_store.sweep())
        await asyncio.sleep(0.5)
        waited = not sweeping.done()
        release.set()
        await restoring
        return k, swept, left, waited, await sweeping, await photo_store.BLOBS.keys()

    k, swept, left, waited, swept_again, after = run(monkeypatch, scenario)
    assert swept == 1 and left == {k["live"], k["trashed"]}
    assert waited and swept_again == 1 and after == {k["live"], k["trashed"]}


def test_the_move_and_the_way_back_are_exact_and_fail_closed(monkeypatch):
    """The cutover move takes a car's sealed-in-place PDF and certificate into the store (AI results still current stay
    current); the way back puts them back on the record and into a trash entry, sealed in place, exactly; an older
    server's own value on the record wins over a key; a key whose file is gone fails the way back closed."""
    _fresh(monkeypatch)

    async def scenario(api, tokens, db):
        import trash
        from core import field_crypto, photo_store
        from routes import cartrust_reports, submission_ai as ai
        from services import cartrust_files
        from services.cartrust_store import seal_pdf
        sealed = {"pdf_b64": seal_pdf(base64.b64encode(REPORT_PDF).decode(), field_crypto.CARTRUST_PDF),
                  "certificate_b64": seal_pdf(base64.b64encode(CERT_PDF).decode(), field_crypto.CARTRUST_CERT)}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": {
            "status": "completed", **sealed}}})
        await db.submissions.insert_one({"id": "car-t", "dealership_id": "DB", "reports": {"kredo_cartrust": {
            "status": "completed", **sealed}}})
        rec = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        fp = ai._input_fp(rec, await ai._reports(rec))
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"ad_blurb": {"text": "x", "input_fp": fp}}})
        await photo_store.move_existing()  # not recorded: nothing moves
        untouched = bool((await _report(db)).get("pdf_b64"))
        await cartrust_files.confirm_cutover("test")
        await photo_store.move_existing()
        moved = await _report(db)
        rec = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        current = rec["ad_blurb"]["input_fp"] == ai._input_fp(rec, await ai._reports(rec))
        served = (await api.get(f"{PDF_URL}?original=1", headers=auth(tokens["admin"]))).content
        entry = await trash.move_to_trash(db, "submissions", {"id": "car-t"}, label="t", reason="test")
        back = await photo_store.restore_inline()
        restored = await _report(db)
        rec = await db.submissions.find_one({"id": "sub-b"}, {"_id": 0})
        still_current = rec["ad_blurb"]["input_fp"] == ai._input_fp(rec, await ai._reports(rec))
        bundle = (await db.trash.find_one({"id": entry["id"]}))["bundle"][0]["documents"][0]["reports"]["kredo_cartrust"]
        # An older server writes a new PDF on the record: its own value wins over the key.
        newer = seal_pdf(base64.b64encode(b"%PDF newer").decode(), field_crypto.CARTRUST_PDF)
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.pdf_b64": newer}})
        wins = cartrust_reports._decode(await cartrust_files.value(await _report(db), "pdf_b64"))
        # A key whose file is gone: never put back, and the way back says it is not safe.
        await db.submissions.insert_one({"id": "car-l", "reports": {"kredo_cartrust": {"pdf_key": "cartrust/pdf/" + "0" * 40}}})
        lost = await photo_store.restore_inline()
        return untouched, moved, current, served, back, restored, still_current, bundle, wins, lost

    untouched, moved, current, served, back, restored, still_current, bundle, wins, lost = run(monkeypatch, scenario)
    assert untouched
    assert "pdf_b64" not in moved and "certificate_b64" not in moved and moved["pdf_key"] and moved["certificate_key"]
    assert current and served == REPORT_PDF
    assert back["failed"] == [] and back["uncovered"] == [] and back["cartrust"] == 2  # the car, and the trash entry
    from routes.cartrust_reports import _decode
    from core import field_crypto
    for report in (restored, bundle):  # sealed in place again, as an older server reads it; the key kept
        assert report["pdf_b64"].startswith("fe1:") and _decode(report["pdf_b64"]) == REPORT_PDF
        assert _decode(report["certificate_b64"], field_crypto.CARTRUST_CERT) == CERT_PDF and report["pdf_key"]
    assert still_current and wins == b"%PDF newer"
    assert lost["failed"] == ["car-l"] and lost["uncovered"] == ["car-l"]


def test_a_vin_orders_pdfs_leave_the_order_only_once_recorded_for_orders(monkeypatch):
    """#589: a standalone VIN order's ownership PDF and certificate. A cutover recorded by a build whose sweep knew only
    cars (#588's) keeps them on the order, as before; recorded by this build, only a key. Served only through the
    order's routes: the admin the originals, the ordering dealer TradeAPP's own report, another dealer nothing. The
    move takes the older order's copies into the store, the sweep keeps both, and the way back puts both back."""
    import test_cartrust_at_rest
    from test_ownership_report import VENDOR
    monkeypatch.setattr(test_cartrust_at_rest, "REPORT_PDF", VENDOR)
    _keyed(monkeypatch)
    _fresh(monkeypatch)

    async def scenario(api, tokens, db):
        from core import photo_store
        from services import cartrust_files
        _fake_downloads(monkeypatch, {}, [])
        for n in (1, 2):
            await db.vin_report_orders.insert_one({"id": f"o-{n}", "user_id": "ub", "report_type": "kredo_cartrust",
                                                   "kredo_client_guid": f"g-o{n}", "status": "processing",
                                                   "vin": "WVWZZZ1KZAW000001", "make": "VW"})
        await db.migrations.insert_one({"id": cartrust_files.CUTOVER, "confirmed": True, "holders": ["submissions"]})
        await cartrust_files.load_cutover()  # recorded by #588's build: its sweep doesn't know orders
        await _callback(api, guid="g-o1")
        order = lambda n: db.vin_report_orders.find_one({"id": f"o-{n}"}, {"_id": 0})  # noqa: E731
        first = (await order(1))["result_data"]
        await cartrust_files.confirm_cutover("test")  # recorded by this build
        await _callback(api, guid="g-o2", request_id="r-2")
        second = (await order(2))["result_data"]
        h = {who: auth(tokens[who]) for who in ("admin", "a", "b")}
        url = "/api/vin-reports/o-2/pdf"
        served = {"admin": ((await api.get(f"{url}?original=1", headers=h["admin"])).content,
                            (await api.get(f"{url}?certificate=1", headers=h["admin"])).content),
                  "owner": [(r.status_code, r.content) for r in (await api.get(url, headers=h["b"]),
                                                                 await api.get(f"{url}?certificate=1", headers=h["b"]))],
                  "other": [(await api.get(f"{url}{q}", headers=h["a"])).status_code for q in ("", "?original=1")]}
        shown = [(await api.get("/api/vin-reports/o-2", headers=h["b"])).json(),
                 (await api.get("/api/vin-reports/mine", headers=h["b"])).json()]
        await photo_store.move_existing()
        moved = (await order(1))["result_data"]
        kept = await photo_store.BLOBS.keys()
        back = await photo_store.restore_inline()
        restored = [(await order(n))["result_data"] for n in (1, 2)]
        return first, second, served, shown, moved, kept, back, restored

    first, second, served, shown, moved, kept, back, restored = run(monkeypatch, scenario)
    assert first["pdf_b64"].startswith("fe1:") and first["certificate_b64"].startswith("fe1:")
    assert not first.get("pdf_key") and not first.get("certificate_key")
    assert second.get("pdf_b64") is None and second.get("certificate_b64") is None
    assert second["pdf_key"].startswith("cartrust/pdf/") and second["certificate_key"].startswith("cartrust/certificate/")
    assert served["admin"] == (VENDOR, CERT_PDF)
    (code, body), (cert_code, _) = served["owner"]
    assert code == 200 and body.startswith(b"%PDF") and body != VENDOR and cert_code == 403
    assert served["other"] == [403, 403]
    for view in shown:
        assert not leaks(view) and "pdf_key" not in json.dumps(view) and "certificate_key" not in json.dumps(view)
    assert "pdf_b64" not in moved and moved["pdf_key"] and moved["certificate_key"]
    assert {second["pdf_key"], second["certificate_key"], moved["pdf_key"], moved["certificate_key"]} <= kept
    assert back["failed"] == [] and back["uncovered"] == [] and back["cartrust"] == 2
    from core import field_crypto
    from routes.cartrust_reports import _decode
    for report in restored:  # sealed in place again, as an older server reads them
        assert _decode(report["pdf_b64"]) == VENDOR
        assert _decode(report["certificate_b64"], field_crypto.CARTRUST_CERT) == CERT_PDF


def test_a_trashed_vin_order_keeps_its_files_through_the_sweep_the_way_back_and_r2(fake, monkeypatch):  # noqa: F811
    """#625 review: a standalone VIN order in the trash is a holder too. Its trash move and restore hold the sweep lock
    (a sweep started mid-restore waits and keeps its files); the sweep keeps what the trashed order names; R2's
    references() names it, so the certified way back brings its files home; and the CarTrust way back puts its PDFs
    back inside the trash entry, sealed in place."""
    _fresh(monkeypatch)

    async def scenario(api, tokens, db):
        import docstore
        import trash
        from core import field_crypto, photo_store, r2, storage
        from routes.cartrust_reports import _decode
        from services import cartrust_files
        monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
        monkeypatch.setattr(photo_store, "BLOBS", storage._photo_store())  # writes to R2, reads R2 then Postgres
        await cartrust_files.confirm_cutover("test")
        blobs: dict = {}
        result = {**cartrust_files.fields("vin_report_orders", "pdf_b64", base64.b64encode(REPORT_PDF).decode(), blobs),
                  **cartrust_files.fields("vin_report_orders", "certificate_b64",
                                          base64.b64encode(CERT_PDF).decode(), blobs)}
        await docstore.prepare(db, ["vin_report_orders", *cartrust_files.TABLES])
        async with docstore.transaction(db):
            await db.vin_report_orders.insert_one({"id": "o-t", "user_id": "ub", "report_type": "kredo_cartrust",
                                                   "status": "completed", "result_data": result})
            await cartrust_files.store(blobs)
        keys = {result["pdf_key"], result["certificate_key"]}
        entry = await trash.move_to_trash(db, "vin_report_orders", {"id": "o-t"}, label="o-t", reason="test")
        swept = await photo_store.sweep()
        in_r2 = {k for k in keys if "photos/" + k in fake.objects}
        _live, _pdfs, entries = await r2.references()  # the trash entries the certified way back reads
        named = entry["id"] in entries and keys <= photo_store._bundle_keys(await db.trash.find_one({"id": entry["id"]}))
        # The way back of R2 brings the trashed order's files into Postgres, certified.
        monkeypatch.setattr(storage, "MEDIA_STORE", "postgres")
        certified = await r2.back_to_postgres(drained=True)
        in_pg = keys <= await storage.PostgresBlobs().keys()
        # A sweep started mid-restore, with a file to delete, waits for it, and keeps the order's files.
        await photo_store.BLOBS.put("original/unnamed", b"x" * 400, "image/jpeg")
        reached, release = asyncio.Event(), asyncio.Event()
        real = docstore.Collection.insert_many

        async def paused(self, *a, **kw):
            if self.name == "vin_report_orders":
                reached.set()
                await release.wait()
            return await real(self, *a, **kw)
        monkeypatch.setattr(docstore.Collection, "insert_many", paused)
        restoring = asyncio.ensure_future(trash.restore(db, entry["id"]))
        await reached.wait()
        sweeping = asyncio.ensure_future(photo_store.sweep())
        await asyncio.sleep(0.5)
        waited = not sweeping.done()
        release.set()
        await restoring
        swept_mid = await sweeping
        monkeypatch.setattr(docstore.Collection, "insert_many", real)
        kept = keys <= await photo_store.BLOBS.keys()
        # The CarTrust way back, with the order in the trash again: its PDFs back inside the entry, sealed in place.
        again = await trash.move_to_trash(db, "vin_report_orders", {"id": "o-t"}, label="o-t", reason="test")
        back = await photo_store.restore_inline()
        held = (await db.trash.find_one({"id": again["id"]}))["bundle"][0]["documents"][0]["result_data"]
        opened = (_decode(held["pdf_b64"]), _decode(held["certificate_b64"], field_crypto.CARTRUST_CERT))
        return swept, in_r2 == keys, named, certified, in_pg, waited, swept_mid, kept, back, opened

    swept, in_r2, named, certified, in_pg, waited, swept_mid, kept, back, opened = run(monkeypatch, scenario)
    assert swept == 0 and in_r2 and named
    assert certified["certified"] is True and in_pg
    assert waited and swept_mid == 1 and kept
    assert back["failed"] == [] and back["uncovered"] == [] and back["cartrust"] == 1
    assert opened == (REPORT_PDF, CERT_PDF)


def test_a_new_key_moves_report_files_and_every_record_that_names_them(fake, monkeypatch):  # noqa: F811
    """S10 of #1499: a report file is named by the hash of its sealed bytes, so sealing it with a new key makes a new
    file. The car, the VIN order and the trash entry naming it are changed with it, what was made from the car stays
    current, the old file goes with the next sweep, and then nothing needs the earlier key. In R2 and in Postgres."""
    from routes import submission_ai as ai
    _fresh(monkeypatch)

    async def scenario(api, tokens, db):
        import docstore
        import trash
        from core import field_crypto as fc, key_rotation as rotation, photo_store, storage
        from services import cartrust_files

        old, new = b"o" * 32, b"n" * 32
        await cartrust_files.confirm_cutover("test")
        await docstore.prepare(db, ["vin_report_orders", *cartrust_files.TABLES])

        async def named(coll, **query):
            return (await db[coll].find_one(query))

        for media in ("r2", "postgres"):
            monkeypatch.setattr(storage, "MEDIA_STORE", media)
            monkeypatch.setattr(photo_store, "BLOBS", storage._photo_store())
            monkeypatch.setattr(fc, "KEYS", [old])
            blobs: dict = {}
            report = {**cartrust_files.fields("submissions", "pdf_b64", base64.b64encode(REPORT_PDF).decode(), blobs),
                      **cartrust_files.fields("submissions", "certificate_b64",
                                              base64.b64encode(CERT_PDF).decode(), blobs)}
            async with docstore.transaction(db):
                await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust": report}})
                for order in ("o-live", "o-trash"):
                    await db.vin_report_orders.insert_one({"id": order + media, "user_id": "ub", "status": "completed",
                                                           "report_type": "kredo_cartrust", "result_data": report})
                await cartrust_files.store(blobs)
            entry = await trash.move_to_trash(db, "vin_report_orders", {"id": "o-trash" + media}, label="o", reason="test")
            car = await named("submissions", id="sub-b")
            stamp = ai._input_fp(car, await ai._reports(car))
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"ad_blurb": {"input_fp": stamp}}})

            monkeypatch.setattr(fc, "KEYS", [new, old])
            moved = await rotation.move_files(db, 1)
            assert (moved["files_updated"], moved["partial"]) == (1, 1)
            moved = await rotation.move_files(db, 100)
            assert moved["files_updated"] == 1 and not moved["partial"], moved
            assert not await rotation.move_files(db, 100)  # the old files, named by nothing, are left to the sweep
            assert (await rotation.scan_files(db))["files_key_2"] == 2
            assert await photo_store.sweep() == 2
            assert not (await rotation.scan_files(db))["files_key_2"]

            car = await named("submissions", id="sub-b")
            trashed = (await named("trash", id=entry["id"]))["bundle"][0]["documents"][0]["result_data"]
            held = [car["reports"]["kredo_cartrust"], trashed,
                    (await named("vin_report_orders", id="o-live" + media))["result_data"]]
            keys = [(r["pdf_key"], r["certificate_key"]) for r in held]
            assert len(set(keys)) == 1 and not set(keys[0]) & set(blobs)
            assert car["ad_blurb"]["input_fp"] == ai._input_fp(car, await ai._reports(car)) != stamp
            monkeypatch.setattr(fc, "KEYS", [new])  # the earlier key is gone, and both documents still open
            opened = await cartrust_files.resolved(held[0])
            assert cartrust_files.open_file(opened["pdf_b64"], fc.CARTRUST_PDF) == REPORT_PDF
            assert cartrust_files.open_file(opened["certificate_b64"], fc.CARTRUST_CERT) == CERT_PDF
        return True

    assert run(monkeypatch, scenario)


def test_a_damaged_report_file_never_keeps_the_others_waiting(fake, monkeypatch):  # noqa: F811
    """A pass of one file at a time, in R2 and in Postgres: the damaged report comes first and is passed by, the next pass
    moves the healthy one, and the damage is said by every pass until the file is repaired. Until then the earlier key is
    still needed."""
    _fresh(monkeypatch)

    async def scenario(api, tokens, db):
        import docstore
        from core import field_crypto as fc, key_rotation as rotation, photo_store, storage
        from services import cartrust_files

        old, new = b"o" * 32, b"n" * 32
        await cartrust_files.confirm_cutover("test")
        await docstore.prepare(db, ["vin_report_orders", *cartrust_files.TABLES])
        for media in ("postgres", "r2"):  # the bucket's part comes first, and never uses up every pass
            monkeypatch.setattr(storage, "MEDIA_STORE", media)
            monkeypatch.setattr(photo_store, "BLOBS", storage._photo_store())
            monkeypatch.setattr(fc, "KEYS", [old])
            blobs: dict = {}
            reports = [cartrust_files.fields("submissions", "pdf_b64", base64.b64encode(REPORT_PDF + b"%d" % n).decode(), blobs)
                       for n in range(3)]
            reports.sort(key=lambda r: r["pdf_key"])
            async with docstore.transaction(db):
                for n, report in enumerate(reports):
                    await db.vin_report_orders.insert_one({"id": f"{media}-{n}", "user_id": "ub", "status": "completed",
                                                           "report_type": "kredo_cartrust", "result_data": report})
                await cartrust_files.store(blobs)
            first, whole = reports[0]["pdf_key"], blobs[reports[0]["pdf_key"]]

            async def put(data):
                if media == "r2":
                    await photo_store.BLOBS.put(first, data, "application/octet-stream")
                else:
                    await db[storage.PostgresBlobs.COLL].update_one(
                        {"id": first}, {"$set": {"data": base64.b64encode(data).decode()}})
            await put(whole[:-1] + bytes([whole[-1] ^ 1]))

            monkeypatch.setattr(fc, "KEYS", [new, old])
            passes = [await rotation.move_files(db, 1) for _ in range(3)]
            assert [p["files_updated"] for p in passes] == [0, 1, 1], (media, passes)
            assert [p["files_unreadable"] for p in passes] == [1, 1, 1]
            assert {rotation.verdict(p, [])[0] for p in passes} == {2}
            keys = [(await db.vin_report_orders.find_one({"id": f"{media}-{n}"}))["result_data"]["pdf_key"] for n in range(3)]
            assert keys[0] == first and not set(keys[1:]) & set(blobs)
            again = await rotation.move_files(db, 1)  # the next round tries it again, and it is still in the way of the key
            assert (again["files_unreadable"], again["files_updated"]) == (1, 0) and rotation.verdict(again, [])[0] == 2
            await photo_store.sweep()
            counts = await rotation.scan_files(db)
            assert counts["files_key_2"] == 1 and rotation.verdict(counts, [rotation.ALWAYS_UNCHECKED])[0] == 1

            await put(whole)  # repaired from a copy
            while (last := await rotation.move_files(db, 1)) and not last["files_updated"]:
                assert last["files_unreadable"]  # the round that saw the damage ends first
            await photo_store.sweep()
            assert not await rotation.move_files(db, 1)
            assert not (await rotation.scan_files(db))["files_key_2"]
        return True

    assert run(monkeypatch, scenario)


def test_advert_text_stays_current_through_a_new_key_and_the_trash(monkeypatch):
    """The report a car carries is an input of its advert text, and a new key changes only its seals. The text is never paid
    for again for that: on a live car, on one in the trash while the key changes, and on one restored before the key command
    ran. A text that was out of date stays so."""
    _keyed(monkeypatch)
    _fresh(monkeypatch)
    monkeypatch.setenv("RECORD_ENCRYPTION_V2", "on")

    async def scenario(api, tokens, db):
        import trash
        from core import field_crypto as fc, key_rotation as rotation
        from routes import submission_ai as ai
        from services import cartrust_files

        monkeypatch.setattr(ai, "OPENAI_ENABLED", True)
        _fake_downloads(monkeypatch, {}, [])
        await cartrust_files.confirm_cutover("test")
        await _order(db)
        await _callback(api)
        await db.report_orders.insert_many([
            {"id": "z", "submission_id": "sub-b", "type": "service", "status": "delivered", "ordered_at": "2026-12-01T08:00:00Z",
             "result": {"services": [1.0, 2]}, "answer": {"kept": 1}, "cost_zar": 12},
            {"id": "a", "submission_id": "sub-b", "type": "spec", "status": "delivered", "ordered_at": "2026-12-02T08:00:00Z"},
            {"id": "p", "submission_id": "sub-b", "type": "accident", "status": "processing", "ordered_at": "2026-11-02T08:00:00Z"}])
        car = await db.submissions.find_one({"id": "sub-b"})
        text = {"headline": "Paid for once", "input_fp": ai._input_fp(car, await ai._reports(car)),
                "generated_at": "2026-12-20T08:00:00+00:00", "prompt_version": ai.AI_PROMPT_VERSION}
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"ad_blurb": text}})
        stale = {**{k: v for k, v in car.items() if k != "_id"}, "id": "sub-stale", "reference": "TA-STALE",
                 "ad_blurb": {**text, "input_fp": "of another day"}}
        await db.submissions.insert_one(stale)

        async def advert():
            r = await api.post("/api/submissions/sub-b/ad-blurb", headers=auth(tokens["b"]))
            assert r.status_code == 200, r.text  # nothing here answers for the text's supplier
            return r.json()["headline"]

        async def rotate():
            while (await rotation.scan(db, apply=True, kind="field", limit=1))["updated"]:
                pass
            assert (await rotation.move_files(db, 100))["files_updated"]

        async def bin_(sid):
            return (await trash.move_to_trash(db, "submissions", {"id": sid}, label=sid, reason="test", related=[
                ("report_orders", {"submission_id": sid})]))["id"]

        keys = [bytes([n]) * 32 for n in range(1, 4)]
        first = list(fc.KEYS)
        seals = {car["reports"]["kredo_cartrust"]["callback_payload"]["sealed"]}
        assert await advert() == "Paid for once"

        monkeypatch.setattr(fc, "KEYS", [keys[0], *first])
        await rotate()  # both cars live
        assert await advert() == "Paid for once"

        entries = [await bin_(sid) for sid in ("sub-b", "sub-stale")]
        monkeypatch.setattr(fc, "KEYS", [keys[1], keys[0], *first])
        await rotate()  # both in the trash
        for entry in entries:
            await trash.restore(db, entry)
        assert await advert() == "Paid for once"

        entry = await bin_("sub-b")
        monkeypatch.setattr(fc, "KEYS", [keys[2], keys[1], keys[0], *first])
        await trash.restore(db, entry)  # sealed with the newest key by the restore itself
        assert await advert() == "Paid for once"

        car = await db.submissions.find_one({"id": "sub-b"})
        seals.add(car["reports"]["kredo_cartrust"]["callback_payload"]["sealed"])
        assert len(seals) == 2 and fc._kid(keys[2]) in seals.pop() + seals.pop()  # the seals did change
        assert (await db.submissions.find_one({"id": "sub-stale"}))["ad_blurb"]["input_fp"] == "of another day"
        return True

    assert run(monkeypatch, scenario)


def test_the_way_back_never_certifies_a_damaged_value_beside_a_key(monkeypatch):
    """#624 review: a record (live, or in a trash entry) naming a good file by key, with its own value on the record
    damaged, is not safe for an older server, which reads only that value. The way back fails closed on it (failed and
    uncovered), never overwrites it, and certifies once the damaged value is removed (the stored file goes back,
    verified). A newer intact value beside a key is kept and certifies."""
    _fresh(monkeypatch)

    async def scenario(api, tokens, db):
        import trash
        from core import field_crypto, photo_store
        from services import cartrust_files
        from services.cartrust_store import seal_pdf
        seal = lambda pdf, kind: seal_pdf(base64.b64encode(pdf).decode(), kind)  # noqa: E731
        good = {"pdf_b64": seal(REPORT_PDF, field_crypto.CARTRUST_PDF),
                "certificate_b64": seal(CERT_PDF, field_crypto.CARTRUST_CERT)}
        for car in ("sub-b", "car-t", "car-n"):
            await db.submissions.update_one({"id": car}, {"$set": {"dealership_id": "DB", "reports.kredo_cartrust": {
                "status": "completed", **good}}}, upsert=True)
        await cartrust_files.confirm_cutover("test")
        await photo_store.move_existing()
        entry = await trash.move_to_trash(db, "submissions", {"id": "car-t"}, label="t", reason="test")
        broken = good["pdf_b64"][:-12] + "AAAAAAAAAAAA"  # sealed, but won't open
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"reports.kredo_cartrust.pdf_b64": broken}})
        locked = await db.trash.find_one({"id": entry["id"]})
        locked["bundle"][0]["documents"][0]["reports"]["kredo_cartrust"]["certificate_b64"] = broken
        await db.trash.update_one({"id": entry["id"]}, {"$set": {"bundle": locked["bundle"]}})
        newer = seal(b"%PDF newer", field_crypto.CARTRUST_PDF)  # an older server's newer value, beside the key
        await db.submissions.update_one({"id": "car-n"}, {"$set": {"reports.kredo_cartrust.pdf_b64": newer}})
        refused = await photo_store.restore_inline()
        kept = (await _report(db))["pdf_b64"]
        await db.submissions.update_one({"id": "sub-b"}, {"$unset": {"reports.kredo_cartrust.pdf_b64": ""}})
        locked["bundle"][0]["documents"][0]["reports"]["kredo_cartrust"].pop("certificate_b64")
        await db.trash.update_one({"id": entry["id"]}, {"$set": {"bundle": locked["bundle"]}})
        fixed = await photo_store.restore_inline()
        car_n = (await db.submissions.find_one({"id": "car-n"}))["reports"]["kredo_cartrust"]
        bundle = (await db.trash.find_one({"id": entry["id"]}))["bundle"][0]["documents"][0]["reports"]["kredo_cartrust"]
        return entry["id"], broken, refused, kept, fixed, await _report(db), car_n, bundle

    entry, broken, refused, kept, fixed, report, car_n, bundle = run(monkeypatch, scenario)
    from core import field_crypto
    from routes.cartrust_reports import _decode
    assert set(refused["failed"]) == {"sub-b", f"trash:{entry}"} and set(refused["uncovered"]) == set(refused["failed"])
    assert kept == broken  # never overwritten
    assert fixed["failed"] == [] and fixed["uncovered"] == []
    assert _decode(report["pdf_b64"]) == REPORT_PDF and report["pdf_key"]
    assert _decode(bundle["certificate_b64"], field_crypto.CARTRUST_CERT) == CERT_PDF
    assert _decode(car_n["pdf_b64"]) == b"%PDF newer"  # the newer value on the record is kept


def test_the_weekly_check_opens_moved_reports_from_the_store(monkeypatch):
    """#572's weekly check of stored reports reads each document as its readers do (cartrust_files.resolved): a report
    whose PDF and certificate moved to the store is checked from there and is not damaged; once a file is missing from
    the store, it is reported, the certificate's too."""
    _fresh(monkeypatch)

    async def scenario(api, tokens, db):
        from core import field_crypto, photo_store
        from routes import cartrust_reports
        from services import cartrust_files
        from services.cartrust_ownership import OWNERSHIP_DERIVATION_VERSION, source_fingerprint
        from services.cartrust_store import seal_pdf
        seal = lambda pdf, kind: seal_pdf(base64.b64encode(pdf).decode(), kind)  # noqa: E731
        stamp = {"v": OWNERSHIP_DERIVATION_VERSION, "source": source_fingerprint({}, REPORT_PDF)}
        for car in ("sub-b", "car-c"):
            await db.submissions.update_one({"id": car}, {"$set": {"dealership_id": "DB", "reports.kredo_cartrust": {
                "status": "completed", "ownership_derivation": stamp,
                "pdf_b64": seal(REPORT_PDF, field_crypto.CARTRUST_PDF),
                "certificate_b64": seal(CERT_PDF, field_crypto.CARTRUST_CERT)}}}, upsert=True)
        await cartrust_files.confirm_cutover("test")
        await photo_store.move_existing()
        moved = await cartrust_reports.verify_stored_reports()
        gone = (await db.submissions.find_one({"id": "car-c"}))["reports"]["kredo_cartrust"]
        await photo_store.BLOBS.delete([gone["certificate_key"]])
        no_cert = await cartrust_reports.verify_stored_reports(now=10 ** 10)
        await photo_store.BLOBS.delete([gone["pdf_key"]])
        no_pdf = await cartrust_reports.verify_stored_reports(now=10 ** 11)
        return moved, no_cert, no_pdf

    moved, no_cert, no_pdf = run(monkeypatch, scenario)
    assert moved["checked"] == 2 and moved["damaged"] == [] and moved["done"]
    assert no_cert["damaged"] == [("submissions", "car-c", "its certificate can't be opened")]
    assert no_pdf["damaged"] == [("submissions", "car-c", "its PDF can't be opened")]


def test_in_r2_the_file_is_sealed_twice_and_the_way_back_brings_it_home(fake, monkeypatch):  # noqa: F811
    """MEDIA_STORE=r2: a new car's PDF goes to R2 (sealed under its kind, then under its object name), is served from
    there, is named by the references R2's copy, drop and way back certify, and comes back into Postgres, certified."""
    _keyed(monkeypatch)
    _fresh(monkeypatch)

    async def scenario(api, tokens, db):
        from core import photo_store, r2, storage
        from services import cartrust_files
        monkeypatch.setattr(storage, "MEDIA_STORE", "r2")
        monkeypatch.setattr(photo_store, "BLOBS", storage._photo_store())
        _fake_downloads(monkeypatch, {}, [])
        await cartrust_files.confirm_cutover("test")
        await _order(db)
        await _callback(api)
        key = (await _report(db))["pdf_key"]
        in_r2 = fake.objects.get("photos/" + key, (b"",))[0]
        in_pg = await storage.PostgresBlobs().keys()
        served = (await api.get(f"{PDF_URL}?original=1", headers=auth(tokens["admin"]))).content
        named = key in (await r2.references())[0]
        monkeypatch.setattr(storage, "MEDIA_STORE", "postgres")
        back = await r2.back_to_postgres(drained=True)
        home = await storage.PostgresBlobs().get(key)
        return key, in_r2, in_pg, served, named, back, home

    key, in_r2, in_pg, served, named, back, home = run(monkeypatch, scenario)
    assert in_r2.startswith(b"fe1:") and b"%PDF" not in in_r2 and in_pg == set()
    assert served == REPORT_PDF and named
    assert back["certified"] is True and home is not None
    assert hashlib.sha256(home[0]).hexdigest()[:40] == key.rsplit("/", 1)[-1]
