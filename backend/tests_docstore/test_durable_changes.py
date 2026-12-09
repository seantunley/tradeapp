"""Transactional hint tests; isolated database, no live transport or real customer data."""
import docstore
from core import durable_changes as durable
from tests_docstore.test_governance import pytestmark, run  # noqa: F401


def test_scoped_versions_commit_with_writes_and_not_rollbacks(monkeypatch):
    monkeypatch.setenv("DURABLE_CHANGE_ENABLED", "true")

    async def scenario(db, governance):
        a = set(durable.scope_keys("d:DA"))
        b = set(durable.scope_keys("d:DB"))
        admin = set(durable.scope_keys("all"))
        keys = a | b | admin
        before = await durable.read_versions(db, keys)
        await db.submissions.insert_one({"id": "car", "dealership_id": "DA", "status": "declined"})
        after = await durable.read_versions(db, keys)
        assert a & after.keys() and admin & after.keys() and not b & after.keys()
        assert after != before
        try:
            async with docstore.transaction(db):
                await db.submissions.update_one({"id": "car"}, {"$set": {"status": "pending"}})
                raise RuntimeError("rollback")
        except RuntimeError:
            pass
        assert await durable.read_versions(db, keys) == after
        # Nested savepoint rollback must not leave a hint either.
        async with docstore.transaction(db):
            try:
                async with docstore.transaction(db):
                    await db.submissions.update_one({"id": "car"}, {"$set": {"status": "pending"}})
                    raise RuntimeError("savepoint")
            except RuntimeError:
                pass
        assert await durable.read_versions(db, keys) == after
        await db.users.insert_one({"id": "agent", "dealership_id": "DB"})
        await db.cover_offers.insert_one({"id": "offer", "submission_id": "car", "agent_user_id": "agent", "agent_dealership_id": "DB"})
        final = await durable.read_versions(db, keys)
        assert {k: final.get(k) for k in a} != {k: after.get(k) for k in a}
        assert b & final.keys()

    run(monkeypatch, scenario)


def test_user_and_group_fences_are_durable_and_scope_specific(monkeypatch):
    monkeypatch.setenv("DURABLE_CHANGE_ENABLED", "true")

    async def scenario(db, governance):
        await db.users.insert_many([{"id": "a"}, {"id": "b"}])
        a, b = await durable.profile_fence(db, "a"), await durable.profile_fence(db, "b")
        await db.users.update_one({"id": "a"}, {"$set": {"active": False}})
        assert await durable.profile_fence(db, "a") != a
        assert await durable.profile_fence(db, "b") == b
        await db.dealer_groups.insert_one({"id": "g", "dealership_ids": ["DA"]})
        assert (await durable.profile_fence(db, "b"))[0] != b[0]

    run(monkeypatch, scenario)
