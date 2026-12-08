"""Start-up checks the vehicle catalogue with a checksum computed inside Postgres: a normal start reads no catalogue
rows (it used to download all ~40 MB at every start). The monthly upload records it too, and is never undone."""
import asyncio

import pytest

import docstore
from test_api_core import auth, run as run_api
from test_docstore import URL, run
from test_flatfile_csv import HEADER, ROWS, to_csv

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")


def catalogue_reads(monkeypatch) -> list:
    """Every vehicle_specs.find() call from here on."""
    reads, real = [], docstore.Collection.find

    def find(self, *a, **k):
        if self.name == "vehicle_specs":
            reads.append(a)
        return real(self, *a, **k)
    monkeypatch.setattr(docstore.Collection, "find", find)
    return reads


def use(monkeypatch, tmp_path, db, bundled):
    import core.startup as startup
    import routes.vehicles as vehicles
    for mod in (startup, vehicles):
        monkeypatch.setattr(mod, "db", db)
    monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})
    monkeypatch.setattr(startup, "KREDO_SPECS_PATH", tmp_path)  # exists: the bundled file
    monkeypatch.setattr(startup, "_read_kredo_specs", lambda: [dict(r) for r in bundled])
    return startup, vehicles


def test_content_checksum_ignores_row_order_and_dropped_fields():
    async def t(db):
        rows = [{"make": "VW", "model": "Polo", "kw": 70}, {"make": "BMW", "model": "X5", "kw": 250}]
        await db.a.insert_many([{**r, "id": f"a{i}", "spec_source": "kredo"} for i, r in enumerate(rows)])
        await db.a.insert_one({"make": "Own", "spec_source": "custom"})  # outside the filter
        await db.b.insert_many([{**r, "id": f"b{i}", "spec_source": "kredo"} for i, r in enumerate(reversed(rows))])
        kredo, drop = {"spec_source": "kredo"}, ["id", "_id"]
        a = await db.a.content_checksum(kredo, drop)
        assert a == await db.b.content_checksum(kredo, drop) and a[0] == 2
        assert (await db.a.content_checksum(kredo, ["_id"]))[1] != (await db.b.content_checksum(kredo, ["_id"]))[1]
        await db.b.update_one({"model": "Polo"}, {"$set": {"kw": 71}})
        assert (await db.b.content_checksum(kredo, drop))[1] != a[1]
        assert await db.empty.content_checksum(kredo, drop) == await db.empty2.content_checksum(kredo, drop)
        with pytest.raises(Exception, match="exactly"):
            await db.a.content_checksum({"kw": {"$gt": 1}})  # not judged exactly in SQL: refused, never guessed
    run(t)


def test_content_diff_counts_added_removed_and_changed():
    async def t(db):
        old = [{"make": "VW", "model": "Polo", "kw": 70}, {"make": "VW", "model": "Golf"}, {"make": "BMW", "model": "X5"}]
        new = [{"make": "VW", "model": "Polo", "kw": 71}, {"make": "VW", "model": "Golf"}, {"make": "VW", "model": "Up"}]
        await db.s.insert_many([{**r, "id": f"o{i}", "g": "old", "spec_source": "kredo"} for i, r in enumerate(old)]
                               + [{**r, "id": f"n{i}", "g": "new", "spec_source": "kredo"} for i, r in enumerate(new)])
        diff = await db.s.content_diff({"spec_source": "kredo"}, "g", "new", ["make", "model"], ["id", "g", "_id"],
                                         watch=["kw"])
        assert diff == {"added": 1, "removed": 1, "changed": 1, "watch_changed": 1}
    run(t)


def test_normal_start_reads_no_catalogue_rows(monkeypatch, tmp_path):
    async def t(db):
        from routes.vehicles import catalogue_digest
        startup, _ = use(monkeypatch, tmp_path, db, [{"make": "Other", "model": "File"}])
        rows = [{"make": "VW", "model": "Polo", "id": "x1", "spec_source": "kredo"},
                {"make": "VW", "model": "Golf", "id": "x2", "spec_source": "kredo"}]
        await db.vehicle_specs.insert_many([dict(r) for r in rows])
        # A trusted marker from before db_checksum existed.
        await db.catalogue_versions.insert_one({"_id": "vehicle_specs", "rows": 2, "digest": catalogue_digest(rows),
                                                "source": "reload", "verified": True})
        reads = catalogue_reads(monkeypatch)

        async def start():
            reads.clear()
            await startup.verify_catalogue()
            return len(reads), (await startup.catalogue_status())["verified"]

        # 1. First start after the change: reads the rows once, verifies them, records db_checksum.
        assert await start() == (1, True)
        recorded = (await db.catalogue_versions.find_one({"_id": "vehicle_specs"}))["db_checksum"]
        assert recorded["rows"] == 2 and recorded["digest"] == catalogue_digest(rows)
        # 2. Every start after: no rows read.
        assert await start() == (0, True)
        assert await start() == (0, True)
        # 3. A changed row: the checksum differs, the full check runs and flags it (the bundled file is another
        #    catalogue, so nothing is replaced); the trusted record is kept.
        await db.vehicle_specs.update_one({"model": "Golf"}, {"$set": {"kw": 99}})
        assert await start() == (1, False)
        assert (await db.catalogue_versions.find_one({"_id": "vehicle_specs"}))["db_checksum"] == recorded
        # 4. Put back as it was: the checksum matches again, verified without reading a row.
        await db.vehicle_specs.update_one({"model": "Golf"}, {"$unset": {"kw": ""}})
        assert await start() == (0, True)
    run(t)


def test_monthly_reload_is_cheap_at_start_and_never_undone_by_the_older_bundled_file(monkeypatch, tmp_path):
    """The upload writes its file into the container, so after a redeploy the bundled file is last month's. The
    marker records the upload, so start-up neither reads the rows nor 'repairs' them back to the older file."""
    async def t(db):
        older = [{"make": "VW", "model": "Polo"}, {"make": "VW", "model": "Golf"}, {"make": "BMW", "model": "X5"}]
        startup, vehicles = use(monkeypatch, tmp_path, db, older)
        await db.vehicle_specs.insert_many([{**r, "id": f"x{i}", "spec_source": "kredo"} for i, r in enumerate(older)])
        await startup.verify_catalogue()  # adopted: equals the bundled file
        monthly = [{"make": "VW", "model": "Polo", "kw": 70}, {"make": "VW", "model": "Golf"}, {"make": "VW", "model": "Up"}]
        deleted, inserted, report = await vehicles._replace_kredo_specs([dict(r) for r in monthly])
        assert (deleted, inserted, report["changes"]) == (3, 3, {"added": 1, "removed": 1, "changed": 1, "price_changed": 0})

        reads = catalogue_reads(monkeypatch)
        await startup.verify_catalogue()  # the redeploy: bundled file is still `older`
        assert reads == [] and (await startup.catalogue_status())["verified"] is True

        async def models():
            return sorted(r["model"] for r in await db.vehicle_specs.find({"spec_source": "kredo"}).to_list(None))
        assert await models() == ["Golf", "Polo", "Up"]
        # Even when the monthly rows are damaged, the older file is never loaded over them: flagged for an admin.
        await db.vehicle_specs.delete_many({"model": "Up"})
        await startup.verify_catalogue()
        assert await models() == ["Golf", "Polo"] and (await startup.catalogue_status())["verified"] is False
    run(t)


async def outside_transaction(coro_fn):
    """Run a write on its own connection and commit it now, even when called from inside a transaction."""
    token = docstore._TX_CONN.set(None)
    try:
        return await coro_fn()
    finally:
        docstore._TX_CONN.reset(token)


async def advisory_locks(db, key: str, granted: bool) -> int:
    """How many backends hold (granted=True) or wait for (False) the advisory lock `key`, from pg_locks."""
    pool = await db.client._pool.get()
    async with pool.acquire() as c:
        return await c.fetchval("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted = $2 AND "
                                "((classid::bigint << 32) | objid::bigint) = hashtext($1)::bigint", key, granted)


async def waiting_for_reload_lock(db, key: str = "vehicle-specs-reload") -> None:
    """Return once a transaction is queued on the lock (seen in pg_locks), so a test can order two of them exactly."""
    for _ in range(500):
        if await advisory_locks(db, key, granted=False):
            return
        await asyncio.sleep(0.01)
    raise AssertionError(f"nothing queued on {key!r}")


def test_locked_transaction_waits_and_then_sees_the_holder(monkeypatch):
    """#543 review (pooler safety): transaction(lock=...) uses a transaction-scoped lock taken by its first
    statement. Under contention it waits for the holder and its snapshot then includes the holder's commit; once
    both end, no lock is left anywhere (nothing outlives a transaction, as a transaction-mode pooler needs)."""
    async def t(db):
        key = "test-lock-contention"
        await db.c.insert_one({"n": 0})
        hold, inside = asyncio.Event(), asyncio.Event()

        async def holder():
            async with docstore.transaction(db, lock=key):
                await db.c.insert_one({"n": 1})
                inside.set()
                await hold.wait()

        async def reader():
            async with docstore.transaction(db, isolation="repeatable_read", lock=key):
                return await db.c.count_documents({})
        h = asyncio.create_task(holder())
        await inside.wait()
        assert await advisory_locks(db, key, granted=True) == 1
        r = asyncio.create_task(reader())
        await waiting_for_reload_lock(db, key)
        hold.set()
        await h
        assert await r == 2  # its snapshot was taken once it held the lock: the holder's row is in it
        assert await advisory_locks(db, key, granted=True) == 0 and await advisory_locks(db, key, granted=False) == 0
        with pytest.raises(RuntimeError):
            async with docstore.transaction(db, lock=key):
                raise RuntimeError("rolled back")
        assert await advisory_locks(db, key, granted=True) == 0  # released by the rollback too
    run(t)


def test_cancelled_while_waiting_for_the_lock_leaves_nothing_behind(monkeypatch):
    async def t(db):
        key = "test-lock-cancel"
        hold, inside = asyncio.Event(), asyncio.Event()

        async def holder():
            async with docstore.transaction(db, lock=key):
                inside.set()
                await hold.wait()

        async def waiter():
            async with docstore.transaction(db, lock=key):
                return "got it"
        h = asyncio.create_task(holder())
        await inside.wait()
        w = asyncio.create_task(waiter())
        await waiting_for_reload_lock(db, key)
        w.cancel()
        with pytest.raises(asyncio.CancelledError):
            await w
        for _ in range(300):  # the cancel reaches the server: its wait is withdrawn
            if not await advisory_locks(db, key, granted=False):
                break
            await asyncio.sleep(0.01)
        assert await advisory_locks(db, key, granted=False) == 0
        hold.set()
        await h
        assert await advisory_locks(db, key, granted=True) == 0
        await asyncio.wait_for(waiter(), 5)  # the key is free at once: nothing was left holding it
    run(t)


def test_lock_wait_is_bounded(monkeypatch):
    async def t(db):
        key = "test-lock-bounded"
        monkeypatch.setattr(docstore, "LOCK_WAIT", 0.3)
        hold, inside = asyncio.Event(), asyncio.Event()

        async def holder():
            async with docstore.transaction(db, lock=key):
                inside.set()
                await hold.wait()
        h = asyncio.create_task(holder())
        await inside.wait()
        with pytest.raises(TimeoutError):
            async with docstore.transaction(db, lock=key):
                pass
        hold.set()
        await h
    run(t)


def test_row_changed_between_validation_and_checksum_is_not_blessed(monkeypatch, tmp_path):
    """#543 review: the checksum recorded describes exactly the rows validated (one snapshot). A row changed while
    the check runs is not folded into the trusted checksum: the next start sees it and flags it."""
    async def t(db):
        from routes.vehicles import catalogue_digest
        startup, vehicles = use(monkeypatch, tmp_path, db, [{"make": "Other", "model": "File"}])
        rows = [{"make": "VW", "model": "Polo", "id": "x1", "spec_source": "kredo"},
                {"make": "VW", "model": "Golf", "id": "x2", "spec_source": "kredo"}]
        await db.vehicle_specs.insert_many([dict(r) for r in rows])
        await db.catalogue_versions.insert_one({"_id": "vehicle_specs", "rows": 2, "digest": catalogue_digest(rows),
                                                "source": "reload", "verified": True})
        real = vehicles.catalogue_checksum

        async def mutate_first(digest):  # the rows were read and digested; now someone edits one, then the checksum
            await outside_transaction(lambda: db.vehicle_specs.update_one({"model": "Golf"}, {"$set": {"kw": 1}}))
            monkeypatch.setattr(vehicles, "catalogue_checksum", real)
            return await real(digest)
        monkeypatch.setattr(vehicles, "catalogue_checksum", mutate_first)
        await startup.verify_catalogue()
        assert (await startup.catalogue_status())["verified"] is True  # the rows it validated were the trusted ones
        await startup.verify_catalogue()  # next start: the edited row is caught, not trusted
        status = await startup.catalogue_status()
        assert status["verified"] is False and "does not match" in status["reason"]
    run(t)


def test_reload_committing_during_the_check_is_never_undone(monkeypatch, tmp_path):
    """#543 review: a reload holds the lock when the check starts. The check waits for the lock and only then takes
    its snapshot, which includes the reload, so its repair never undoes it."""
    async def t(db):
        bundled = [{"make": "VW", "model": "Polo"}, {"make": "VW", "model": "Golf"}, {"make": "BMW", "model": "X5"}]
        monthly = [{"make": "VW", "model": "Up"}, {"make": "VW", "model": "Golf", "kw": 81}]
        startup, vehicles = use(monkeypatch, tmp_path, db, bundled)
        await vehicles._replace_kredo_specs([dict(r) for r in bundled])
        await db.vehicle_specs.delete_many({"model": "X5"})  # damaged: the check would repair from the bundled file
        hold, entered, real_insert = asyncio.Event(), asyncio.Event(), docstore.Collection.insert_many

        async def paused_insert(self, *a, **k):
            if not entered.is_set():  # the reload's first insert: it holds the lock here
                entered.set()
                await hold.wait()
            return await real_insert(self, *a, **k)
        monkeypatch.setattr(docstore.Collection, "insert_many", paused_insert)
        reload = asyncio.create_task(vehicles._replace_kredo_specs([dict(r) for r in monthly]))
        await entered.wait()
        check = asyncio.create_task(startup.verify_catalogue())
        await waiting_for_reload_lock(db)  # the check has its snapshot and waits for the lock
        hold.set()
        await reload
        await check
        models = sorted(r["model"] for r in await db.vehicle_specs.find({"spec_source": "kredo"}).to_list(None))
        assert models == ["Golf", "Up"] and (await startup.catalogue_status())["verified"] is True
        reads = catalogue_reads(monkeypatch)
        await startup.verify_catalogue()
        assert reads == []  # the marker and checksum are the reload's
    run(t)


def test_reload_waits_for_a_check_in_progress(monkeypatch, tmp_path):
    """#543 review, the other order: the check holds the lock and is repairing; a reload started meanwhile waits for
    it and then wins."""
    async def t(db):
        bundled = [{"make": "VW", "model": "Polo"}, {"make": "VW", "model": "Golf"}, {"make": "BMW", "model": "X5"}]
        monthly = [{"make": "VW", "model": "Up"}]
        startup, vehicles = use(monkeypatch, tmp_path, db, bundled)
        real_replace = vehicles._replace_kredo_specs
        await real_replace([dict(r) for r in bundled])
        await db.vehicle_specs.delete_many({"model": "X5"})
        hold, entered = asyncio.Event(), asyncio.Event()

        async def paused_repair(rows, **k):  # the check decided to repair, holding the lock
            entered.set()
            await hold.wait()
            return await real_replace(rows, **k)
        monkeypatch.setattr(vehicles, "_replace_kredo_specs", paused_repair)
        check = asyncio.create_task(startup.verify_catalogue())
        await entered.wait()
        reload = asyncio.create_task(real_replace([dict(r) for r in monthly]))
        await waiting_for_reload_lock(db)
        hold.set()
        await check
        await reload
        models = sorted(r["model"] for r in await db.vehicle_specs.find({"spec_source": "kredo"}).to_list(None))
        assert models == ["Up"] and (await startup.catalogue_status())["verified"] is True
        reads = catalogue_reads(monkeypatch)
        await startup.verify_catalogue()
        assert reads == []
    run(t)


URL_UPLOAD = "/api/admin/vehicle-specs/upload-flatfile"
URL_CONFIRM = "/api/admin/vehicle-specs/upload-flatfile/confirm"


def csv_file(**kw) -> dict:
    return {"file": ("TU-FlatFile.csv", to_csv(**kw).encode("utf-8-sig"), "text/csv")}


def uploads(monkeypatch, tmp_path):
    import core.startup as startup
    import routes.vehicles as vehicles
    monkeypatch.setattr(vehicles, "KREDO_SPECS_PATH", tmp_path / "specs.json.gz")
    monkeypatch.setattr(startup, "KREDO_SPECS_PATH", tmp_path / "specs.json.gz")
    monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})
    return startup, vehicles


def test_catalogue_upload_is_previewed_then_confirmed(monkeypatch, tmp_path):
    """The owner, 8 Dec: an upload only previews; the catalogue changes only on a confirm with its token, by the
    same admin within 30 minutes, after "I understand" when there are warnings. An older file warns."""
    from datetime import datetime, timezone
    from scripts.import_kredo_flatfile import convert_workbook_to_specs, workbook_from_csv
    startup, vehicles = uploads(monkeypatch, tmp_path)
    this_year = datetime.now(timezone.utc).year
    file_rows, _ = convert_workbook_to_specs(workbook_from_csv(to_csv().encode()))  # 3 vehicles, newest 2024

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        # Loaded: the file's 3 vehicles at other prices, plus one of this year that the file doesn't have.
        loaded = [{**r, "new_list_price_zar": 1.0} for r in file_rows] + [
            {"make": "Volkswagen", "model": "POLO", "derivative": "POLO NEW", "year_of_production": this_year}]
        await vehicles._replace_kredo_specs([dict(r) for r in loaded])
        before = await db.catalogue_versions.find_one({"_id": "vehicle_specs"})

        async def catalogue():
            return await db.vehicle_specs.count_documents({}), await db.catalogue_versions.find_one({"_id": "vehicle_specs"})

        out = {}
        p1 = await api.post(URL_UPLOAD, headers=admin, files=csv_file())
        out["preview"], out["after_preview"] = p1.json(), await catalogue()
        out["no_tick"] = await api.post(URL_CONFIRM, headers=admin, json={"token": p1.json()["token"]})
        out["wrong_token"] = await api.post(URL_CONFIRM, headers=admin, json={"token": "nope", "acknowledged": True})
        await db.catalogue_previews.update_many({}, {"$set": {"expires_at": "2000-01-01T00:00:00+00:00"}})
        out["expired"] = await api.post(URL_CONFIRM, headers=admin, json={"token": p1.json()["token"], "acknowledged": True})
        p2 = (await api.post(URL_UPLOAD, headers=admin, files=csv_file())).json()
        await db.catalogue_previews.update_many({}, {"$set": {"admin_id": "another-admin"}})
        out["wrong_user"] = await api.post(URL_CONFIRM, headers=admin, json={"token": p2["token"], "acknowledged": True})
        out["after_refusals"] = await catalogue()
        p3 = (await api.post(URL_UPLOAD, headers=admin, files=csv_file())).json()
        out["confirm"] = await api.post(URL_CONFIRM, headers=admin, json={"token": p3["token"], "acknowledged": True})
        out["again"] = await api.post(URL_CONFIRM, headers=admin, json={"token": p3["token"], "acknowledged": True})
        out["after_confirm"] = await catalogue()
        out["models"] = sorted(r["derivative"] for r in await db.vehicle_specs.find({}).to_list(None))
        reads = catalogue_reads(monkeypatch)
        await startup.verify_catalogue()
        out["start_reads"] = len(reads)
        out["audit"] = sorted(e["event"] for e in await db.audit_events.find(
            {"event": {"$in": ["vehicle_specs.upload_previewed", "vehicle_specs.upload_confirmed"]}}).to_list(None))
        out["staged_left"] = await db.catalogue_previews.count_documents({})
        return before, out

    before, out = run_api(monkeypatch, scenario)
    preview = out["preview"]
    assert preview["summary"] == "3 vehicles: 0 new, 1 removed, 3 updated"
    assert preview["preview"]["changes"] == {"added": 0, "removed": 1, "changed": 3, "price_changed": 3}
    assert (preview["preview"]["newest_year_file"], preview["preview"]["newest_year_catalogue"]) == (2024, this_year)
    assert preview["warnings"] == [
        f"The newest vehicles in this file are 2024 models; the current catalogue has 1 {this_year} vehicles. "
        "It may be an old file.",
        f"This file has no {this_year} or {this_year + 1} vehicles; the current catalogue has 1. It may be an old file.",
        "1 of the current 4 vehicles (25%) would be removed.",
        "3 of the current 4 vehicles (75%) would change price.",
    ]
    # A preview, and every refused confirm, changed nothing: same rows, same marker.
    for state in (out["after_preview"], out["after_refusals"]):
        assert state[0] == 4 and state[1]["digest"] == before["digest"]
    assert out["no_tick"].status_code == 409 and "I understand" in out["no_tick"].json()["detail"]
    assert out["wrong_token"].status_code == 410 and out["expired"].status_code == 410
    assert out["wrong_user"].status_code == 410
    # The confirm applies exactly the previewed rows, records db_checksum, and is used once.
    assert out["confirm"].status_code == 200 and out["confirm"].json()["changes"] == preview["preview"]["changes"]
    assert out["again"].status_code == 410
    count, marker = out["after_confirm"]
    assert count == 3 and marker["digest"] != before["digest"] and marker["db_checksum"]["digest"] == marker["digest"]
    assert out["models"] == sorted(r["derivative"] for r in file_rows)
    assert out["start_reads"] == 0 and out["staged_left"] == 1  # only p2, now "another admin's"
    assert out["audit"] == ["vehicle_specs.upload_confirmed"] + ["vehicle_specs.upload_previewed"] * 3


def test_each_catalogue_warning_fires_alone():
    from routes.vehicles import catalogue_warnings
    calm = dict(current_rows=1000, changes={"added": 10, "removed": 50, "changed": 300, "price_changed": 300},
                newest_file=2026, newest_loaded=2026, loaded_newest_count=90, file_years={2025, 2026},
                this_year=2026, loaded_current_count=90)
    assert catalogue_warnings(**calm) == []  # 5% removed and 30% repriced are still fine
    cases = {
        "older": ({"newest_file": 2025, "file_years": {2024, 2025, 2027}},
                  "The newest vehicles in this file are 2025 models; the current catalogue has 90 2026 vehicles."),
        "no current year": ({"this_year": 2027}, "This file has no 2027 or 2028 vehicles; the current catalogue has 90."),
        "removed": ({"changes": {**calm["changes"], "removed": 51}},
                    "51 of the current 1,000 vehicles (5.1%) would be removed."),
        "price": ({"changes": {**calm["changes"], "price_changed": 301}},
                  "301 of the current 1,000 vehicles (30.1%) would change price."),
    }
    for name, (over, text) in cases.items():
        got = catalogue_warnings(**{**calm, **over})
        assert len(got) == 1 and got[0].startswith(text), (name, got)
    # A first load (nothing loaded yet) can't remove or reprice anything.
    assert catalogue_warnings(**{**calm, "current_rows": 0, "newest_loaded": None, "loaded_newest_count": 0}) == []


def test_catalogue_upload_blocking_checks(monkeypatch, tmp_path):
    """Refused outright (no preview, no token): no rows, a missing column, fewer than half the current vehicles."""
    _, vehicles = uploads(monkeypatch, tmp_path)

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await vehicles._replace_kredo_specs([{"make": "VW", "model": "M", "derivative": f"D{i}",
                                              "year_of_production": 2024} for i in range(7)])
        trucks_only = csv_file(rows=[r for r in ROWS if r[16] == "H"])
        no_kw = csv_file(header=[h for h in HEADER if h != "Kilowatts"],
                         rows=[[v for h, v in zip(HEADER, r) if h != "Kilowatts"] for r in ROWS])
        out = [await api.post(URL_UPLOAD, headers=admin, files=f) for f in (trucks_only, no_kw, csv_file())]
        return out, await db.catalogue_previews.count_documents({}), await db.vehicle_specs.count_documents({})

    (empty, missing, too_few), staged, rows = run_api(monkeypatch, scenario)
    assert empty.status_code == 400 and "zero rows" in empty.json()["detail"]
    assert missing.status_code == 400 and "Kilowatts" in missing.json()["detail"]
    assert too_few.status_code == 400 and "only 3 vehicles" in too_few.json()["detail"] and "7" in too_few.json()["detail"]
    assert "token" not in too_few.json() and staged == 0 and rows == 7


def seeded_rows(n: int, year: int = 2024) -> list[dict]:
    return [{"make": "VW", "model": "M", "derivative": f"D{i}", "year_of_production": year} for i in range(n)]


def test_reload_before_the_preview_comparison_is_what_the_preview_sees(monkeypatch, tmp_path):
    """#543 re-review: a reload is committing when a preview starts. The preview waits for the reload lock, then
    takes its snapshot: its size gate and numbers describe the reloaded catalogue (8 vehicles), so a 3-vehicle file
    is refused, although the catalogue held only 2 when the upload began."""
    _, vehicles = uploads(monkeypatch, tmp_path)

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await vehicles._replace_kredo_specs(seeded_rows(2))
        hold, entered, real_insert = asyncio.Event(), asyncio.Event(), docstore.Collection.insert_many

        async def paused_insert(self, *a, **k):
            if not entered.is_set():  # the reload's first insert: it holds the lock here
                entered.set()
                await hold.wait()
            return await real_insert(self, *a, **k)
        monkeypatch.setattr(docstore.Collection, "insert_many", paused_insert)
        reload = asyncio.create_task(vehicles._replace_kredo_specs(seeded_rows(8)))
        await entered.wait()
        preview = asyncio.create_task(api.post(URL_UPLOAD, headers=admin, files=csv_file()))
        await waiting_for_reload_lock(db)
        hold.set()
        await reload
        return await preview, await db.catalogue_previews.count_documents({})

    preview, staged = run_api(monkeypatch, scenario)
    assert preview.status_code == 400 and "the current catalogue has 8" in preview.json()["detail"]
    assert staged == 0


def test_direct_edit_after_the_preview_refuses_the_confirm(monkeypatch, tmp_path):
    """#543 re-review: the confirm re-checks the loaded catalogue's checksum, not only the marker's digest, so an
    edit made outside a reload after the preview is caught. Nothing changes and the preview is kept."""
    _, vehicles = uploads(monkeypatch, tmp_path)

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await vehicles._replace_kredo_specs(seeded_rows(4))
        token = (await api.post(URL_UPLOAD, headers=admin, files=csv_file())).json()["token"]
        before = await db.catalogue_versions.find_one({"_id": "vehicle_specs"})
        await db.vehicle_specs.update_one({"derivative": "D1"}, {"$set": {"new_list_price_zar": 1.0}})
        refused = await api.post(URL_CONFIRM, headers=admin, json={"token": token, "acknowledged": True})
        after = await db.catalogue_versions.find_one({"_id": "vehicle_specs"})
        return (refused, before["digest"] == after["digest"], await db.vehicle_specs.count_documents({}),
                await db.catalogue_previews.count_documents({}))

    refused, same_marker, rows, staged = run_api(monkeypatch, scenario)
    assert refused.status_code == 409 and "changed after this preview" in refused.json()["detail"]
    assert same_marker and rows == 4 and staged == 1


def test_failed_confirm_rolls_back_and_the_preview_can_be_confirmed_again(monkeypatch, tmp_path):
    """#543 re-review: the swap, the use of the preview and the audit event are one transaction. If the audit
    can't be written, none of it happens and the same token works on retry. A file that can't be saved in the
    container afterwards is reported (file_saved: false), never a failed confirm."""
    import governance
    _, vehicles = uploads(monkeypatch, tmp_path)

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await vehicles._replace_kredo_specs(seeded_rows(4))
        token = (await api.post(URL_UPLOAD, headers=admin, files=csv_file())).json()["token"]
        before = await db.catalogue_versions.find_one({"_id": "vehicle_specs"})
        real_record = governance.record

        async def audit_down(*a, **k):
            raise RuntimeError("audit store unavailable")
        monkeypatch.setattr(governance, "record", audit_down)
        try:
            failed = (await api.post(URL_CONFIRM, headers=admin, json={"token": token, "acknowledged": True})).status_code
        except RuntimeError:
            failed = "raised"
        after_failure = (await db.catalogue_versions.find_one({"_id": "vehicle_specs"}))["digest"] == before["digest"]
        state = (after_failure, await db.vehicle_specs.count_documents({}), await db.catalogue_previews.count_documents({}))
        monkeypatch.setattr(governance, "record", real_record)

        def disk_full(rows):
            raise OSError("no space left on device")
        monkeypatch.setattr(vehicles, "_write_kredo_specs", disk_full)
        retried = await api.post(URL_CONFIRM, headers=admin, json={"token": token, "acknowledged": True})
        events = await db.audit_events.count_documents({"event": "vehicle_specs.upload_confirmed"})
        return failed, state, retried, await db.vehicle_specs.count_documents({}), events

    failed, (unchanged, rows, staged), retried, rows_after, events = run_api(monkeypatch, scenario)
    assert failed in (500, "raised")
    assert unchanged and rows == 4 and staged == 1  # rolled back: old catalogue, preview kept
    assert retried.status_code == 200 and retried.json()["file_saved"] is False
    assert rows_after == 3 and events == 1


def test_preview_expiring_while_the_confirm_waits_is_refused(monkeypatch, tmp_path):
    """#543 review: the token's expiry is checked again where it is used, under the lock. A confirm that passed the
    first check, then waited for the lock while its 30 minutes ran out, is refused and changes nothing."""
    _, vehicles = uploads(monkeypatch, tmp_path)

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        await vehicles._replace_kredo_specs(seeded_rows(4))
        token = (await api.post(URL_UPLOAD, headers=admin, files=csv_file())).json()["token"]
        hold, inside = asyncio.Event(), asyncio.Event()

        async def busy():  # something else holds the catalogue lock, changing nothing
            async with docstore.transaction(db, lock="vehicle-specs-reload"):
                inside.set()
                await hold.wait()
        holder = asyncio.create_task(busy())
        await inside.wait()
        confirm = asyncio.create_task(api.post(URL_CONFIRM, headers=admin, json={"token": token, "acknowledged": True}))
        await waiting_for_reload_lock(db)  # past the first check, waiting for the lock
        await db.catalogue_previews.update_many({}, {"$set": {"expires_at": "2000-01-01T00:00:00+00:00"}})
        hold.set()
        await holder
        return await confirm, await db.vehicle_specs.count_documents({})

    refused, rows = run_api(monkeypatch, scenario)
    assert refused.status_code == 410 and rows == 4


def test_expired_previews_are_purged_on_their_own(monkeypatch):
    async def t(db):
        import routes.vehicles as vehicles
        monkeypatch.setattr(vehicles, "db", db)
        await db.catalogue_previews.insert_many([
            {"_id": "old", "expires_at": "2000-01-01T00:00:00+00:00", "rows_gz": "x"},
            {"_id": "live", "expires_at": "2999-01-01T00:00:00+00:00", "rows_gz": "x"}])
        assert await vehicles.purge_expired_previews() == 1
        assert [d["_id"] for d in await db.catalogue_previews.find({}).to_list(None)] == ["live"]
    run(t)
