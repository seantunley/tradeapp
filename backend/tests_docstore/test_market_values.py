"""Market values: a lookup started recently (on any server) isn't started again, an orphaned one is, and a
vehicle Kredo can't identify isn't retried automatically."""
import asyncio
import os
from datetime import datetime, timedelta, timezone


def test_market_value_lookup_reuse_and_backoff(monkeypatch):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")
    import server  # noqa: F401
    from routes import kredo

    started = []

    class FakeColl:
        async def update_one(self, *a, **k):
            return None

    class FakeDb:
        submissions = FakeColl()

    async def fake_fetch(sub_id):
        started.append(sub_id)
        return {"status": "ok"}

    monkeypatch.setattr(kredo, "db", FakeDb())
    monkeypatch.setattr(kredo, "_run_market_values_fetch", fake_fetch)
    ago = lambda s: (datetime.now(timezone.utc) - timedelta(seconds=s)).isoformat()  # noqa: E731

    async def scenario():
        recent = await kredo._ensure_market_values({"id": "a", "market_values": {"status": "loading", "fetched_at": ago(30)}})
        await kredo._ensure_market_values({"id": "b", "market_values": {"status": "loading", "fetched_at": ago(300)}})
        stuck = await kredo._ensure_market_values({"id": "c", "market_values": {"status": "error", "unresolvable": True, "fetched_at": ago(3600)}})
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        return recent, stuck

    recent, stuck = asyncio.run(scenario())
    assert recent["status"] == "loading"           # started elsewhere 30 s ago: not started again
    assert stuck.get("unresolvable") is True        # unidentifiable vehicle: no automatic retry
    assert started == ["b"]                          # only the orphaned lookup was restarted
