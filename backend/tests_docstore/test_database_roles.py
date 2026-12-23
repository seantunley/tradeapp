"""The actual owner migration and read-only startup path, against the CI-only disposable PostgreSQL schema."""
import asyncio
from datetime import datetime, timedelta, timezone
import uuid

import asyncpg
import docstore
import pytest
from tests_docstore.test_governance import URL, pytestmark, run  # noqa: F401


SHARED = "SELECT pg_advisory_xact_lock(hashtext('docstore_internal'))"


async def drop_roles(conn, *roles):
    """Every test worker's roles have rights on the one `docstore_internal` schema, so a change to those rights takes
    its lock: two at once fail with "tuple concurrently updated" (#1495)."""
    async with conn.transaction():
        await conn.execute(SHARED)
        for role in roles:
            await conn.execute(f'DROP OWNED BY "{role}"')
            await conn.execute(f'DROP ROLE "{role}"')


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
            assert database_roles.migration_evidence(last)["status"] == "verified"
            assert await owner.migrations.find_one({"_id": "owner_job:" + last["prepared_at"]})
            needs_more = database_roles.shape() + ["table:not_prepared_yet"]
            monkeypatch.setattr(database_roles, "shape", lambda: needs_more)
            with pytest.raises(runtime.MigrationNeeded, match="table:not_prepared_yet.*Run the owner job"):
                await database_roles.check(db)  # a build that needs something new names it, before any deploy
            monkeypatch.setattr(database_roles, "shape", lambda: needs_more[:-1])
            from query_indexes import index_specs
            index_name = index_specs("users", ["created_at"])[0][0]
            verified = (await owner.migrations.find_one({"_id": "owner_job"}))["verified_at"]
            async with pool.acquire() as conn:
                await conn.execute(f'DROP INDEX "{db._schema}"."{index_name}"')
            with pytest.raises(runtime.MigrationNeeded, match=index_name):
                await database_roles.check(db)  # required, so a missing query index stops the deploy
            after_refusal = await owner.migrations.find_one({"_id": "owner_job"})
            assert after_refusal["verified_at"] == verified  # no pass stamped
            assert database_roles.migration_evidence(after_refusal)["status"] == "blocked"
            assert database_roles.migration_evidence({"result": "blocked", "detail": "untrusted text"}) == {
                "status": "incomplete", "prepared_at": None, "verified_at": None, "failed_at": None, "commit": None}
            assert database_roles.migration_evidence(None) == {"status": "not_recorded"}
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
                await drop_roles(conn, role)

    run(monkeypatch, scenario)


def test_development_reader_follows_registered_tables_and_sequences(monkeypatch):
    from docstore import runtime
    from scripts import database_roles as roles

    async def scenario(owner, governance):
        app, reader = ("rt_" + uuid.uuid4().hex for _ in range(2))
        monkeypatch.setenv("AUDIT_APP_ROLE", app)
        monkeypatch.setenv("AUDIT_SEAL_KEY", "fixture" * 7)
        monkeypatch.setenv("APP_ENV", "production")
        monkeypatch.setenv("APP_STAGE", "production")
        monkeypatch.setattr(roles, "_BACKUP_SCHEMA", owner._schema)
        monkeypatch.setattr(roles, "_BACKUP_READER", reader)
        assert not roles._development_backup(owner)
        monkeypatch.setenv("APP_STAGE", "development")
        assert roles._development_backup(owner)
        schema = f'"{owner._schema}"'
        pool = await owner.client._pool.get()
        await owner.migrations.insert_one({"_id": "billing_removed_v1"})
        async with pool.acquire() as conn:
            for role in (app, reader):
                await conn.execute(f'CREATE ROLE "{role}" LOGIN')
        try:
            async with pool.acquire() as conn:
                await conn.execute(f'ALTER ROLE "{reader}" SET default_transaction_read_only=on')
            async with pool.acquire() as conn, conn.transaction():
                await conn.execute(SHARED)
                await conn.execute(f'GRANT USAGE ON SCHEMA {schema}, docstore_internal TO "{reader}"')
            await roles.prepare(owner)
            table = f'{schema}.users'
            async with pool.acquire() as conn:
                seq = await conn.fetchval("SELECT pg_get_serial_sequence($1,'seq')", table)
                assert await conn.fetchval("SELECT has_table_privilege($1,$2,'SELECT')", reader, table)
                assert await conn.fetchval("SELECT has_sequence_privilege($1,$2,'SELECT')", reader, seq)
                assert not await conn.fetchval("SELECT has_sequence_privilege($1,$2,'USAGE,UPDATE')", reader, seq)
                await conn.execute(f'REVOKE SELECT ON SEQUENCE {seq} FROM "{reader}"')
                await conn.execute(f'REVOKE SELECT ON TABLE {table} FROM "{reader}"')
                async with conn.transaction():
                    await conn.execute(f'SET LOCAL SESSION AUTHORIZATION "{app}"')
                    with pytest.raises(runtime.MigrationNeeded, match="SELECT missing on 2"):
                        await roles._backup_access(conn, owner._schema)
            # Another session is changing rights on the shared schema: the owner job waits for it, and doesn't fail (#1495).
            # The indexes exist by now; building one would wait for that session's transaction to end.
            async with pool.acquire() as other, pool.acquire() as watch:
                async with other.transaction():
                    await other.execute(SHARED)
                    await other.execute(f'GRANT USAGE ON SCHEMA docstore_internal TO "{reader}"')
                    holder = await other.fetchval("SELECT pg_backend_pid()")
                    job = asyncio.create_task(roles.prepare(owner))
                    async with asyncio.timeout(60):
                        while not await watch.fetchval("SELECT EXISTS (SELECT FROM pg_stat_activity WHERE $1 = ANY("
                                                       "pg_blocking_pids(pid)) AND query LIKE $2)", holder, "%docstore_internal%"):
                            assert not job.done()
                            await asyncio.sleep(0.05)
            await job
            async with pool.acquire() as conn:
                async with conn.transaction():
                    await conn.execute(f'SET LOCAL SESSION AUTHORIZATION "{app}"')
                    assert await roles._backup_access(conn, owner._schema) > 0
                await conn.execute(f'CREATE TABLE {schema}.unregistered_test (id int)')
                with pytest.raises(runtime.MigrationNeeded, match="Unregistered"):
                    await roles._backup_access(conn, owner._schema, repair=True)
                assert not await conn.fetchval("SELECT has_table_privilege($1,$2,'SELECT')", reader,
                                               f'{schema}.unregistered_test')
                await conn.execute(f'GRANT INSERT ON {table} TO "{reader}"')
                with pytest.raises(runtime.MigrationNeeded, match="write access"):
                    await roles._backup_access(conn, owner._schema, repair=True)
        finally:
            async with pool.acquire() as conn:
                await drop_roles(conn, reader, app)
    run(monkeypatch, scenario)


def test_owner_job_is_serial_never_drops_and_refuses_definitions_that_differ_from_the_code(monkeypatch):
    from docstore import runtime
    from query_indexes import changed_query_indexes, index_specs
    from scripts import database_roles

    async def scenario(owner, governance):
        role = "rt_" + uuid.uuid4().hex
        pool = await owner.client._pool.get()
        await owner.migrations.insert_one({"_id": "billing_removed_v1"})
        async with pool.acquire() as conn:
            await conn.execute(f'CREATE ROLE "{role}" LOGIN')
        monkeypatch.setenv("AUDIT_APP_ROLE", role)
        monkeypatch.setenv("AUDIT_SEAL_KEY", "fixture" * 7)
        schema = f'"{owner._schema}"'

        async def last():
            return await owner.migrations.find_one({"_id": "owner_job"})

        try:
            # An older build's shape, then this one: the record keeps both, so rolling back still passes the check
            current = database_roles.shape()
            older = [i for i in current if not i.startswith("query:users__")] + ["query:legacy_v1:0000aaaa"]
            monkeypatch.setattr(database_roles, "shape", lambda: older)
            await database_roles.prepare(owner)
            monkeypatch.setattr(database_roles, "shape", lambda: current)
            await database_roles.prepare(owner)
            assert (await last())["result"] == "complete" and await changed_query_indexes(owner) == []
            assert not set(older) - set((await last())["shape"]) and not set(current) - set((await last())["shape"])

            # One owner job at a time: a second one changes nothing and says why
            before = (await last())["prepared_at"]
            async with pool.acquire() as other:
                await other.execute("SELECT pg_advisory_lock(hashtext($1))", f"owner_job:{owner._schema}")
                try:
                    with pytest.raises(runtime.MigrationNeeded, match="Another owner job.*Nothing was changed"):
                        await database_roles.prepare(owner)
                finally:
                    await other.execute("SELECT pg_advisory_unlock(hashtext($1))", f"owner_job:{owner._schema}")
            assert (await last())["prepared_at"] == before

            # Another build holds the index lock: nothing is built, so the record says incomplete and names it
            name = index_specs("users", ["created_at"])[0][0]
            async with pool.acquire() as conn:
                await conn.execute(f'DROP INDEX {schema}."{name}"')
            async with pool.acquire() as other:
                await other.execute("SELECT pg_advisory_lock(hashtext($1))", f"query_indexes:{owner._schema}")
                try:
                    with pytest.raises(runtime.MigrationNeeded, match=f"incomplete.*not built: {name}"):
                        await database_roles.prepare(owner)
                finally:
                    await other.execute("SELECT pg_advisory_unlock(hashtext($1))", f"query_indexes:{owner._schema}")
            assert (await last())["result"] == "incomplete" and (await last())["missing"] == [name]
            assert not any(i.startswith(f"query:{name}:") for i in (await last())["shape"])
            await database_roles.prepare(owner)  # the lock is free: complete again
            assert (await last())["result"] == "complete"

            # A real changed definition under the same name is refused, and the job does not drop it
            oid = f"to_regclass('{schema}.\"{name}\"')::oid"
            async with pool.acquire() as conn:
                await conn.execute(f'DROP INDEX {schema}."{name}"')
                await conn.execute(f'CREATE INDEX "{name}" ON {owner.users._tbl} (seq)')
                wrong = await conn.fetchval(f"SELECT {oid}")
            with pytest.raises(runtime.MigrationNeeded, match=f"Built differently from the code: {name}"):
                await database_roles.prepare(owner)
            assert (await last())["result"] == "incomplete" and (await last())["missing"] == [name]
            assert not any(i.startswith(f"query:{name}:") for i in (await last())["shape"])
            async with pool.acquire() as conn:
                assert await conn.fetchval(f"SELECT {oid}") == wrong  # left for a person to fix
                await conn.execute(f'DROP INDEX {schema}."{name}"')

            # A unique index with the same name but no filter is refused too, before anything is recorded
            unique = "users__uniq_email"
            async with pool.acquire() as conn:
                await conn.execute(f'DROP INDEX {schema}."{unique}"')
                await conn.execute(f"CREATE UNIQUE INDEX \"{unique}\" ON {owner.users._tbl} ((doc #>> '{{email}}'))")
            before = (await last())["prepared_at"]
            with pytest.raises(runtime.MigrationNeeded, match="built differently from the code: users.uniq_email"):
                await database_roles.prepare(owner)
            assert (await last())["prepared_at"] == before
            async with pool.acquire() as conn:
                await conn.execute(f'DROP INDEX {schema}."{unique}"')
            await database_roles.prepare(owner)
            assert (await last())["result"] == "complete" and await changed_query_indexes(owner) == []
        finally:
            async with pool.acquire() as conn:
                await drop_roles(conn, role)

    run(monkeypatch, scenario)


def test_record_values_are_validated_before_they_are_printed():
    from scripts import database_roles

    shown = database_roles._shown({"commit": "abc1234", "environment": "development\x1b[2J", "prepared_at": "x",
                                   "result": "complete"})
    assert shown == {"commit": "abc1234", "environment": "invalid", "prepared_at": "invalid", "result": "complete"}


def test_shape_names_every_table_and_index_the_owner_job_prepares():
    from docstore import runtime
    from scripts import database_roles

    items = database_roles.shape()
    assert items == sorted(set(items))  # stable, so CI can compare a branch with its base line by line
    assert {f"table:{t}" for t in runtime.COLLECTIONS | runtime.AUDIT} <= set(items)
    assert "table:share_links" in items and "unique:users.email" in items
    assert any(i.startswith("unique:passkeys:credential_id_1:") for i in items)  # index name, options hashed
    assert any(i.startswith("unique:cover_offers:uniq_cover_per_agent:") for i in items)
    assert any(i.startswith("query:") and "created_at" in i for i in items)
    assert all(len(i.split(":")) == 3 for i in items if i.startswith("query:"))  # name and definition hash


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
