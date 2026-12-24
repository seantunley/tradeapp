"""A write with no audit hook is refused (#324): a script that opens the database and forgets governance.run_script
fails instead of changing data with no audit entry. The only way past is an opt-out named in the call."""
import pathlib
import re

import asyncpg
import pytest

from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness


def _forgetful_script(monkeypatch):
    """As in a script run on its own: nothing installed the hook, and this process has no test-suite opt-out."""
    import docstore
    monkeypatch.setattr(docstore, "AUDIT_HOOK", None)
    monkeypatch.setattr(docstore, "_UNAUDITED_PROCESS", None)


def test_every_write_method_is_refused_without_the_hook_and_nothing_lands(monkeypatch):
    async def scenario(db, governance):
        import docstore
        await db.dealers.insert_one({"id": "kept", "n": 1})  # written while the hook is installed
        _forgetful_script(monkeypatch)
        refused = []
        attempts = {
            "insert_one": lambda: db.dealers.insert_one({"id": "new"}),
            "insert_many": lambda: db.dealers.insert_many([{"id": "a"}, {"id": "b"}]),
            "update_one": lambda: db.dealers.update_one({"id": "kept"}, {"$set": {"n": 2}}),
            "update_many": lambda: db.dealers.update_many({}, {"$set": {"n": 3}}),
            "upsert": lambda: db.dealers.update_one({"id": "up"}, {"$set": {"n": 4}}, upsert=True),
            "replace_one": lambda: db.dealers.replace_one({"id": "kept"}, {"id": "kept", "n": 5}),
            "find_one_and_update": lambda: db.dealers.find_one_and_update({"id": "kept"}, {"$set": {"n": 6}}),
            "delete_one": lambda: db.dealers.delete_one({"id": "kept"}),
            "delete_many": lambda: db.dealers.delete_many({}),
            "find_one_and_delete": lambda: db.dealers.find_one_and_delete({"id": "kept"}),
            "drop": lambda: db.dealers.drop(),
        }
        for name, attempt in attempts.items():
            with pytest.raises(docstore.UnauditedWrite):
                await attempt()
            refused.append(name)
        # A write that changes nothing writes nothing, so it has nothing to refuse.
        await db.dealers.update_one({"id": "missing"}, {"$set": {"n": 7}})
        return refused, await db.dealers.find({}, {"_id": 0}).to_list(None)

    refused, left = run(monkeypatch, scenario)
    assert len(refused) == 11
    assert left == [{"id": "kept", "n": 1}]  # every refused write rolled back


def test_the_trail_itself_takes_only_its_own_entries_without_the_hook_and_is_never_dropped(monkeypatch):
    """#324 review: the audit table's exemption is for its own inserts only. Without the hook, an update or delete of
    an entry is refused like any other write, and no governance store can be dropped, even under a named opt-out."""
    async def scenario(db, governance):
        import docstore
        await db.dealers.insert_one({"id": "d1"})  # leaves one audit entry, written with the hook
        entries = await db.audit_events.count_documents({})
        _forgetful_script(monkeypatch)
        await db.audit_events.insert_one({"op": "event", "event": "own.entry"})  # the trail's own entry: allowed
        refused = []
        for name, attempt in {
            "update_one": lambda: db.audit_events.update_one({}, {"$set": {"summary": "rewritten"}}),
            "delete_many": lambda: db.audit_events.delete_many({}),
            "drop": lambda: db.audit_events.drop(),
        }.items():
            # refused by docstore, or first by the table's own append-only trigger where it has one (#294)
            with pytest.raises((docstore.UnauditedWrite, RuntimeError, asyncpg.exceptions.InsufficientPrivilegeError)):
                await attempt()
            refused.append(name)
        dropped = []
        with docstore.unaudited("test: even a named opt-out can't drop a governance store"):
            for store in sorted(docstore.PROTECTED_FROM_DROP):
                with pytest.raises(RuntimeError, match="governance store"):
                    await db[store].drop()
                dropped.append(store)
        return entries, refused, dropped, await db.audit_events.count_documents({}), \
            await db.audit_events.count_documents({"summary": "rewritten"})

    entries, refused, dropped, after, rewritten = run(monkeypatch, scenario)
    assert refused == ["update_one", "delete_many", "drop"]
    assert dropped == sorted(["audit_events", "audit_seals", "audit_seal_checkpoint", "system_logs", "trash"])
    assert after == entries + 1 and rewritten == 0  # nothing went, nothing was rewritten


def test_a_script_that_forgets_run_script_fails_and_one_that_uses_it_is_audited(monkeypatch):
    async def scenario(db, governance):
        import docstore
        _forgetful_script(monkeypatch)

        async def main():
            await db.dealers.insert_one({"id": "d1"})

        with pytest.raises(docstore.UnauditedWrite, match="governance.run_script"):
            await main()
        before = await db.dealers.count_documents({})
        await governance.run_script("purge-test-dealers", main)
        return before, await db.audit_events.find_one({"collection": "dealers"}, {"_id": 0})

    before, entry = run(monkeypatch, scenario)
    assert before == 0
    assert entry["actor_name"].startswith("script:purge-test-dealers")


def test_the_opt_out_is_named_and_scoped(monkeypatch):
    async def scenario(db, governance):
        import docstore
        _forgetful_script(monkeypatch)
        with pytest.raises(ValueError):
            with docstore.unaudited(" "):
                pass
        with docstore.unaudited("test: a named, scoped opt-out"):
            await db.dealers.insert_one({"id": "inside"})
        with pytest.raises(docstore.UnauditedWrite):
            await db.dealers.insert_one({"id": "after"})
        return await db.dealers.distinct("id")

    assert run(monkeypatch, scenario) == ["inside"]


def test_only_tests_and_the_owner_job_opt_out():
    """The opt-out is for test suites and the owner job's own record. Nothing the server runs may use it."""
    root = pathlib.Path(__file__).resolve().parent.parent
    users = set()
    for path in root.rglob("*.py"):
        rel = path.relative_to(root).as_posix()
        if rel.startswith((".venv/", "tests_docstore/")) or rel == "docstore/__init__.py":
            continue
        if re.search(r"\b(allow_unaudited|unaudited)\(", path.read_text(errors="ignore")):
            users.add(rel)
    assert users == {"scripts/database_roles.py", "scripts/bench_queries.py", "scripts/bench_routes.py"}
