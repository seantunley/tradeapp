"""A pooled connection's clean-up query runs only where the session may have changed (#1459): it was one extra database
trip on every request. The source check keeps the shortcut true, and the rest proves nothing leaks between users."""
import ast
import asyncio
import os
import re
from pathlib import Path

import asyncpg
import docstore
import pytest
from test_api_core import pytestmark as needs_database, run

BACKEND = Path(__file__).resolve().parents[1]
# SQL that outlives its transaction, so only the clean-up query undoes it.
SESSION = re.compile(r"""(?:^|;)\s*(?:SET|set)\s+(?!(?i:LOCAL|TRANSACTION)\b)(?:SESSION\b|ROLE\b|[\w.]+\s*(?:=|TO\b)) |
    \bpg_(?:try_)?advisory_lock(?:_shared)?\( | \bset_config\((?![^)]*,\s*true\)) |
    (?:^|;)\s*(?:LISTEN|PREPARE|LOAD)\s+\S | \bCREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?TEMP(?:ORARY)?\b | \bWITH\s+HOLD\b""", re.X)
# Where that is done on purpose. Each takes its connection with pool.acquire(), which is always cleaned.
ALLOWED = {
    "docstore/__init__.py": 1,          # _add_commit_index: the lock limit of a concurrent index build
    "query_indexes.py": 2,              # no limits, and one builder at a time
    "scripts/database_roles.py": 1,     # one owner job at a time
    "scripts/import_mongo_export.py": 1,  # one import at a time
    "server.py": 2,                     # one start-up at a time
}


def _session_sql(tree):
    """The strings of a file that change the session: plain ones, and the fixed parts of f-strings joined up."""
    inside = {id(part) for node in ast.walk(tree) if isinstance(node, ast.JoinedStr) for part in ast.walk(node) if part is not node}
    for node in ast.walk(tree):
        if id(node) in inside:
            continue
        if isinstance(node, ast.JoinedStr):
            text = "".join(p.value if isinstance(p, ast.Constant) else "x" for p in node.values)
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            text = node.value
        else:
            continue
        if SESSION.search(text):
            yield node.lineno


def test_only_the_listed_places_change_a_session():
    found = {}
    for path in sorted(BACKEND.rglob("*.py")):
        name = path.relative_to(BACKEND).as_posix()
        if name.split("/")[0].startswith(("tests", ".")):
            continue
        if lines := list(_session_sql(ast.parse(path.read_text(encoding="utf-8")))):
            found[name] = lines
    assert {name: len(lines) for name, lines in found.items()} == ALLOWED, (
        "Session settings and session locks are not undone on a docstore checkout. Use SET LOCAL or a transaction lock, or "
        f"take the connection with pool.acquire() and list it here. Found: {found}")


@pytest.mark.parametrize("sql, changes", [
    ("SET lock_timeout = 0", True), ("SELECT 1; SET statement_timeout = 0", True),
    ("SELECT pg_try_advisory_lock(1)", True), ("LISTEN changes", True), ("CREATE TEMP TABLE t (a int)", True),
    ("SELECT set_config('a', 'b', false)", True), ("DECLARE c CURSOR WITH HOLD FOR SELECT 1", True),
    ("SET LOCAL lock_timeout = 0", False), ("SELECT pg_advisory_xact_lock(1)", False),
    ("SELECT set_config('a', 'b', true)", False), ("UPDATE t SET a = 1", False), ("set THE_KEY to change it", False)])
def test_the_check_knows_what_a_session_change_is(sql, changes):
    assert bool(SESSION.search(sql)) is changes


def _statements(monkeypatch):
    """Every statement text the driver is given, in order (a clean-up is one of them)."""
    seen = []
    for name in ("execute", "fetch", "fetchval", "fetchrow"):
        real = getattr(asyncpg.Connection, name)

        def spy(self, query, *args, _real=real, **kwargs):
            seen.append(query)
            return _real(self, query, *args, **kwargs)
        monkeypatch.setattr(asyncpg.Connection, name, spy)
    return seen


async def _state(conn):
    return (await conn.fetchval("SHOW statement_timeout"),
            await conn.fetchval("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()"))


@needs_database
def test_a_request_checkout_is_released_without_a_query_and_any_other_is_cleaned(monkeypatch):
    async def scenario(api, tokens, db):
        pool = await db.client._pool.get()
        await db.users.find_one({"id": "ua"})
        seen = _statements(monkeypatch)
        await db.users.find_one({"id": "ua"})
        await db.users.count_documents({"id": "ua"})
        async with docstore.read_connection(db, ["users"]) as conn:
            await conn.fetchval("SELECT 1")
        assert len(seen) == 3 and not any("RESET" in q for q in seen), seen
        async with docstore._pooled(pool) as conn:
            normal = await _state(conn)
        # Two raw checkouts of the pool's only connection: the first one's settings and lock are gone in the second.
        async with pool.acquire() as conn:
            await conn.execute("SET statement_timeout = 0; SELECT pg_advisory_lock(145901)")
            assert await _state(conn) == ("0", 1)
        assert "RESET ALL" in seen[-1]
        async with docstore._pooled(pool) as conn:
            assert await _state(conn) == normal and normal[1] == 0
        # A plain checkout's promise covers that checkout only.
        async with pool.acquire() as conn:
            await conn.execute("SET statement_timeout = 0")
        assert "RESET ALL" in seen[-1]

    monkeypatch.setenv("DB_POOL_SIZE", "1")
    run(monkeypatch, scenario)


@needs_database
def test_an_abandoned_transaction_or_query_never_reaches_the_next_user(monkeypatch):
    async def scenario(api, tokens, db):
        pool = await db.client._pool.get()
        await db.users.find_one({"id": "ua"})
        async with docstore._pooled(pool) as conn:
            pid = await conn.fetchval("SELECT pg_backend_pid()")
            normal = await _state(conn)
            await conn.execute("BEGIN; SET LOCAL statement_timeout = 0; SELECT pg_advisory_xact_lock(145902)")
            assert await _state(conn) == ("0", 1)
        async with docstore._pooled(pool) as conn:
            assert await _state(conn) == normal and not conn.is_in_transaction()
            assert await conn.fetchval("SELECT pg_backend_pid()") == pid  # the same connection, not a new one

        async def slow():
            async with docstore.transaction(db):
                async with docstore._acquire(pool) as conn:
                    await conn.execute("SELECT pg_advisory_xact_lock(145903), pg_sleep(30)")
        task = asyncio.ensure_future(slow())
        await asyncio.sleep(0.2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        async with docstore._pooled(pool) as conn:
            assert await _state(conn) == normal and not conn.is_in_transaction()

    monkeypatch.setenv("DB_POOL_SIZE", "1")
    run(monkeypatch, scenario)


@needs_database
def test_a_read_cut_off_between_its_two_steps_leaves_no_lock_behind(monkeypatch):
    """The driver prepares a new statement in one step and runs it in the next. Cut off in between, the server still waits
    for the second step and keeps the table locked, and the driver sees nothing to undo (#1499)."""
    async def scenario(api, tokens, db):
        pool = await db.client._pool.get()
        await db.users.find_one({"id": "ua"})
        real = asyncpg.Connection._get_statement

        async def cut_off(self, *args, **kwargs):
            await real(self, *args, **kwargs)
            raise asyncio.CancelledError  # the request ended just as the first step was answered

        async with docstore._pooled(pool) as conn:
            pid = await conn.fetchval("SELECT pg_backend_pid()")
        monkeypatch.setattr(asyncpg.Connection, "_get_statement", cut_off)
        with pytest.raises(asyncio.CancelledError):
            await db.users.find_one({"email": "never asked before"})
        monkeypatch.setattr(asyncpg.Connection, "_get_statement", real)
        other = await asyncpg.connect(os.environ["DATABASE_URL"])
        try:
            held = await other.fetchval("SELECT count(*) FROM pg_locks WHERE pid = $1", pid)
            state = await other.fetchval("SELECT state FROM pg_stat_activity WHERE pid = $1", pid)
        finally:
            await other.close()
        assert (held, state) == (0, "idle")
        async with docstore._pooled(pool) as conn:
            assert await conn.fetchval("SELECT pg_backend_pid()") == pid  # the same connection, not a new one

    monkeypatch.setenv("DB_POOL_SIZE", "1")
    run(monkeypatch, scenario)


@needs_database
def test_an_empty_one_of_filter_and_a_count_do_not_read_whole_records(monkeypatch):
    async def scenario(api, tokens, db):
        photo = "x" * 200_000
        await db.submissions.insert_many([
            {"id": f"n{i}", "dealership_id": "DA", "created_at": f"2026-01-0{i + 1}", "thumbnail": photo} for i in range(5)])
        got = []
        real = docstore._load
        monkeypatch.setattr(docstore, "_load", lambda raw: got.append(len(raw)) or real(raw))
        where = {"thumbnail": {"$exists": True}, "created_at": {"$gte": "2026-01-02", "$lt": "2026-01-05"}}
        assert await db.submissions.count_documents({"id": {"$in": []}}) == 0
        assert await db.submissions.find({"dealership_id": "DA", "id": {"$in": []}}).to_list(10) == []
        assert await db.submissions.count_documents({"$or": [{"id": {"$in": []}}, {"id": "n1"}]}) == 1
        assert got == []
        assert await db.submissions.count_documents({"created_at": where["created_at"], "deal.done": {"$ne": True}}) == 3
        assert len(got) >= 3 and max(got) < 500, got  # only the fields the filter reads
        assert await db.submissions.count_documents(where) == 3  # a filter on the photo itself still reads it
        # An empty list changes and deletes nothing.
        await db.submissions.update_many({"id": {"$in": []}}, {"$set": {"marked": True}})
        await db.submissions.delete_many({"id": {"$in": []}})
        assert await db.submissions.count_documents({"id": {"$in": [f"n{i}" for i in range(5)]}, "marked": {"$ne": True}}) == 5

    run(monkeypatch, scenario)


@needs_database
def test_a_long_statement_is_prepared_once(monkeypatch):
    """The driver keeps no statement over 15 KB unless told to: the long lists were prepared, and planned, on every
    call, which is one more round trip each (#1444)."""
    async def scenario(api, tokens, db):
        pool = await db.client._pool.get()
        async with pool.acquire() as conn:
            for _ in range(2):
                await conn.fetchval("SELECT $1::int /* long statement " + "x" * 16_000 + " */", 1)
            assert await conn.fetchval("SELECT count(*) FROM pg_prepared_statements WHERE statement LIKE '%long statement%'"
                                       " AND generic_plans + custom_plans = 2") == 1

    run(monkeypatch, scenario)
