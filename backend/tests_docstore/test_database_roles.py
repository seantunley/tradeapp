"""The actual owner migration and read-only startup path, against the CI-only disposable PostgreSQL schema."""
import asyncio
from datetime import datetime, timedelta, timezone
import uuid

import asyncpg
import docstore
import pytest
from tests_docstore.test_governance import URL, pytestmark, run  # noqa: F401


def test_restricted_login_starts_appends_and_advances_but_cannot_change_evidence(monkeypatch):
    from core import audit_integrity
    from docstore import runtime
    from scripts import database_roles

    async def scenario(owner, governance):
        role = "rt_" + uuid.uuid4().hex
        pool = await owner.client._pool.get()
        await owner.migrations.insert_one({"_id": "billing_removed_v1"})  # existing, already initialised schema
        async with pool.acquire() as conn:
            await conn.execute(f'CREATE ROLE "{role}" LOGIN')
        monkeypatch.setenv("AUDIT_APP_ROLE", role)
        monkeypatch.setenv("AUDIT_SEAL_KEY", "fixture" * 7)
        monkeypatch.setattr(audit_integrity, "STATE", dict(audit_integrity.STATE))
        client = docstore.AsyncIOMotorClient(URL)
        try:
            await database_roles.prepare(owner)
            monkeypatch.setenv("DB_SCHEMA_MODE", "runtime")
            db = client[owner.name]
            with pytest.raises(RuntimeError, match="unprivileged login"):
                await database_roles.check(db)  # owner credentials may not stand in for runtime credentials
            await client._pool.close()

            async def login(conn):
                # Every checkout, including the checks themselves, runs with both identities restricted.
                await conn.execute(f'SET SESSION AUTHORIZATION "{role}"')

            app_pool = await asyncpg.create_pool(URL, min_size=1, max_size=3, setup=login)
            client._pool._pools[asyncio.get_running_loop()] = app_pool
            report = await database_roles.check(db)
            assert report["audit_guard"] == "installed" and not report["audit_privilege_problems"]
            assert not report["missing_query_indexes"]
            # #1103: the owner job recorded what it prepared; the runtime check verified against it and said when
            assert report["owner_job"]["result"] == "complete"
            last = await owner.migrations.find_one({"_id": "owner_job"})
            assert last["shape"] == database_roles.shape() and last["verified_at"]
            assert await owner.migrations.find_one({"_id": "owner_job:" + last["prepared_at"]})
            needs_more = database_roles.shape() + ["table:not_prepared_yet"]
            monkeypatch.setattr(database_roles, "shape", lambda: needs_more)
            with pytest.raises(runtime.MigrationNeeded, match="table:not_prepared_yet.*Run the owner job"):
                await database_roles.check(db)  # a build that needs something new names it, before any deploy
            monkeypatch.setattr(database_roles, "shape", lambda: needs_more[:-1])
            from query_indexes import index_specs
            index_name = index_specs("users", ["created_at"])[0][0]
            async with pool.acquire() as conn:
                await conn.execute(f'DROP INDEX "{db._schema}"."{index_name}"')
            assert (await database_roles.check(db))["missing_query_indexes"] == [index_name]
            assert not audit_integrity.STATE["app_role_can_change_rows"]
            with pytest.raises(RuntimeError, match="Unknown runtime"):
                await db.unregistered.find_one({})
            for i in range(2):
                await db.users.insert_one({"id": f"fixture-{i}"})
                await audit_integrity.seal(db, datetime.now(timezone.utc) + timedelta(minutes=2), reconcile=True)
            verified = await audit_integrity.verify(db)
            assert verified["ok"] and verified["signed_head"] and verified["checked"] >= 2
            async with app_pool.acquire() as app:
                for name in runtime.AUDIT:
                    table = f'"{db._schema}"."{name}"'
                    for command in (f"DELETE FROM {table}", f"TRUNCATE {table}", f"ALTER TABLE {table} ADD COLUMN bad text"):
                        with pytest.raises(asyncpg.InsufficientPrivilegeError):
                            await app.execute(command)
                with pytest.raises(asyncpg.InsufficientPrivilegeError):
                    await app.execute(f"UPDATE {db.audit_seal_checkpoint._tbl} SET raw = raw")
                with pytest.raises(asyncpg.InsufficientPrivilegeError, match="move forward"):
                    await app.execute(f'SELECT "{db._schema}".tradeapp_audit_advance(raw) FROM {db.audit_seal_checkpoint._tbl}')
            async with pool.acquire() as conn:
                await conn.execute(f'GRANT UPDATE(raw) ON {db.audit_seal_checkpoint._tbl} TO "{role}"')
            with pytest.raises(RuntimeError, match="restricted runtime"):
                await audit_integrity.install_guard(db)
            assert audit_integrity.STATE["app_role_can_change_rows"]
            async with pool.acquire() as conn:
                await conn.execute(f'REVOKE UPDATE(raw) ON {db.audit_seal_checkpoint._tbl} FROM "{role}"')
                fn = f'"{db._schema}".tradeapp_audit_advance(text)'
                await conn.execute(f'GRANT EXECUTE ON FUNCTION {fn} TO "{role}" WITH GRANT OPTION')
            assert any("can grant" in p for p in await audit_integrity.check_guard(db))
            async with pool.acquire() as conn:
                await conn.execute(f'REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION {fn} FROM "{role}"')
                await conn.execute(f'GRANT CREATE ON SCHEMA "{db._schema}" TO "{role}"')
            async with app_pool.acquire() as app:
                with pytest.raises(RuntimeError, match="unprivileged login"):
                    await runtime.check_role(app)
        finally:
            await client._pool.close()
            async with pool.acquire() as conn:
                await conn.execute(f'DROP OWNED BY "{role}"')
                await conn.execute(f'DROP ROLE "{role}"')

    run(monkeypatch, scenario)


def test_shape_names_every_table_and_index_the_owner_job_prepares():
    from docstore import runtime
    from scripts import database_roles

    items = database_roles.shape()
    assert items == sorted(set(items))  # stable, so CI can compare a branch with its base line by line
    assert {f"table:{t}" for t in runtime.COLLECTIONS | runtime.AUDIT} <= set(items)
    assert "table:share_links" in items and "unique:users.email" in items and "unique:passkeys.credential_id" in items
    assert any(i.startswith("unique:cover_offers:uniq_cover_per_agent:") for i in items)
    assert any(i.startswith("query:") and "created_at" in i for i in items)


def test_scheduled_comparison_catches_an_old_mismatch_after_restart_and_skips_publication(monkeypatch):
    from unittest.mock import MagicMock
    from core import audit_anchor, audit_integrity

    async def scenario(db, governance):
        monkeypatch.setenv("AUDIT_SEAL_KEY", "fixture" * 7)
        monkeypatch.setattr(audit_integrity, "STATE", dict(audit_integrity.STATE))
        monkeypatch.setattr(audit_integrity, "_SEEN", {})
        store = MagicMock(spec=audit_anchor.RetainedStore)
        for i in range(2):
            await db.users.insert_one({"id": f"fixture-{i}"})
        await audit_integrity.seal(db, datetime.now(timezone.utc) + timedelta(minutes=2))
        head = (await audit_integrity.verify(db))["head"]
        audit_integrity._SEEN.clear()
        default = await audit_integrity.verify_and_say(db)
        assert default["ok"] and not any("#641" in g for g in default["production_gaps"])
        store.read_retained.assert_not_called()
        store.read_retained.return_value = [(1, "0" * 64), (head["n"], head["chain"])]
        result = await audit_integrity.verify_and_say(db, store=store)
        assert result["status"] == "failed" and result["rolled_back"] and result["stored_anchor_mismatches"] == 1
        store.append_once.assert_not_called()
        store.read_retained.side_effect = RuntimeError("sensitive provider details")
        result = await audit_integrity.verify_and_say(db, store=store)
        assert result["status"] == "incomplete" and "sensitive" not in str(result)
        store.append_once.assert_not_called()
        store.read_retained.side_effect = None
        store.read_retained.return_value = [(head["n"], head["chain"])]
        result = await audit_integrity.verify_and_say(db, store=store)
        assert result["ok"] and not any("#641" in g for g in result["production_gaps"])
        store.append_once.assert_not_called()

    run(monkeypatch, scenario)
