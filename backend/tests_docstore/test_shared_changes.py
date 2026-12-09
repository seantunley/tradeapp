"""Two independent replica objects use one isolated database, with no external services."""
import asyncio

import docstore
from core import durable_changes as durable, shared_changes as shared
from tests_docstore.test_governance import pytestmark, run  # noqa: F401


def test_cross_replica_commits_revocation_and_rollback(monkeypatch):
    monkeypatch.setenv("DURABLE_CHANGE_ENABLED", "true")
    monkeypatch.setenv("DURABLE_CHANGE_TRANSPORT_ENABLED", "true")
    monkeypatch.setenv("APP_ECONOMY_MODE", "false")

    async def scenario(db, governance):
        a, b = shared.Replica(), shared.Replica()
        user = {"id": "a", "role": "dealer", "dealership_id": "DA"}
        claims = {"sub": "a"}
        fence = await a.before_auth(db, claims)
        a.remember("session", None, user, fence)
        b.remember("session", None, user, fence)
        start, other = await asyncio.gather(a.version(db, "session", None, claims),
                                             b.version(db, "session", None, claims))
        assert start and start == other
        assert await b.version(db, "other-token", None, claims) is None
        assert await b.version(db, "session", "DB", claims) is None
        await db.submissions.insert_one({"id": "other", "dealership_id": "DB", "status": "declined"})
        assert await b.version(db, "session", None, claims) == start
        try:
            async with docstore.transaction(db):
                await db.submissions.insert_one({"id": "rollback", "dealership_id": "DA"})
                raise RuntimeError("rollback")
        except RuntimeError:
            pass
        assert await b.version(db, "session", None, claims) == start
        pending = asyncio.create_task(b.wait(db, "session", None, claims, start, timeout=3))
        await db.submissions.insert_one({"id": "mine", "dealership_id": "DA"})
        end = await pending
        assert end and end != start
        assert await a.version(db, "session", None, claims) == end
        await db.users.insert_one({"id": "a", "active": False})
        assert await b.version(db, "session", None, claims) is None
        assert await a.version(db, "session", None, claims) is None
        assert not b.waiting
        monkeypatch.setenv("APP_ECONOMY_MODE", "true")
        assert not shared.enabled()

    run(monkeypatch, scenario)


def test_batch_coalesces_and_fails_closed(monkeypatch):
    monkeypatch.setenv("DURABLE_CHANGE_ENABLED", "true")
    async def scenario(db, governance):
        replica = shared.Replica()
        claims = {"sub": "a"}
        profile = {"id": "a", "role": "dealer", "dealership_id": "DA"}
        fence = await replica.before_auth(db, claims)
        for i in range(10):
            replica.remember(str(i), None, profile, fence)
        versions = await asyncio.gather(*(replica.version(db, str(i), None, claims) for i in range(10)))
        assert versions[0] and len(set(versions)) == 1
        assert replica.health["batches"] == 1
        async def failed(*args):
            raise RuntimeError("offline")
        monkeypatch.setattr(durable, "read_versions", failed)
        assert await replica.version(db, "0", None, claims) is None
        assert replica.health["failed"] == 1
    run(monkeypatch, scenario)
