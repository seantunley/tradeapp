"""The Mongo-export importer never damages live data: preflight, staging, verification, atomic cut-over with a
backup, and refusal of non-local targets without confirmation (PR #3 review, R3-3)."""
import asyncio
import docstore
import json
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest

URL = os.environ.get("DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
BACKEND = Path(__file__).resolve().parents[1]


def importer(tmp, name, *args, url=None, app_env="test"):
    env = {**os.environ, "DATABASE_URL": url or URL, "DB_NAME": name, "APP_ENV": app_env}
    return subprocess.run([sys.executable, str(BACKEND / "scripts" / "import_mongo_export.py"), "--dir", str(tmp), *args],
                          env=env, capture_output=True, text=True, cwd=str(BACKEND))


def write(tmp, coll, docs):
    (tmp / f"{coll}.json").write_text(json.dumps(docs), encoding="utf-8")


def schemas(prefix):
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        pool = await client._pool.get()
        async with pool.acquire() as c:
            rows = await c.fetch("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE $1", prefix + "%")
        await client._pool.close()
        await docstore.close_loop_pools()  # the app's shared clients too
        return sorted(r["schema_name"] for r in rows)
    return asyncio.run(go())


def users(name):
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        out = sorted(u["email"] for u in await client[name].users.find({}).to_list(None))
        await client._pool.close()
        await docstore.close_loop_pools()  # the app's shared clients too
        return out
    return asyncio.run(go())


def drop(prefix):
    from docstore import AsyncIOMotorClient

    async def go():
        client = AsyncIOMotorClient(URL)
        pool = await client._pool.get()
        async with pool.acquire() as c:
            for s in await c.fetch("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE $1", prefix + "%"):
                await c.execute(f'DROP SCHEMA "{s["schema_name"]}" CASCADE')
        await client._pool.close()
        await docstore.close_loop_pools()  # the app's shared clients too
    asyncio.run(go())


def test_import_is_staged_verified_and_atomic(tmp_path):
    name = f"imp_{uuid.uuid4().hex[:8]}"
    try:
        write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "a@x.co"}])
        first = importer(tmp_path, name)
        assert first.returncode == 0, first.stdout + first.stderr
        assert users(name) == ["a@x.co"]

        write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "a@x.co"}, {"_id": "u2", "id": "u2", "email": "b@x.co"}])
        again = importer(tmp_path, name)                      # live has data: needs --replace
        assert again.returncode == 2 and users(name) == ["a@x.co"]

        (tmp_path / "broken.json").write_text("{not json", encoding="utf-8")
        bad = importer(tmp_path, name, "--replace")           # preflight stops it before anything happens
        assert bad.returncode == 5 and users(name) == ["a@x.co"]
        (tmp_path / "broken.json").unlink()

        write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "dup@x.co"}, {"_id": "u2", "id": "u2", "email": "dup@x.co"}])
        dup = importer(tmp_path, name, "--replace")           # fails verification in staging: live untouched
        assert dup.returncode == 3 and users(name) == ["a@x.co"]
        assert not [s for s in schemas(name) if "_staging_" in s]   # the failed staging schema was removed

        write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "a@x.co"}, {"_id": "u2", "id": "u2", "email": "b@x.co"}])
        ok = importer(tmp_path, name, "--replace")
        assert ok.returncode == 0 and users(name) == ["a@x.co", "b@x.co"]
        assert [s for s in schemas(name) if "_backup_" in s]        # the old data is kept for rollback

        remote = importer(tmp_path, name, "--replace", url=URL.replace("127.0.0.1", "db.example.com"))
        assert remote.returncode == 4 and "Refusing" in remote.stdout
        prod = importer(tmp_path, name, "--replace", app_env="production")      # production even on localhost
        assert prod.returncode == 4 and "APP_ENV is production" in prod.stdout
        confirmed = importer(tmp_path, name, "--replace", "--confirm-target", name, app_env="production")
        assert confirmed.returncode == 0, confirmed.stdout + confirmed.stderr
    finally:
        drop(name)


def test_import_cut_over_keeps_other_data_serves_running_servers_and_rolls_back(tmp_path):
    """#37 RR-6: only the exported collections are replaced, under locks, so a server that is running keeps
    working on the new data; anything else in the database is left alone; --rollback restores exactly."""
    from docstore import AsyncIOMotorClient
    name = f"imp_{uuid.uuid4().hex[:8]}"

    async def go():
        server = AsyncIOMotorClient(URL)           # stands in for a running app server, with cached query plans
        db = server[name]
        try:
            write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "old@x.co"}])
            assert (await asyncio.to_thread(importer, tmp_path, name)).returncode == 0
            await db.trash.insert_one({"id": "t1", "label": "kept"})    # live data that is not in any export
            assert [u["email"] for u in await db.users.find({}).to_list(None)] == ["old@x.co"]

            refused = await asyncio.to_thread(importer, tmp_path, name)  # any existing data needs --replace
            assert refused.returncode == 2 and "trash (1)" in refused.stdout

            write(tmp_path, "users", [{"_id": "u2", "id": "u2", "email": "new@x.co"}])
            write(tmp_path, "notes", [{"_id": "n1", "id": "n1"}])
            done = await asyncio.to_thread(importer, tmp_path, name, "--replace")
            assert done.returncode == 0, done.stdout + done.stderr
            assert "left exactly as they were: trash" in done.stdout
            # The same connection pool, with its cached statements, now reads the imported data, not the backup.
            assert [u["email"] for u in await db.users.find({}).to_list(None)] == ["new@x.co"]
            assert await db.trash.count_documents({}) == 1 and await db.notes.count_documents({}) == 1
            await db.users.insert_one({"id": "u3", "email": "after@x.co"})  # writes keep working after the cut-over

            backup = done.stdout.split("--rollback ")[1].split()[0]
            kept = await asyncio.to_thread(importer, tmp_path, name, "--rollback", backup)   # would lose u3: refused
            assert kept.returncode == 9 and "users" in kept.stdout
            assert await db.users.count_documents({}) == 2
            back = await asyncio.to_thread(importer, tmp_path, name, "--rollback", backup, "--discard-later-changes")
            assert back.returncode == 0, back.stdout + back.stderr
            assert [u["email"] for u in await db.users.find({}).to_list(None)] == ["old@x.co"]
            assert await db.notes.count_documents({}) == 0 and await db.trash.count_documents({}) == 1
            bogus = await asyncio.to_thread(importer, tmp_path, name, "--rollback", "not_a_backup")
            assert bogus.returncode == 6
        finally:
            await server._pool.close()

    try:
        asyncio.run(go())
    finally:
        drop(name)


def test_unique_rules_are_validated_inside_the_cut_over(tmp_path):
    """#37 RR-19: if the live database can't carry a required unique rule after the import, the whole cut-over is
    rolled back: no imported data, no backup schema, the live data as it was."""
    from docstore import AsyncIOMotorClient
    name = f"imp_{uuid.uuid4().hex[:8]}"

    async def go():
        server = AsyncIOMotorClient(URL)
        db = server[name]
        try:
            # Live data, written before any unique rule existed, that breaks one (two suppliers sharing one id).
            await db.users.insert_one({"id": "u1", "email": "old@x.co"})
            await db.suppliers.insert_many([{"id": "S1", "name": "A"}, {"id": "S1", "name": "B"}])
            write(tmp_path, "users", [{"_id": "u2", "id": "u2", "email": "new@x.co"}])
            r = await asyncio.to_thread(importer, tmp_path, name, "--replace")
            users = [u["email"] for u in await db.users.find({}).to_list(None)]
            return r, users
        finally:
            await server._pool.close()

    try:
        r, users = asyncio.run(go())
        assert r.returncode == 8 and "suppliers" in r.stdout and "Nothing was changed" in r.stdout
        assert users == ["old@x.co"]                                       # the cut-over was rolled back
        assert not [s for s in schemas(name) if "_backup_" in s or "_staging_" in s]   # nothing left behind
    finally:
        drop(name)


def test_import_guards_against_concurrent_writers_and_runs(tmp_path, monkeypatch):
    """#37 RR-13: emptiness re-checked under the cut-over locks; one run at a time; unknown APP_ENV refused; the
    live tables get every required unique index even when they existed without them."""
    import argparse
    import importlib.util
    import unique_indexes
    from docstore import AsyncIOMotorClient
    spec = importlib.util.spec_from_file_location("importer_mod", BACKEND / "scripts" / "import_mongo_export.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    name = f"imp_{uuid.uuid4().hex[:8]}"
    write(tmp_path, "users", [{"_id": "u1", "id": "u1", "email": "a@x.co"}])

    async def go():
        client = AsyncIOMotorClient(URL)
        live, pool = client[name], await client._pool.get()
        server = AsyncIOMotorClient(URL)                  # a running server writing during the import
        real = unique_indexes.ensure_unique_indexes

        async def writer_slips_in(db):
            if db is not live:                            # while staging is verified, before the cut-over
                await server[name].users.insert_one({"id": "w1", "email": "w@x.co"})
            return await real(db)
        monkeypatch.setattr(unique_indexes, "ensure_unique_indexes", writer_slips_in)
        try:
            args = argparse.Namespace(dir=str(tmp_path), replace=False, confirm_target="")
            with pytest.raises(mod.Refused) as refused:
                await mod._import(args, client, live, pool)
            assert refused.value.args[0] == 2 and "received data during the import" in refused.value.args[1]
            emails = [u["email"] for u in await server[name].users.find({}).to_list(None)]
            assert emails == ["w@x.co"]                   # the writer's row survived; nothing was imported over it
            monkeypatch.setattr(unique_indexes, "ensure_unique_indexes", real)

            async with pool.acquire() as holder:         # another run in progress: refused
                await holder.execute("SELECT pg_advisory_lock(hashtext($1))", f"import:{live._schema}")
                busy = await asyncio.to_thread(importer, tmp_path, name, "--replace")
                await holder.execute("SELECT pg_advisory_unlock(hashtext($1))", f"import:{live._schema}")
            assert busy.returncode == 7

            ok = await asyncio.to_thread(importer, tmp_path, name, "--replace")   # live users had no unique indexes
            assert ok.returncode == 0, ok.stdout + ok.stderr
            async with pool.acquire() as c:
                idx = {r["indexname"] for r in await c.fetch("SELECT indexname FROM pg_indexes WHERE schemaname = $1", live._schema)}
            assert any(i.endswith("uniq_email") for i in idx) and any(i.endswith("uniq_id") for i in idx)
        finally:
            await server._pool.close()
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too

    try:
        asyncio.run(go())
        assert importer(tmp_path, name, "--replace", app_env="prod").returncode == 4   # unknown APP_ENV
    finally:
        drop(name)

def test_import_changes_no_rows_outside_the_export(tmp_path):
    """#37 RR-25: the cut-over's rule migrations touch only imported collections, which the backup and manifest
    cover. Invoices and push tokens left out of the export keep every row as it was, through import and rollback;
    a table outside the export that can't carry its rule refuses the import instead of being "fixed"."""
    from docstore import AsyncIOMotorClient
    name = f"imp_{uuid.uuid4().hex[:8]}"

    async def go():
        server = AsyncIOMotorClient(URL)
        db = server[name]
        try:
            await db.users.insert_one({"id": "u1", "email": "old@x.co"})
            await db.push_tokens.insert_many([{"device_token": "t1", "user_id": "u1", "updated_at": "2026-01-01"},
                                              {"device_token": "t2", "user_id": "u1", "updated_at": "2026-01-02"}])
            write(tmp_path, "users", [{"_id": "u2", "id": "u2", "email": "new@x.co"}])
            done = await asyncio.to_thread(importer, tmp_path, name, "--replace")
            out = {"done": done.returncode, "tokens": await db.push_tokens.count_documents({})}
            backup = done.stdout.split("--rollback ")[1].split()[0]
            back = await asyncio.to_thread(importer, tmp_path, name, "--rollback", backup)
            out.update(back=back.returncode, users=[u["email"] for u in await db.users.find({}).to_list(None)])
            # Now a duplicate binding outside the export, written before the rule existed (index dropped to allow it).
            await db.push_tokens.drop_index("uniq_device_token")
            await db.push_tokens.insert_one({"device_token": "t1", "user_id": "u9", "updated_at": "2026-02-01"})
            refused = await asyncio.to_thread(importer, tmp_path, name, "--replace")
            out.update(refused=refused.returncode, refused_out=refused.stdout,
                       tokens_after=await db.push_tokens.count_documents({}),
                       users_after=[u["email"] for u in await db.users.find({}).to_list(None)])
            return out
        finally:
            await server._pool.close()

    try:
        out = asyncio.run(go())
        assert out["done"] == 0 and out["tokens"] == 2
        assert out["back"] == 0 and out["users"] == ["old@x.co"]
        assert out["refused"] == 8 and "push_tokens.uniq_device_token. Nothing" in out["refused_out"]   # only the real one
        assert "Not in the export: push_tokens. Start" in out["refused_out"]
        assert out["tokens_after"] == 3 and out["users_after"] == ["old@x.co"]   # nothing deleted, nothing imported
    finally:
        drop(name)


def test_imported_ai_write_ups_lose_their_prompt_stamp(tmp_path):
    """Only this server stamps a write-up with the prompt that produced it: an export can't supply one (PR #79)."""
    from docstore import AsyncIOMotorClient
    name = f"imp_{uuid.uuid4().hex[:8]}"
    stamped = {"prompt_version": "vehicle-only-1", "generated_at": "2027-01-01T00:00:00+00:00",
               "analysis": {"year_positioning": "typed by someone"}}
    write(tmp_path, "submissions", [{"_id": {"$oid": "6b0ee75116e336ac33db03ab"}, "id": "s1", "market_analysis": stamped, "tyre_estimate": dict(stamped),
                                     "vehicle_insights": dict(stamped)}])
    try:
        res = importer(tmp_path, name)
        assert res.returncode == 0, res.stdout + res.stderr

        async def read():
            client = AsyncIOMotorClient(URL)
            doc = await client[name].submissions.find_one({"id": "s1"}, {"_id": 0})
            await client._pool.close()
            await docstore.close_loop_pools()  # the app's shared clients too
            return doc
        doc = asyncio.run(read())
        for key in ("market_analysis", "tyre_estimate", "vehicle_insights"):
            assert "prompt_version" not in doc[key] and doc[key]["generated_at"] == stamped["generated_at"], key
    finally:
        drop(name)
