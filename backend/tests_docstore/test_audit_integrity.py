"""The audit trail is append-only and tamper-evident (#284): the database refuses changes outside maintenance and
records every change it lets through, maintenance is signed, seals are signed and numbered, and verification finds
an altered entry, a missing one, a broken chain, a forged seal or mark, seals cut from the end, all seals gone, a
rollback, an unsigned change, a missing trigger and an entry that never got a seal."""
import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from tests_docstore.test_governance import pytestmark, run  # noqa: F401 - the throwaway-database harness

LATER = datetime.now(timezone.utc) + timedelta(minutes=5)  # past the sealing delay
KEY = "k" * 40


@pytest.fixture(autouse=True)
def _seal_key(monkeypatch):
    monkeypatch.setenv("AUDIT_SEAL_KEY", KEY)
    monkeypatch.delenv("AUDIT_SEAL_KEY_PREVIOUS", raising=False)
    monkeypatch.delenv("AUDIT_GUARD_REQUIRED", raising=False)


async def _raw(db, sql, *args, fetch=False):
    pool = await db.client._pool.get()
    sql = (sql.replace("AUDIT", db.audit_events._tbl).replace("SEALS", db.audit_seals._tbl)
           .replace("BYPASS", f'"{db._schema}".tradeapp_audit_bypass').replace("CHECKPOINT", db.audit_seal_checkpoint._tbl))
    async with pool.acquire() as conn:
        return await (conn.fetch(sql, *args) if fetch else conn.execute(sql, *args))


async def _as_owner(db):
    """Someone with the database switches the triggers off, as the tables' owner can."""
    for table in ("AUDIT", "SEALS"):
        await _raw(db, f"ALTER TABLE {table} DISABLE TRIGGER USER")


async def _guard_back(db):
    for table in ("AUDIT", "SEALS"):
        await _raw(db, f"ALTER TABLE {table} ENABLE TRIGGER USER")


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
        return refused, await db.audit_events.count_documents({}), audit_integrity.state()

    refused, left, state = run(monkeypatch, scenario)
    assert refused == [("update", True), ("delete", True), ("raw delete", True), ("truncate", True)]
    assert left == 1 and state["guard"] == "installed" and state["guard_problems"] == [] and state["keyed"] is True
    assert state["app_role_can_remove_guard"] is True  # in this test database the app's role owns the tables: said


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
            await audit_integrity.rewrite_entry(db, entry["id"], {"summary": "redacted"}, "redaction: test")
        events = await db.audit_events.find({"event": "audit.maintenance"}, {"_id": 0}).to_list(None)
        await audit_integrity.seal(db, LATER)
        result = await audit_integrity.verify(db)
        let_through = await _raw(db, "SELECT tbl, op, reason FROM BYPASS ORDER BY at, tbl, op", fetch=True)
        # The door closes behind it: the next plain change is refused again.
        try:
            await db.audit_events.delete_many({})
            closed = False
        except Exception:
            closed = True
        # and maintenance never opens TRUNCATE
        try:
            async with audit_integrity.maintenance(db, "trying to truncate"):
                await docstore_conn().execute(f"TRUNCATE {db.audit_events._tbl}")
            truncated = True
        except Exception as e:
            truncated = "append-only" not in str(e)
        return removed, events, result, closed, truncated, [tuple(r) for r in let_through]

    def docstore_conn():
        import docstore
        return docstore._TX_CONN.get()

    removed, events, result, closed, truncated, let_through = run(monkeypatch, scenario)
    assert removed == 1 and closed and not truncated
    assert sorted(e["summary"] for e in events) == ["Audit trail maintenance: redaction: test", "Audit trail maintenance: retention: test"]
    assert all(e["details"]["txid"] and e["details"]["mac"] and e["details"]["kid"] for e in events)  # signed, with its transaction
    # deliberate changes verify clean: every change the trigger let through belongs to a signed event
    assert result["status"] == "ok" and result["missing_count"] == 0 and result["altered_count"] == 0
    assert result["unrecorded_maintenance_count"] == 0 and result["forged_count"] == 0
    # the trigger wrote its own record of what it let through, in the database's words
    assert {(t.split("__")[-1], op) for t, op, _ in let_through} >= {("audit_events", "DELETE"), ("audit_events", "UPDATE"), ("audit_seals", "UPDATE")}
    assert {reason for _, _, reason in let_through} == {"retention: test", "redaction: test"}


def test_a_change_made_by_setting_the_bypass_by_hand_is_found_and_its_record_cannot_be_removed(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        for i in range(3):
            await db.things.insert_one({"id": f"t{i}"})
        await audit_integrity.seal(db, LATER)
        victim = await db.audit_events.find_one({"entity_id": "t1"})
        pool = await db.client._pool.get()
        async with pool.acquire() as conn:  # any session can set the setting the trigger reads
            async with conn.transaction():
                await conn.execute("SELECT set_config('tradeapp.audit_maintenance', 'just tidying', true)")
                await conn.execute(f"DELETE FROM {db.audit_events._tbl} WHERE doc->>'id' = $1", victim["id"])
        result = await audit_integrity.verify(db)
        attempts = []
        for sql in ("DELETE FROM BYPASS", "UPDATE BYPASS SET reason = 'x'", "TRUNCATE BYPASS"):
            try:
                async with pool.acquire() as conn:
                    async with conn.transaction():
                        await conn.execute("SELECT set_config('tradeapp.audit_maintenance', 'covering tracks', true)")
                        await _raw_on(conn, db, sql)
                attempts.append("allowed")
            except Exception as e:
                attempts.append("append-only" in str(e))
        # a forged maintenance event doesn't cover it: it can't be signed without the server's key
        row = (await _raw(db, "SELECT txid::text AS txid FROM BYPASS", fetch=True))[0]
        await governance.record("audit.maintenance", "Audit trail maintenance: just tidying", entity_type="audit_events", db=db,
                                details={"txid": row["txid"], "reason": "just tidying", "kid": "", "mac": "0" * 64})
        forged_event = await audit_integrity.verify(db)
        return victim["id"], result, attempts, forged_event

    async def _raw_on(conn, db, sql):
        await conn.execute(sql.replace("BYPASS", f'"{db._schema}".tradeapp_audit_bypass'))

    victim, result, attempts, forged_event = run(monkeypatch, scenario)
    assert result["status"] == "failed" and result["missing"] == [victim]
    assert result["unrecorded_maintenance_count"] == 1
    assert result["unrecorded_maintenance"][0]["op"] == "DELETE" and result["unrecorded_maintenance"][0]["reason"] == "just tidying"
    assert attempts == [True, True, True]  # the record of what was let through has no door at all
    assert forged_event["unrecorded_maintenance_count"] == 1


def test_verification_finds_an_altered_entry_a_missing_one_and_a_broken_chain(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        for i in range(6):
            await db.things.insert_one({"id": f"t{i}", "n": i})
        assert await audit_integrity.seal(db) == 0  # too new: not sealed yet
        sealed = await audit_integrity.seal(db, LATER)
        clean = await audit_integrity.verify(db)
        ids = [e["id"] for e in await db.audit_events.find({}, {"_id": 0, "id": 1}).sort("at", 1).to_list(None)]
        await _as_owner(db)
        unguarded = await audit_integrity.verify(db)
        await db.audit_events.update_one({"id": ids[1]}, {"$set": {"actor_name": "someone else"}})
        await db.audit_events.delete_one({"id": ids[3]})
        tampered = await audit_integrity.verify(db)
        await db.audit_seals.delete_one({"id": ids[4]})  # hide a seal: the chain no longer joins
        broken = await audit_integrity.verify(db)
        return sealed, clean, ids, unguarded, tampered, broken

    sealed, clean, ids, unguarded, tampered, broken = run(monkeypatch, scenario)
    assert sealed == 6 and clean["ok"] and clean["status"] == "ok" and clean["checked"] == 6
    assert clean["head"]["n"] == 6 and clean["head"]["anchor"] == f"6:{clean['head']['chain']}" and clean["keyed"]
    # a disabled trigger is itself a finding: the guard is read from the database, not assumed
    assert unguarded["status"] == "failed" and "disabled" in unguarded["guard"] and any("trigger" in p for p in unguarded["problems"])
    assert not tampered["ok"] and tampered["altered"] == [ids[1]] and tampered["missing"] == [ids[3]]
    assert tampered["chain_breaks"] == 0 and broken["chain_breaks"] == 1


def test_a_forged_removed_mark_or_digest_does_not_pass(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        for i in range(4):
            await db.things.insert_one({"id": f"t{i}", "n": i})
        await audit_integrity.seal(db, LATER)
        ids = [e["id"] for e in await db.audit_events.find({}, {"_id": 0, "id": 1}).sort("at", 1).to_list(None)]
        await _as_owner(db)
        # delete an entry and mark its seal "removed", as retention would have
        await db.audit_events.delete_one({"id": ids[0]})
        await db.audit_seals.update_one({"id": ids[0]}, {"$set": {"removed": {"at": "2026-01-01T00:00:00+00:00", "reason": "retention"}}})
        # change an entry and update its seal's current digest to match, as a redaction would have
        await db.audit_events.update_one({"id": ids[2]}, {"$set": {"actor_name": "someone else"}})
        entry = await db.audit_events.find_one({"id": ids[2]})
        await db.audit_seals.update_one({"id": ids[2]}, {"$set": {"digest": audit_integrity.digest(entry), "rewritten": {"at": "x", "reason": "y"}}})
        await _guard_back(db)
        return ids, await audit_integrity.verify(db)

    ids, result = run(monkeypatch, scenario)
    assert result["status"] == "failed" and sorted(result["forged"]) == sorted([ids[0], ids[2]])
    assert result["missing_count"] == 0 and result["altered_count"] == 0  # the marks alone would have hidden both


def test_without_a_key_seals_still_catch_an_edit_but_say_they_are_not_keyed(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        monkeypatch.delenv("AUDIT_SEAL_KEY")
        for i in range(3):
            await db.things.insert_one({"id": f"t{i}"})
        await audit_integrity.seal(db, LATER)
        clean = await audit_integrity.verify(db)
        state = audit_integrity.state()
        # the key is set later: earlier seals stay plain, new ones are signed, and a plain one after that is refused
        monkeypatch.setenv("AUDIT_SEAL_KEY", KEY)
        await db.things.insert_one({"id": "later"})
        await audit_integrity.seal(db, LATER + timedelta(minutes=1))
        adopted = await audit_integrity.verify(db)
        kids = [s.get("kid") for s in await db.audit_seals.find({}, {"_id": 0}).sort("n", 1).to_list(None)]
        cp = await db.audit_seal_checkpoint.find_one({"_id": "head"})
        return clean, state, adopted, kids, cp

    clean, state, adopted, kids, cp = run(monkeypatch, scenario)
    assert clean["status"] == "ok" and clean["keyed"] is False and state["keyed"] is False
    assert adopted["status"] == "ok" and adopted["keyed"] is True
    assert kids == ["", "", "", kids[3]] and kids[3] and cp["unkeyed_through"] == 3 and cp["kid"] == kids[3]


def test_seals_cut_from_the_end_all_seals_gone_and_a_rollback_are_found(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        for i in range(5):
            await db.things.insert_one({"id": f"t{i}"})
        await audit_integrity.seal(db, LATER)
        clean = await audit_integrity.verify(db)
        ids = [e["id"] for e in await db.audit_events.find({}, {"_id": 0, "id": 1}).sort("at", 1).to_list(None)]
        seals = await db.audit_seals.find({}, {"_id": 0}).sort("n", 1).to_list(None)
        cp = await db.audit_seal_checkpoint.find_one({"_id": "head"})
        await _as_owner(db)
        # 1. the two newest entries and their seals are removed: the chain that is left is whole
        await db.audit_events.delete_many({"id": {"$in": ids[3:]}})
        await db.audit_seals.delete_many({"id": {"$in": ids[3:]}})
        tail = await audit_integrity.verify(db)
        sealed_over = await audit_integrity.seal(db, LATER + timedelta(minutes=1))  # the sealer won't build on it
        sealing = audit_integrity.state()["sealing"]
        # 2. the checkpoint is wound back to match (it can't be signed without the key)
        await db.audit_seal_checkpoint.update_one({"_id": "head"}, {"$set": {"n": 3, "chain": seals[2]["chain"], "entry_seq": seals[2]["entry_seq"]}})
        rewound = await audit_integrity.verify(db)
        # 3. the checkpoint is removed
        await db.audit_seal_checkpoint.delete_many({})
        no_checkpoint = await audit_integrity.verify(db)
        # 4. every seal is removed too: a server that had seen them still knows, and so does a saved anchor
        await db.audit_seals.delete_many({})
        nothing = await audit_integrity.verify(db)
        audit_integrity._SEEN.clear()  # as after a restart: only an anchor kept outside the database is left
        await _guard_back(db)
        restarted = await audit_integrity.seal(db, LATER + timedelta(hours=1))
        resealed = await audit_integrity.verify(db)
        against_anchor = await audit_integrity.verify(db, anchor=clean["head"]["anchor"])
        good_anchor = await audit_integrity.verify(db, anchor=resealed["head"]["anchor"])
        flags = [bool(s.get("overdue")) for s in await db.audit_seals.find({}, {"_id": 0}).to_list(None)]
        return cp, tail, sealed_over, sealing, rewound, no_checkpoint, nothing, restarted, resealed, against_anchor, good_anchor, flags

    cp, tail, sealed_over, sealing, rewound, no_checkpoint, nothing, restarted, resealed, against_anchor, good_anchor, flags = \
        run(monkeypatch, scenario)
    assert cp["n"] == 5 and cp["mac"]
    assert tail["status"] == "failed" and tail["chain_breaks"] == 0 and tail["missing_count"] == 0  # the old checks alone saw nothing
    assert "2 seal(s) were removed from the end" in tail["checkpoint"] and tail["rolled_back"]
    assert sealed_over == 0 and sealing.startswith("stopped: 2 seal(s) were removed")
    assert rewound["status"] == "failed" and "signature" in rewound["checkpoint"]
    assert no_checkpoint["status"] == "failed" and "checkpoint is missing" in no_checkpoint["checkpoint"]
    assert nothing["status"] == "failed" and nothing["rolled_back"] and nothing["checked"] == 0
    # with every trace gone from the database and the server restarted, sealing starts again, and says so on each seal
    assert restarted == 3 and all(flags) and resealed["status"] == "ok"
    assert against_anchor["status"] == "failed" and against_anchor["anchor"] in ("not found", "does not match")
    assert good_anchor["status"] == "ok" and good_anchor["anchor"] == "matches"


def test_an_entry_that_never_got_a_seal_keeps_the_trail_from_verifying(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "a"})
        await audit_integrity.seal(db, LATER)
        await _as_owner(db)
        await db.things.insert_one({"id": "b"})
        b = await db.audit_events.find_one({"entity_id": "b"})
        old = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
        await db.audit_events.update_one({"id": b["id"]}, {"$set": {"at": old}})  # written two hours ago, never sealed
        await _guard_back(db)
        return await audit_integrity.verify(db), await audit_integrity.verify(db, limit=1)

    result, windowed = run(monkeypatch, scenario)
    assert result["status"] == "incomplete" and result["ok"] is False and result["unsealed_overdue"] == 1
    assert any("overdue for a seal" in p for p in result["problems"])
    assert windowed["status"] == "incomplete"


def test_a_late_commit_is_sealed_on_a_later_pass(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "a"})
        await db.things.insert_one({"id": "b"})
        first = await db.audit_events.find_one({"entity_id": "a"})
        # As if "a" had not committed when the first pass ran: seal only "b" by hiding "a" behind the horizon.
        await _as_owner(db)
        await db.audit_events.update_one({"id": first["id"]}, {"$set": {"at": (LATER + timedelta(hours=1)).isoformat()}})
        await _guard_back(db)
        one = await audit_integrity.seal(db, LATER)
        two = await audit_integrity.seal(db, LATER + timedelta(hours=2))
        seals = await db.audit_seals.find({}, {"_id": 0}).to_list(None)
        return one, two, {s["id"]: s.get("late", False) for s in seals}, first["id"], (await audit_integrity.verify(db))["chain_breaks"]

    one, two, late, first_id, breaks = run(monkeypatch, scenario)
    assert (one, two) == (1, 1) and late[first_id] is True and breaks == 0


def test_a_commit_later_than_the_quick_pass_looks_is_sealed_by_the_hourly_pass(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        monkeypatch.setattr(audit_integrity, "LOOKBACK", 3)
        await db.things.insert_one({"id": "slow"})  # its transaction stays open while many others commit
        slow = await db.audit_events.find_one({"entity_id": "slow"})
        await _as_owner(db)
        await db.audit_events.update_one({"id": slow["id"]}, {"$set": {"at": (LATER + timedelta(hours=1)).isoformat()}})
        await _guard_back(db)
        for i in range(10):
            await db.things.insert_one({"id": f"t{i}"})
        first = await audit_integrity.seal(db, LATER)
        after = LATER + timedelta(hours=2)
        quick = await audit_integrity.seal(db, after)  # the slow one is more than LOOKBACK below the newest seal
        hourly = await audit_integrity.seal(db, after, reconcile=True)
        seal = await db.audit_seals.find_one({"id": slow["id"]}, {"_id": 0})
        return first, quick, hourly, seal, await audit_integrity.verify(db), audit_integrity.state()["last_reconcile_at"]

    first, quick, hourly, seal, result, reconciled = run(monkeypatch, scenario)
    assert (first, quick, hourly) == (10, 0, 1) and seal["late"] is True and seal["n"] == 11
    assert result["chain_breaks"] == 0 and reconciled


def test_the_waiting_count_reads_only_what_the_pass_could_seal(monkeypatch):
    """#926: the quick pass counts entries still too new to seal only above its lookback floor, so it doesn't read the
    whole trail each minute; the hourly pass counts the whole trail."""
    async def scenario(db, governance):
        from core import audit_integrity
        monkeypatch.setattr(audit_integrity, "LOOKBACK", 3)
        await db.things.insert_one({"id": "slow"})
        slow = await db.audit_events.find_one({"entity_id": "slow"})
        await _as_owner(db)
        await db.audit_events.update_one({"id": slow["id"]}, {"$set": {"at": (LATER + timedelta(hours=1)).isoformat()}})
        await _guard_back(db)
        await db.things.insert_one({"id": "new"})
        new = await db.audit_events.find_one({"entity_id": "new"})
        await _as_owner(db)
        await db.audit_events.update_one({"id": new["id"]}, {"$set": {"at": (LATER + timedelta(hours=1)).isoformat()}})
        await _guard_back(db)
        for i in range(10):
            await db.things.insert_one({"id": f"t{i}"})
        # the "new" entry sits above the newest sealed entry, "slow" far below the lookback floor
        await _as_owner(db)
        await _raw(db, "UPDATE AUDIT SET seq = seq + 1000 WHERE doc->>'id' = $1", new["id"])
        await _guard_back(db)
        sealed = await audit_integrity.seal(db, LATER)  # the first pass has no floor yet: it seals the ten
        again = await audit_integrity.seal(db, LATER)   # this one looks only just below the newest seal
        quick_waiting = audit_integrity.STATE["waiting_to_age"]
        await audit_integrity.seal(db, LATER, reconcile=True)
        return sealed, again, quick_waiting, audit_integrity.STATE["waiting_to_age"]

    sealed, again, quick_waiting, hourly_waiting = run(monkeypatch, scenario)
    assert (sealed, again) == (10, 0)
    assert (quick_waiting, hourly_waiting) == (1, 2)


def test_two_servers_installing_the_guard_together_both_end_up_guarded(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await _raw(db, 'DROP TRIGGER tradeapp_audit_guard ON AUDIT')  # as on a first start: something to create
        results = await asyncio.gather(*[audit_integrity.install_guard(db) for _ in range(4)])
        return results, audit_integrity.state()["guard"], await audit_integrity.check_guard(db)

    results, guard, problems = run(monkeypatch, scenario)
    assert results == [True] * 4 and guard == "installed" and problems == []


def test_a_missing_guard_can_stop_start_up_when_required(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity

        async def broken(*_a, **_k):
            raise PermissionError("must be owner of table")
        monkeypatch.setattr(audit_integrity, "check_guard", broken)
        logged = await audit_integrity.install_guard(db)  # default: logged, shown, and the server starts
        state = audit_integrity.state()["guard"]
        monkeypatch.setenv("AUDIT_GUARD_REQUIRED", "true")
        with pytest.raises(RuntimeError, match="AUDIT_GUARD_REQUIRED"):
            await audit_integrity.install_guard(db)
        return logged, state

    assert run(monkeypatch, scenario) == (False, "failed: PermissionError")


def test_a_seal_key_that_is_too_short_is_refused(monkeypatch):
    from core import audit_integrity
    monkeypatch.setenv("AUDIT_SEAL_KEY", "short")
    with pytest.raises(RuntimeError, match="at least 32"):
        audit_integrity.current_kid()
    assert audit_integrity.state()["keyed"] is False


def test_changing_the_key_keeps_old_seals_verifiable_while_the_previous_key_is_kept(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "a"})
        await audit_integrity.seal(db, LATER)
        monkeypatch.setenv("AUDIT_SEAL_KEY", "n" * 40)
        monkeypatch.setenv("AUDIT_SEAL_KEY_PREVIOUS", KEY)
        await db.things.insert_one({"id": "b"})
        await audit_integrity.seal(db, LATER + timedelta(minutes=1))
        both = await audit_integrity.verify(db)
        monkeypatch.setenv("AUDIT_SEAL_KEY", "m" * 40)  # changed a second time: both earlier keys are still needed
        monkeypatch.setenv("AUDIT_SEAL_KEY_PREVIOUS", f"{KEY}, {'n' * 40}")
        await db.things.insert_one({"id": "c"})
        await audit_integrity.seal(db, LATER + timedelta(minutes=2))
        twice = await audit_integrity.verify(db)
        signed_with = await db.audit_seals.distinct("kid")
        monkeypatch.delenv("AUDIT_SEAL_KEY_PREVIOUS")
        without_old = await audit_integrity.verify(db)
        return both, twice, signed_with, without_old

    both, twice, signed_with, without_old = run(monkeypatch, scenario)
    assert both["status"] == "ok" and both["checked"] == 2
    assert twice["status"] == "ok" and twice["checked"] == 3 and len(signed_with) == 3
    assert without_old["status"] == "incomplete" and without_old["other_key"] == 2  # said, not passed and not failed


def test_each_earlier_seal_key_must_be_long_enough(monkeypatch):
    from core import audit_integrity
    monkeypatch.setenv("AUDIT_SEAL_KEY", "n" * 40)
    monkeypatch.setenv("AUDIT_SEAL_KEY_PREVIOUS", f"{KEY},short")
    with pytest.raises(RuntimeError, match="each key in AUDIT_SEAL_KEY_PREVIOUS must be at least 32"):
        audit_integrity.current_kid()


# ----------------------------------------------------------------------------- second review of #303

def test_new_seals_during_the_first_read_belong_to_the_next_snapshot(monkeypatch):
    import asyncpg

    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "before"})
        assert await audit_integrity.seal(db, LATER) == 1
        for i in range(4):
            await db.things.insert_one({"id": f"pending-{i}"})

        fetchval = asyncpg.Connection.fetchval
        batches = []

        async def commit_after_read(conn, query, *args, **kwargs):
            value = await fetchval(conn, query, *args, **kwargs)
            # The checkpoint SELECT has already pinned the read-only snapshot. A separate
            # pooled connection now commits a full batch before verification resumes.
            if not batches and query.startswith(f"SELECT raw FROM {db[audit_integrity.CHECKPOINT]._tbl}"):
                batches.append(await audit_integrity.seal(db, LATER))
            return value

        with monkeypatch.context() as patch:
            patch.setattr(asyncpg.Connection, "fetchval", commit_after_read)
            during = await audit_integrity.verify(db)
        assert batches == [4]
        assert during["status"] == "ok" and during["checked"] == 1 and not during["rolled_back"]
        # Finishing a check of an older snapshot must never put the process memory back.
        newest = audit_integrity._SEEN[db._schema]
        assert newest[0] == 5
        after = await audit_integrity.verify(db)
        assert after["status"] == "ok" and after["checked"] == 5
        assert (after["head"]["n"], after["head"]["chain"]) == newest

    run(monkeypatch, scenario)


def test_verification_reads_one_snapshot_so_sealing_and_maintenance_alongside_it_cause_no_false_alarm(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        for i in range(5):
            await db.things.insert_one({"id": f"t{i}"})
        await audit_integrity.seal(db, LATER)
        real, seen = audit_integrity.check_guard, {}

        async def meanwhile(database, conn=None):
            # called part-way through verify, on verify's own connection: while it holds its snapshot, the sealer
            # seals new entries and retention removes an old one, each on its own connection, and both commit
            if conn is not None and "isolation" not in seen:
                seen["isolation"] = await conn.fetchval("SHOW transaction_isolation")
                seen["read_only"] = await conn.fetchval("SHOW transaction_read_only")
                await db.things.insert_one({"id": "new"})
                seen["sealed"] = await audit_integrity.seal(db, LATER + timedelta(minutes=1))
                seen["removed"] = await audit_integrity.remove_entries(db, {"entity_id": "t0"}, "retention: while verifying")
            return await real(database, conn)
        monkeypatch.setattr(audit_integrity, "check_guard", meanwhile)
        during = await audit_integrity.verify(db)
        after = await audit_integrity.verify(db)
        return seen, during, after

    seen, during, after = run(monkeypatch, scenario)
    assert seen["isolation"] == "repeatable read" and seen["read_only"] == "on"
    assert seen["sealed"] >= 1 and seen["removed"] == 1  # both really happened while verification was reading
    # verification saw the trail as it was when it began: whole, with nothing half-applied
    assert during["status"] == "ok" and during["seals"] == 5 and during["missing_count"] == 0 and during["unrecorded_maintenance_count"] == 0
    assert after["status"] == "ok" and after["seals"] > 5  # and the next one sees what they did, also whole


def test_a_sealing_pass_that_rolls_back_leaves_no_memory_of_seals_that_never_were(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "a"})
        real = audit_integrity._checkpoint_mac

        def fail(_cp):
            raise ConnectionError("the server stopped before the commit")
        monkeypatch.setattr(audit_integrity, "_checkpoint_mac", fail)
        try:
            await audit_integrity.seal(db, LATER)
            failed = False
        except ConnectionError:
            failed = True
        remembered = audit_integrity._SEEN.get(db._schema)
        monkeypatch.setattr(audit_integrity, "_checkpoint_mac", real)
        result = await audit_integrity.verify(db)   # nothing was sealed: there is nothing to have been rolled back
        sealed = await audit_integrity.seal(db, LATER)
        return failed, remembered, result, sealed, audit_integrity._SEEN.get(db._schema)

    failed, remembered, result, sealed, after = run(monkeypatch, scenario)
    assert failed and remembered is None
    assert result["rolled_back"] is False and result["seals"] == 0
    assert sealed == 1 and after[0] == 1  # remembered only once the seal was committed


def test_the_sealer_does_not_build_on_a_chain_that_lost_what_it_saw_and_keeps_the_evidence(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        for i in range(3):
            await db.things.insert_one({"id": f"t{i}"})
        await audit_integrity.seal(db, LATER)
        known = audit_integrity._SEEN[db._schema]
        # the whole trail is replaced by one of the same length: every seal, and a checkpoint that matches them
        await _as_owner(db)
        await db.audit_seals.delete_many({})
        await db.audit_seal_checkpoint.delete_many({})
        await db.audit_events.update_many({}, {"$set": {"actor_name": "someone else"}})
        await _guard_back(db)
        audit_integrity._SEEN.pop(db._schema)       # as a fresh process would rebuild it
        await audit_integrity.seal(db, LATER + timedelta(hours=1))
        forged_head = audit_integrity._SEEN[db._schema]
        audit_integrity._SEEN[db._schema] = known   # but this server saw the real one
        await db.things.insert_one({"id": "later"})
        sealed = await audit_integrity.seal(db, LATER + timedelta(hours=2))
        state = audit_integrity.state()["sealing"]
        audit_integrity._remember(db, forged_head[0], forged_head[1])  # the same number, another chain: not overwritten
        kept = audit_integrity._SEEN[db._schema]
        return known, forged_head, sealed, state, kept, await audit_integrity.verify(db)

    known, forged_head, sealed, state, kept, result = run(monkeypatch, scenario)
    assert known[0] == forged_head[0] == 3 and known[1] != forged_head[1]
    assert sealed == 0 and state.startswith("stopped: seal 3 no longer has the chain value this server saw")
    assert kept == known                                   # the evidence is still the earlier value
    assert result["status"] == "failed" and result["rolled_back"]


def test_the_daily_line_puts_the_anchor_on_the_console_in_full(monkeypatch):
    import io
    import logging

    async def scenario(db, governance):
        from core import audit_integrity
        out = io.StringIO()
        handler = logging.StreamHandler(out)
        handler.addFilter(governance.ConsoleRedaction())   # the masking the hosting console's handler gets
        handler.setFormatter(logging.Formatter("%(levelname)s %(name)s %(message)s"))
        logger = logging.getLogger("audit.integrity")
        level = logger.level
        logger.addHandler(handler)
        logger.setLevel(logging.INFO)
        try:
            await db.things.insert_one({"id": "a"})
            await audit_integrity.seal(db, LATER)
            result = await audit_integrity.verify_and_say(db)
        finally:
            logger.removeHandler(handler)
            logger.setLevel(level)
        return result, out.getvalue()

    result, printed = run(monkeypatch, scenario)
    anchor = result["head"]["anchor"]
    line = next(x for x in printed.splitlines() if "Audit trail verified" in x)
    assert line.endswith(f"anchor={anchor}") and "[token]" not in line   # whole, as verify(anchor=...) needs it
    assert line.startswith("INFO audit.integrity Audit trail verified: 1 seals checked, signed with the seal key, sealed up to ")


def test_in_production_an_unsigned_trail_is_never_reported_as_verified(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        monkeypatch.delenv("AUDIT_SEAL_KEY")
        await db.things.insert_one({"id": "a"})
        await audit_integrity.seal(db, LATER)
        elsewhere = await audit_integrity.verify(db)
        monkeypatch.setenv("APP_ENV", "production")
        production = await audit_integrity.verify(db)
        state = audit_integrity.state()
        monkeypatch.setenv("AUDIT_GUARD_REQUIRED", "true")
        return elsewhere, production, state, audit_integrity.production_gaps()

    elsewhere, production, state, gaps_with_guard = run(monkeypatch, scenario)
    assert elsewhere["status"] == "ok" and elsewhere["production_ready"] is False   # fine for development, and said
    assert production["status"] == "incomplete" and production["ok"] is False
    assert any("not signed" in p for p in production["problems"])
    assert state["in_production"] and not state["production_ready"] and len(state["production_gaps"]) == 2
    assert [g.split(":")[0] for g in state["production_gaps"]] == [
        "AUDIT_SEAL_KEY is not set", "the application's database role owns the audit tables, so it could remove their append-only trigger (#325)"]
    # the owner chose to warn, not refuse to start (#325): AUDIT_GUARD_REQUIRED is not a gap either way
    assert gaps_with_guard == state["production_gaps"]


def test_sealing_says_when_entries_are_still_too_new_so_the_job_comes_back_for_them(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "a"})
        first = await audit_integrity.seal(db)                 # written a moment ago: too new to seal
        waiting = audit_integrity.STATE["waiting_to_age"]
        second = await audit_integrity.seal(db, LATER)
        return first, waiting, second, audit_integrity.STATE["waiting_to_age"]

    assert run(monkeypatch, scenario) == (0, 1, 1, 0)


# ----------------------------------------------------------------------------- third review of #303

async def _forge_maintenance(db, governance, reason="just tidying", victim_entity="t1"):
    """What someone with the database could do without the server's key: open the door by hand, delete an entry, and
    write an audit.maintenance event for that transaction signed with a plain digest (computable by anyone)."""
    import hashlib
    import json
    victim = await db.audit_events.find_one({"entity_id": victim_entity})
    pool = await db.client._pool.get()
    async with pool.acquire() as conn:
        async with conn.transaction():
            txid = str(await conn.fetchval("SELECT txid_current()"))
            await conn.execute("SELECT set_config('tradeapp.audit_maintenance', $1, true)", reason)
            await conn.execute(f"DELETE FROM {db.audit_events._tbl} WHERE doc->>'id' = $1", victim["id"])
    mac = hashlib.sha256(json.dumps(("maintenance", txid, reason), sort_keys=True, separators=(",", ":"), default=str).encode()).hexdigest()
    await governance.record("audit.maintenance", f"Audit trail maintenance: {reason}", entity_type="audit_events", db=db,
                            details={"txid": txid, "reason": reason, "kid": "", "mac": mac})
    return victim["id"], txid


def test_after_a_key_is_adopted_a_plain_maintenance_signature_no_longer_covers_a_change(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        monkeypatch.delenv("AUDIT_SEAL_KEY")
        for i in range(3):
            await db.things.insert_one({"id": f"t{i}"})
        await audit_integrity.remove_entries(db, {"entity_id": "t2"}, "retention: before the key")  # legitimate, plain
        await audit_integrity.seal(db, LATER)
        monkeypatch.setenv("AUDIT_SEAL_KEY", KEY)
        await db.things.insert_one({"id": "after"})
        await audit_integrity.seal(db, LATER + timedelta(minutes=1))      # the key is adopted: unkeyed_through > 0
        before_forgery = await audit_integrity.verify(db)
        victim, txid = await _forge_maintenance(db, governance)          # forged after adoption, plain-signed
        forged = await audit_integrity.verify(db)
        await audit_integrity.seal(db, LATER + timedelta(minutes=2))      # even once the forged event is sealed (keyed)
        sealed = await audit_integrity.verify(db)
        return before_forgery, txid, forged, sealed

    before_forgery, txid, forged, sealed = run(monkeypatch, scenario)
    # the legitimate pre-key maintenance is still accepted: it is in the authenticated history before the key
    assert before_forgery["status"] == "ok" and before_forgery["unrecorded_maintenance_count"] == 0
    for result in (forged, sealed):
        assert result["status"] == "failed"
        assert [r["txid"] for r in result["unrecorded_maintenance"]] == [txid]


def test_with_a_key_from_the_start_a_plain_maintenance_signature_is_never_accepted(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        for i in range(3):
            await db.things.insert_one({"id": f"t{i}"})
        await audit_integrity.seal(db, LATER)
        victim, txid = await _forge_maintenance(db, governance)
        return txid, await audit_integrity.verify(db)

    txid, result = run(monkeypatch, scenario)
    assert result["status"] == "failed" and [r["txid"] for r in result["unrecorded_maintenance"]] == [txid]


def test_a_change_let_through_under_a_different_reason_than_the_signed_one_is_found(monkeypatch):
    async def scenario(db, governance):
        import docstore
        from core import audit_integrity
        for i in range(3):
            await db.things.insert_one({"id": f"t{i}"})
        await audit_integrity.seal(db, LATER)
        victim = await db.audit_events.find_one({"entity_id": "t1"})
        async with audit_integrity.maintenance(db, "retention: expired entries"):
            conn = docstore._TX_CONN.get()
            # inside a real, signed maintenance block, the setting is changed before a different change is made
            await conn.execute("SELECT set_config('tradeapp.audit_maintenance', 'something else entirely', true)")
            await conn.execute(f"DELETE FROM {db.audit_events._tbl} WHERE doc->>'id' = $1", victim["id"])
        return await audit_integrity.verify(db)

    result = run(monkeypatch, scenario)
    assert result["status"] == "failed"
    assert [r["reason"] for r in result["unrecorded_maintenance"]] == ["something else entirely"]


def test_without_any_key_plain_maintenance_is_accepted_and_production_says_what_that_is_worth(monkeypatch):
    async def scenario(db, governance):
        from core import audit_integrity
        monkeypatch.delenv("AUDIT_SEAL_KEY")
        for i in range(3):
            await db.things.insert_one({"id": f"t{i}"})
        await audit_integrity.remove_entries(db, {"entity_id": "t2"}, "retention: no key")
        await audit_integrity.seal(db, LATER)
        return await audit_integrity.verify(db)

    result = run(monkeypatch, scenario)
    assert result["status"] == "ok" and result["unrecorded_maintenance_count"] == 0
    assert any("AUDIT_SEAL_KEY is not set" in g for g in result["production_gaps"])


def test_with_the_separate_owner_role_of_325_the_database_itself_refuses_a_change(monkeypatch):
    """The model #325 asks the deployment for, tried for real: the audit tables owned by another role, the
    application's role holding only INSERT and SELECT. Setting the maintenance setting then opens nothing: the
    database refuses the change before the trigger is reached. And the gaps check reports that role as closed."""
    import uuid as _uuid

    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "t1"})
        await audit_integrity.seal(db, LATER)
        role = f"tradeapp_rt_{_uuid.uuid4().hex[:8]}"
        tables = [db.audit_events._tbl, db.audit_seals._tbl]
        pool = await db.client._pool.get()
        async with pool.acquire() as admin:
            await admin.execute(f'CREATE ROLE "{role}" NOLOGIN')
            await admin.execute(f'GRANT USAGE ON SCHEMA "{db._schema}" TO "{role}"')
            for t in tables:
                await admin.execute(f'GRANT SELECT, INSERT ON {t} TO "{role}"')
            await admin.execute(f'GRANT USAGE ON ALL SEQUENCES IN SCHEMA "{db._schema}" TO "{role}"')
        refused, inserted, gaps, before = [], False, None, audit_integrity.STATE.get("app_role_can_change_rows")
        try:
            async with pool.acquire() as conn:
                await conn.execute(f'SET ROLE "{role}"')
                try:
                    for sql in (f"DELETE FROM {tables[0]}", f"UPDATE {tables[0]} SET raw = raw", f"TRUNCATE {tables[0]}"):
                        try:
                            async with conn.transaction():
                                await conn.execute("SELECT set_config('tradeapp.audit_maintenance', 'with the door open', true)")
                                await conn.execute(sql)
                            refused.append("allowed")
                        except Exception as e:
                            refused.append("permission denied" in str(e))
                    async with conn.transaction():  # the application can still add to the trail
                        await conn.execute(f"INSERT INTO {tables[0]} (_id, raw, doc) VALUES ('x', '{{}}', '{{}}'::jsonb)")
                        inserted = True
                        raise RuntimeError("roll back the test row")
                except RuntimeError:
                    pass
                await audit_integrity.check_guard(db, conn)
                gaps = audit_integrity.production_gaps()
                await conn.execute("RESET ROLE")
        finally:
            async with pool.acquire() as admin:
                await admin.execute(f'DROP OWNED BY "{role}"')
                await admin.execute(f'DROP ROLE "{role}"')
            await audit_integrity.check_guard(db)  # back to the test's own role
        return refused, inserted, gaps, before, audit_integrity.STATE.get("app_role_can_change_rows")

    refused, inserted, gaps, before, after = run(monkeypatch, scenario)
    assert refused == [True, True, True] and inserted
    assert not any("database role" in g for g in gaps)   # that gap is closed under this role
    assert any("#642" in g for g in gaps)  # this login lacks access to the checkpoint and maintenance record
    assert before is True and after is True              # the test's own (owner) role is reported as able to change rows


ID3 = 't3 "quoted" \\u0000 C:\\temp'  # an id with a quote, a backslash and the literal text backslash-u0000


def test_with_the_separate_owner_role_retention_and_redaction_go_only_through_the_narrow_functions(monkeypatch):
    """#325, owner's decision (5 December 2026): the app's role holds SELECT and INSERT, and EXECUTE on two functions
    owned by the owner role. Through them it can delete an entry and blank its personal fields, inside maintenance,
    with the seal marked and signed again; it can't change what happened, who did it or when, can't touch the record
    of maintenance, can't re-chain a seal, and can't use them outside maintenance."""
    import json as _json
    import uuid as _uuid

    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "t1", "tags": ["a"], "about": {"colour": "red"}})
        await db.things.insert_one({"id": "t2"})
        # #373 third review: an entry full of escapes must still be redacted and removed, and a NUL told from its text
        await db.things.insert_one({"id": ID3, "note": 'he said "hello" in C:\\temp\\new', "text": "\\u0000 is text",
                                    "nul": "a\x00b", "soh": "c\x01d", "tab": "x\ty", "accent": "caf\u00e9"})
        await audit_integrity.seal(db, LATER)
        entries = {e["entity_id"]: e for e in await db.audit_events.find({"entity_id": {"$in": ["t1", "t2", ID3]}}).to_list(None)}
        seals = {s["id"]: s for s in await db.audit_seals.find({}).to_list(None)}
        e1, e2, e3 = entries["t1"], entries["t2"], entries[ID3]
        schema = f'"{db._schema}"'
        role = f"tradeapp_rt_{_uuid.uuid4().hex[:8]}"
        pool = await db.client._pool.get()
        async with pool.acquire() as admin:
            await admin.execute(f'CREATE ROLE "{role}" NOLOGIN')
            await admin.execute(f'GRANT USAGE ON SCHEMA {schema} TO "{role}"')
            for t in (db.audit_events._tbl, db.audit_seals._tbl):
                await admin.execute(f'GRANT SELECT, INSERT ON {t} TO "{role}"')
            for sig in ("tradeapp_audit_remove(text[], text[])", "tradeapp_audit_redact(text, text, text)"):
                await admin.execute(f'GRANT EXECUTE ON FUNCTION {schema}.{sig} TO "{role}"')
        reason = "test of the functions"  # the maintenance reason the role sets; every mark must carry it
        removed_seal = audit_integrity._resigned(seals[e2["id"]], {"removed": {"at": LATER.isoformat(), "reason": reason}})
        doc1 = e1["document"]  # the inserted record as the entry keeps it
        redacted = {**e1, "document": {**doc1, "about": {"colour": "[REDACTED]"}}}  # blanked, as a redaction does
        missing = next(f for f in ("changes", "details", "summary") if f not in e1)  # a redactable field e1 never had

        def rewritten(entry, mark):
            return audit_integrity._resigned(seals[e1["id"]], {"digest": audit_integrity.digest(entry), "rewritten": mark})
        good_seal = rewritten(redacted, {"at": LATER.isoformat(), "reason": reason})
        rechained = audit_integrity._resigned(seals[e1["id"]], {"chain": "0" * 64, "rewritten": {"at": "x", "reason": "x"}})
        doc3 = e3["document"]
        redacted3 = {**e3, "document": {**doc3, "note": "[REDACTED]"}}
        seal3 = audit_integrity._resigned(seals[e3["id"]], {"digest": audit_integrity.digest(redacted3),
                                                            "rewritten": {"at": LATER.isoformat(), "reason": reason}})
        import docstore
        raw = docstore.values._dump

        async def attempt(conn, sql, *args, door=True):
            try:
                async with conn.transaction():
                    if door:
                        await conn.execute("SELECT set_config('tradeapp.audit_maintenance', $1, true)", reason)
                    await conn.fetchval(sql, *args)
                    return "done"
            except Exception as e:
                return "refused" if ("42501" in repr(getattr(e, "sqlstate", "")) or "permission denied" in str(e)
                                     or "never" in str(e) or "may only" in str(e) or "only inside" in str(e)
                                     or "may change only" in str(e) or "must be owner" in str(e)) else f"error: {e}"

        out = {}
        try:
            async with pool.acquire() as conn:
                await conn.execute(f'SET ROLE "{role}"')
                rm = f"SELECT {schema}.tradeapp_audit_remove($1::text[], $2::text[])"
                rd = f"SELECT {schema}.tradeapp_audit_redact($1, $2, $3)"
                out["plain delete"] = await attempt(conn, f"DELETE FROM {db.audit_events._tbl}")
                out["remove outside maintenance"] = await attempt(conn, rm, [e2["id"]], [removed_seal], door=False)
                out["redact who did it"] = await attempt(conn, rd, e1["id"], raw({**e1, "actor_id": "someone-else"}), good_seal)
                out["re-chain a seal"] = await attempt(conn, rd, e1["id"], raw(redacted), rechained)
                # #373 review: bypass attempts by a role that can set the door (the setting is not authorization)
                out["a NUL in what it was about"] = await attempt(
                    conn, rd, e1["id"], raw({**redacted, "collection": e1["collection"] + "\x00"}), good_seal)
                out["write a new value"] = await attempt(
                    conn, rd, e1["id"], raw({**e1, "document": {**doc1, "about": {"colour": "blue"}}}), good_seal)
                out["add details"] = await attempt(conn, rd, e1["id"], raw({**redacted, "details": {"note": "added"}}), good_seal)
                out["mark scrubbed with text"] = await attempt(conn, rd, e1["id"], raw({**redacted, "sec03_scrubbed": "yes"}), good_seal)
                out["seal marked with another reason"] = await attempt(
                    conn, rd, e1["id"], raw(redacted), rewritten(redacted, {"at": LATER.isoformat(), "reason": "another"}))
                out["seal mark with more in it"] = await attempt(
                    conn, rd, e1["id"], raw(redacted), rewritten(redacted, {"at": LATER.isoformat(), "reason": reason, "by": "x"}))
                out["seal marked a year ago"] = await attempt(
                    conn, rd, e1["id"], raw(redacted),
                    rewritten(redacted, {"at": (LATER - timedelta(days=365)).isoformat(), "reason": reason}))
                # #373 second review: no value may appear where there was none (fails closed on a missing old value),
                # and the only marker is [REDACTED]
                for label, value in (("a string", "x"), ("a number", 5), ("null", None), ("the marker", "[REDACTED]")):
                    out[f"nested key added as {label}"] = await attempt(
                        conn, rd, e1["id"], raw({**redacted, "document": {**doc1, "about": {**doc1["about"], "new": value}}}), good_seal)
                    out[f"array grown by {label}"] = await attempt(
                        conn, rd, e1["id"], raw({**redacted, "document": {**doc1, "tags": [*doc1["tags"], value]}}), good_seal)
                    out[f"missing field added as {label}"] = await attempt(
                        conn, rd, e1["id"], raw({**redacted, missing: value}), good_seal)
                out["another bracketed marker"] = await attempt(
                    conn, rd, e1["id"], raw({**redacted, "document": {**doc1, "about": {"colour": "[anything I like]"}}}), good_seal)
                # the app's role can't change the table, its triggers or the functions themselves
                for label, ddl in (
                        ("disable the trigger", f"ALTER TABLE {db.audit_events._tbl} DISABLE TRIGGER USER"),
                        ("drop the trigger", f"DROP TRIGGER tradeapp_audit_guard ON {db.audit_events._tbl}"),
                        ("alter the table", f"ALTER TABLE {db.audit_events._tbl} ADD COLUMN x text"),
                        ("replace a function", f"CREATE OR REPLACE FUNCTION {schema}.tradeapp_audit_redact(entry_id text, "
                                               "new_raw text, seal_raw text) RETURNS boolean LANGUAGE sql AS 'SELECT true'"),
                        ("add an overload", f"CREATE FUNCTION {schema}.tradeapp_audit_redact(entry_id text) RETURNS boolean "
                                            "LANGUAGE sql AS 'SELECT true'"),
                        ("change a function", f"ALTER FUNCTION {schema}.tradeapp_audit_redact(text, text, text) SECURITY INVOKER")):
                    out[label] = await attempt(conn, ddl, door=False)
                # escapes: a NUL swapped for its text, or the text for a NUL, is a change; quotes and backslashes are not
                out["a NUL put in place of its text in what it was about"] = await attempt(
                    conn, rd, e3["id"], raw({**redacted3, "entity_id": ID3.replace("\\u0000", "\x00")}), seal3)
                out["the text put in place of a NUL in a value"] = await attempt(
                    conn, rd, e3["id"], raw({**redacted3, "document": {**redacted3["document"], "nul": "a\\u0000b"}}), seal3)
                out["a NUL put in place of a U+0001 in a value"] = await attempt(
                    conn, rd, e3["id"], raw({**redacted3, "document": {**redacted3["document"], "soh": "c\x00d"}}), seal3)
                out["blank a value in an entry full of escapes"] = await attempt(conn, rd, e3["id"], raw(redacted3), seal3)
                out["blank a value"] = await attempt(conn, rd, e1["id"], raw(redacted), good_seal)
                out["remove an entry"] = await attempt(conn, rm, [e2["id"]], [removed_seal])
                await conn.execute("RESET ROLE")
                now3 = await db.audit_seals.find_one({"id": e3["id"]})  # its seal as the redaction above left it
                await conn.execute(f'SET ROLE "{role}"')
                out["remove an entry full of escapes"] = await attempt(
                    conn, rm, [e3["id"]], [audit_integrity._resigned(now3, {"removed": {"at": LATER.isoformat(), "reason": reason}})])
                await conn.execute("RESET ROLE")
        finally:
            async with pool.acquire() as admin:
                await admin.execute(f'DROP OWNED BY "{role}"')
                await admin.execute(f'DROP ROLE "{role}"')
        async with audit_integrity.maintenance(db, "trying to remove the record of maintenance"):
            m = await db.audit_events.find_one({"event": "audit.maintenance"})
            try:
                await docstore._TX_CONN.get().fetchval(rm, [m["id"]], [None])
                out["remove maintenance record"] = "done"
            except Exception as e:
                out["remove maintenance record"] = "refused" if "never removed" in str(e) else f"error: {e}"
        left = {e["entity_id"]: e for e in await db.audit_events.find({"entity_id": {"$in": ["t1", "t2", ID3]}}, {"_id": 0}).to_list(None)}
        return out, left, _json.loads(_json.dumps(await db.audit_seals.find_one({"id": e2["id"]}, {"_id": 0}), default=str))

    out, left, seal2 = run(monkeypatch, scenario)
    assert out == {"plain delete": "refused", "remove outside maintenance": "refused", "redact who did it": "refused",
                   "re-chain a seal": "refused", "a NUL in what it was about": "refused", "write a new value": "refused",
                   "add details": "refused", "mark scrubbed with text": "refused", "seal marked with another reason": "refused",
                   "seal mark with more in it": "refused", "seal marked a year ago": "refused",
                   **{f"{what} {label}": "refused" for what in ("nested key added as", "array grown by", "missing field added as")
                      for label in ("a string", "a number", "null", "the marker")},
                   "another bracketed marker": "refused",
                   **{label: "refused" for label in ("disable the trigger", "drop the trigger", "alter the table",
                                                     "replace a function", "add an overload", "change a function")},
                   "a NUL put in place of its text in what it was about": "refused",
                   "the text put in place of a NUL in a value": "refused", "a NUL put in place of a U+0001 in a value": "refused",
                   "blank a value in an entry full of escapes": "done", "remove an entry full of escapes": "done",
                   "blank a value": "done", "remove an entry": "done", "remove maintenance record": "refused"}
    assert list(left) == ["t1"] and left["t1"]["document"]["about"] == {"colour": "[REDACTED]"}
    assert left["t1"]["collection"] == "things" and left["t1"]["document"]["tags"] == ["a"]
    assert seal2["removed"]["reason"] == "test of the functions"


def test_the_functions_identity_owner_settings_and_callers_are_checked_and_put_back(monkeypatch):
    """#373 review: check_guard reads each function's exact arguments, owner, search_path, SECURITY DEFINER and who may
    call it, so a tampered function is reported; install_guard puts it back (overload dropped, grants revoked)."""
    import uuid as _uuid

    async def scenario(db, governance):
        from core import audit_integrity
        await db.things.insert_one({"id": "t1"})
        assert await audit_integrity.install_guard(db)
        before = await audit_integrity.check_guard(db)
        schema = f'"{db._schema}"'
        sig = f"{schema}.tradeapp_audit_redact(text, text, text)"
        role = f"tradeapp_rt_{_uuid.uuid4().hex[:8]}"
        tampers = {
            "search_path": f"ALTER FUNCTION {sig} SET search_path = public",
            "PUBLIC": f"GRANT EXECUTE ON FUNCTION {sig} TO PUBLIC",
            "not the expected one": f"ALTER FUNCTION {sig} SECURITY INVOKER",
            "functions are named": f"CREATE FUNCTION {schema}.tradeapp_audit_redact(entry_id text) RETURNS boolean "
                                   "LANGUAGE sql AS 'SELECT true'",
            "may call": f'GRANT EXECUTE ON FUNCTION {sig} TO "{role}"',
            "not by the audit table's owner": f'ALTER FUNCTION {sig} OWNER TO "{role}"',
        }
        seen = {}
        pool = await db.client._pool.get()
        async with pool.acquire() as admin:
            await admin.execute(f'CREATE ROLE "{role}" NOLOGIN')
        try:
            for label, sql in tampers.items():
                async with pool.acquire() as admin:
                    await admin.execute(sql)
                problems = await audit_integrity.check_guard(db)
                await audit_integrity.install_guard(db)
                seen[label] = (any(label in p for p in problems), await audit_integrity.check_guard(db))
        finally:
            async with pool.acquire() as admin:
                await admin.execute(f'DROP OWNED BY "{role}"')
                await admin.execute(f'DROP ROLE "{role}"')
        return before, seen

    before, seen = run(monkeypatch, scenario)
    assert before == []
    assert seen == {label: (True, []) for label in seen} and len(seen) == 6, seen


def test_a_redaction_only_removes_or_marks_values_never_writes_new_ones():
    from core.audit_integrity import _masked
    old = {"OwnerID": "8001015009087", "name": "Jane", "nested": {"a": 1, "b": [1, 2, 3]}, "keep": "x"}
    new = {"OwnerID": "[REDACTED]", "name": "J***", "nested": {"a": 1, "b": [1, 2], "c": "added"}, "keep": "x"}
    assert _masked(old, new) == {"OwnerID": "[REDACTED]", "name": "[REDACTED]", "nested": {"a": 1, "b": [1, 2]}, "keep": "x"}
    assert _masked("a long value", "a long… [12 characters]") == "[REDACTED]"   # cut short with a note: hidden whole
    assert _masked("Jane", "[token]") == "[REDACTED]"  # the one marker the trail accepts
    assert _masked(True, 1) == "[REDACTED]" and _masked("x", None) is None and _masked([1], [1, 2]) == "[REDACTED]"


def test_the_functions_read_stored_text_losslessly_keeping_every_escape_and_telling_a_nul_from_its_text(monkeypatch):
    """#373 third review. The functions compare entries as the app reads them. Ordinary escapes (quotes, backslashes,
    \\uXXXX, tabs) must stay valid; a real NUL, the literal text backslash-u0000 and a real U+0001 must stay distinct;
    and two texts must compare equal exactly when the app would read the same value from them."""
    import json as _json
    from core import audit_integrity

    def coded(v):  # what _parsed should produce: U+0001 doubled, then NUL as U+0001 "0"
        if isinstance(v, str):
            return v.replace("\x01", "\x01\x01").replace("\x00", "\x010")
        if isinstance(v, list):
            return [coded(x) for x in v]
        if isinstance(v, dict):
            return {coded(k): coded(x) for k, x in v.items()}
        return v

    values = ['he said "hello"', "C:\\temp\\new", "\\u0000", "\\\\u0000", "a\x00b", "\\\x00", "\x01", "\x01\x00",
              "\x010", "\x00\x01", "caf\u00e9 \U0001f697", "tab\there\nnewline", "\\\"", "", "\\u0001", "0\x00"]
    docs = [{"v": v} for v in values] + [{"k\x00": 1}, {"k\\u0000": 1}, {"nested": [{"q": '"\\\x00'}]}]

    async def scenario(db, governance):
        pool = await db.client._pool.get()
        out = []
        async with pool.acquire() as c:
            for d in docs:
                for text in (_json.dumps(d), _json.dumps(d, ensure_ascii=False).replace("\x01", "\\u0001")):
                    got = await c.fetchval(f"SELECT ({audit_integrity._parsed('$1::text')})::text", text)
                    out.append((d, _json.loads(got)))
        return out

    seen = run(monkeypatch, scenario)
    assert len(seen) == 2 * len(docs)
    for d, got in seen:
        assert got == coded(d), (d, got)            # valid, and exactly the app's value, coded
    codes = {_json.dumps(got, sort_keys=True) for _, got in seen}
    assert len(codes) == len(docs)                   # one-to-one: distinct values never compare equal
