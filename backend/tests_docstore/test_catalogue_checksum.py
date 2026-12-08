"""Start-up checks the vehicle catalogue with a checksum computed inside Postgres: a normal start reads no catalogue
rows (it used to download all ~40 MB at every start). The monthly upload records it too, and is never undone."""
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
        diff = await db.s.content_diff({"spec_source": "kredo"}, "g", "new", ["make", "model"], ["id", "g", "_id"])
        assert diff == {"added": 1, "removed": 1, "changed": 1}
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
        deleted, inserted, changes = await vehicles._replace_kredo_specs([dict(r) for r in monthly])
        assert (deleted, inserted, changes) == (3, 3, {"added": 1, "removed": 1, "changed": 1})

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


def test_csv_upload_reports_changes_and_the_next_start_reads_no_rows(monkeypatch, tmp_path):
    import core.startup as startup
    import routes.vehicles as vehicles
    monkeypatch.setattr(vehicles, "KREDO_SPECS_PATH", tmp_path / "specs.json.gz")
    monkeypatch.setattr(startup, "KREDO_SPECS_PATH", tmp_path / "specs.json.gz")
    monkeypatch.setattr(vehicles, "_VEHICLE_OPTIONS_CACHE", {})

    async def scenario(api, tokens, db):
        admin = auth(tokens["admin"])
        url = "/api/admin/vehicle-specs/upload-flatfile"
        csv = to_csv().encode("utf-8-sig")
        first = await api.post(url, headers=admin, files={"file": ("TU-FlatFile.csv", csv, "text/csv")})
        again = await api.post(url, headers=admin, files={"file": ("TU-FlatFile.csv", csv, "text/csv")})
        no_kw = to_csv(header=[h for h in HEADER if h != "Kilowatts"],
                       rows=[[v for h, v in zip(HEADER, r) if h != "Kilowatts"] for r in ROWS]).encode()
        missing = await api.post(url, headers=admin, files={"file": ("TU-FlatFile.csv", no_kw, "text/csv")})
        reads = catalogue_reads(monkeypatch)
        await startup.verify_catalogue()
        return first, again, missing, len(reads), (await startup.catalogue_status())["verified"]

    first, again, missing, reads, verified = run_api(monkeypatch, scenario)
    assert first.status_code == 200 and first.json()["inserted"] == 3
    assert first.json()["changes"] == {"added": 3, "removed": 0, "changed": 0}
    assert again.json()["changes"] == {"added": 0, "removed": 0, "changed": 0}
    assert missing.status_code == 400 and "Kilowatts" in missing.json()["detail"]
    assert reads == 0 and verified is True
