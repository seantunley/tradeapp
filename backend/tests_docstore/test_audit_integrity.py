"""The audit trail is append-only and tamper-evident (#284): the database refuses changes outside maintenance,
maintenance is itself recorded, and verification finds an altered entry, a missing one and a broken chain."""
from datetime import datetime, timedelta, timezone

import pytest

from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness

LATER = datetime.now(timezone.utc) + timedelta(minutes=5)  # past the sealing delay


async def _raw(db, sql, *args):
    pool = await db.client._pool.get()
    async with pool.acquire() as conn:
        return await conn.execute(sql.replace("AUDIT", db.audit_events._tbl).replace("SEALS", db.audit_seals._tbl), *args)


def test_the_database_refuses_to_change_or_delete_an_entry(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "t1"})
        refused = []
        for name, attempt in (
            ("update", lambda: db.audit_events.update_many({}, {"$set": {"actor_name": "nobody"}})),
            ("delete", lambda: db.audit_events.delete_many({})),
            ("raw delete", lambda: _raw(db, "DELETE FROM AUDIT")),
            ("truncate", lambda: _raw(db, "TRUNCATE AUDIT")),
        ):
            try:
                await attempt()
            except Exception as e:
                refused.append((name, "append-only" in str(e)))
        return refused, await db.audit_events.count_documents({}), audit_integrity.STATE["guard"]

    refused, left, guard = run(monkeypatch, scenario)
    assert refused == [("update", True), ("delete", True), ("raw delete", True), ("truncate", True)]
    assert left == 1 and guard == "installed"


def test_maintenance_is_the_one_door_and_is_itself_recorded(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "t1", "sa_id_number": "8001015009087"})
        await db.things.insert_one({"id": "t2"})
        await audit_integrity.seal(db, LATER)
        with pytest.raises(ValueError):
            async with audit_integrity.maintenance(db, ""):
                pass
        removed = await audit_integrity.remove_entries(db, {"entity_id": "t2"}, "retention: test")
        entry = await db.audit_events.find_one({"entity_id": "t1"})
        async with audit_integrity.maintenance(db, "redaction: test"):
            await audit_integrity.rewrite_entry(db, entry["id"], {"note": "redacted"}, "redaction: test")
        events = [e["summary"] for e in await db.audit_events.find({"event": "audit.maintenance"}, {"_id": 0}).to_list(None)]
        await audit_integrity.seal(db, LATER)
        result = await audit_integrity.verify(db)
        # The door closes behind it: the next plain change is refused again.
        try:
            await db.audit_events.delete_many({})
            closed = False
        except Exception:
            closed = True
        return removed, sorted(events), result, closed

    removed, events, result, closed = run(monkeypatch, scenario)
    assert removed == 1 and closed
    assert events == ["Audit trail maintenance: redaction: test", "Audit trail maintenance: retention: test"]
    assert result["ok"] and result["missing_count"] == 0 and result["altered_count"] == 0  # deliberate changes verify clean


def test_verification_finds_an_altered_entry_a_missing_one_and_a_broken_chain(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        for i in range(6):
            await db.things.insert_one({"id": f"t{i}", "n": i})
        assert await audit_integrity.seal(db) == 0  # too new: not sealed yet
        sealed = await audit_integrity.seal(db, LATER)
        clean = await audit_integrity.verify(db)
        ids = [e["id"] for e in await db.audit_events.find({}, {"_id": 0, "id": 1}).sort("at", 1).to_list(None)]
        # Someone with the database bypasses the trigger (as its owner could) and tampers.
        await _raw(db, "ALTER TABLE AUDIT DISABLE TRIGGER USER")
        await _raw(db, "ALTER TABLE SEALS DISABLE TRIGGER USER")
        await db.audit_events.update_one({"id": ids[1]}, {"$set": {"actor_name": "someone else"}})
        await db.audit_events.delete_one({"id": ids[3]})
        tampered = await audit_integrity.verify(db)
        await db.audit_seals.delete_one({"id": ids[4]})  # hide a seal: the chain no longer joins
        broken = await audit_integrity.verify(db)
        return sealed, clean, ids, tampered, broken

    sealed, clean, ids, tampered, broken = run(monkeypatch, scenario)
    assert sealed == 6 and clean["ok"] and clean["checked"] == 6 and clean["head"]["chain"]
    assert not tampered["ok"] and tampered["altered"] == [ids[1]] and tampered["missing"] == [ids[3]]
    assert tampered["chain_breaks"] == 0 and broken["chain_breaks"] == 1


def test_a_late_commit_is_sealed_on_a_later_pass(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "a"})
        await db.things.insert_one({"id": "b"})
        first = await db.audit_events.find_one({"entity_id": "a"})
        # As if "a" had not committed when the first pass ran: seal only "b" by hiding "a" behind the horizon.
        await _raw(db, "ALTER TABLE AUDIT DISABLE TRIGGER USER")
        await db.audit_events.update_one({"id": first["id"]}, {"$set": {"at": (LATER + timedelta(hours=1)).isoformat()}})
        one = await audit_integrity.seal(db, LATER)
        two = await audit_integrity.seal(db, LATER + timedelta(hours=2))
        seals = await db.audit_seals.find({}, {"_id": 0}).to_list(None)
        return one, two, {s["id"]: s.get("late", False) for s in seals}, first["id"], (await audit_integrity.verify(db))["chain_breaks"]

    one, two, late, first_id, breaks = run(monkeypatch, scenario)
    assert (one, two) == (1, 1) and late[first_id] is True and breaks == 0
