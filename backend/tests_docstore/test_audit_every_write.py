"""Every way the data layer can change data leaves an audit entry (#294). One row per write method: if a new
method is added to docstore.Collection and not listed here, the last test fails."""
import inspect

import docstore
from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - same throwaway-database harness

# method -> (a call that changes data, the audit op it must leave)
CASES = {
    "insert_one": (lambda c: c.insert_one({"id": "a", "n": 1}), "insert"),
    "insert_many": (lambda c: c.insert_many([{"id": "b", "n": 1}, {"id": "c", "n": 1}]), "insert"),
    "update_one": (lambda c: c.update_one({"id": "seed"}, {"$set": {"n": 2}}), "update"),
    "update_many": (lambda c: c.update_many({}, {"$set": {"n": 3}}), "update"),
    "replace_one": (lambda c: c.replace_one({"id": "seed"}, {"id": "seed", "n": 4}), "update"),
    "find_one_and_update": (lambda c: c.find_one_and_update({"id": "seed"}, {"$set": {"n": 5}}), "update"),
    "find_one_and_replace": (lambda c: c.find_one_and_replace({"id": "seed"}, {"id": "seed", "n": 6}), "update"),
    "delete_one": (lambda c: c.delete_one({"id": "seed"}), "delete"),
    "delete_many": (lambda c: c.delete_many({}), "delete"),
    "find_one_and_delete": (lambda c: c.find_one_and_delete({"id": "seed"}), "delete"),
    "drop": (lambda c: c.drop(), "drop"),
}
READ_ONLY = {"committed_after", "find", "find_one", "count_documents", "estimated_document_count", "distinct", "aggregate", "find_locked",
             "create_index", "create_indexes", "drop_index", "full_name",
             "content_checksum", "content_diff", "home_cover_history", "home_cover_summary"}  # one SELECT each, computed in Postgres (#543)


def test_every_write_method_is_listed():
    public = {n for n, _ in inspect.getmembers(docstore.Collection, callable) if not n.startswith("_")}
    assert public - READ_ONLY - set(CASES) == set(), "a new docstore method: say here whether it changes data"


def test_every_write_method_leaves_an_audit_entry(monkeypatch):
    async def scenario(db, governance):
        missing = []
        for i, (name, (call, op)) in enumerate(CASES.items()):
            coll = db[f"things_{i}"]
            await coll.insert_one({"id": "seed", "n": 0})
            before = await db.audit_events.count_documents({"collection": coll.name})
            await call(coll)
            entries = await db.audit_events.find({"collection": coll.name}, {"_id": 0}).to_list(None)
            if len(entries) <= before or not any(e["op"].endswith(op) for e in entries[before:]):
                missing.append(name)
        return missing

    assert run(monkeypatch, scenario) == []
