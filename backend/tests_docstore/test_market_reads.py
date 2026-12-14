"""Shared work never replaces access checks or stores a completed catalogue response (#982)."""
import asyncio
from types import SimpleNamespace

from fastapi import HTTPException


def test_one_live_read_per_identity_and_scope_even_if_the_first_waiter_leaves(monkeypatch):
    from routes import live_listings as route

    async def scenario():
        started = asyncio.Event()
        release = asyncio.Event()
        seen = []

        class Specs:
            def find(self, query, projection):
                seen.append(query)
                assert projection == {"_id": 0, "drive": 1}
                return self

            async def to_list(self, limit):
                assert limit is None
                started.set()
                await release.wait()
                return [{"drive": "FR"}]

        monkeypatch.setattr(route, "db", SimpleNamespace(vehicle_specs=Specs()))

        def read(user="a", mm="one"):
            return asyncio.create_task(route._catalogue_drive({"mm_code": mm}, scope=(user, "dealer", "car")))

        first = read()
        await asyncio.wait_for(started.wait(), 2)
        other, second, third = read(), read("b"), read(mm="two")
        await asyncio.sleep(0)
        first.cancel()
        assert isinstance((await asyncio.gather(first, return_exceptions=True))[0], asyncio.CancelledError)
        release.set()
        assert await asyncio.gather(other, second, third) == ["4x4"] * 3
        assert len(seen) == 3
        assert await read() == "4x4" and len(seen) == 4  # no completed entry
        assert not route._drives and not route._waiting
        release.clear()
        started.clear()
        last = read()
        await asyncio.wait_for(started.wait(), 2)
        last.cancel()
        await asyncio.gather(last, return_exceptions=True)
        assert not route._drives and not route._waiting

    asyncio.run(scenario())


def test_catalogue_failure_and_ambiguous_drive_are_not_kept(monkeypatch):
    from routes import live_listings as route
    from core.ops_telemetry import Meter

    class Specs:
        outcomes = [None, [{"drive": "FR"}, {}], [{"drive": "R"}]]

        def find(self, query, projection):
            return self

        async def to_list(self, limit):
            value = self.outcomes.pop(0)
            if value is None:
                raise RuntimeError("synthetic failure")
            return value

    monkeypatch.setattr(route, "db", SimpleNamespace(vehicle_specs=Specs()))
    monkeypatch.setattr(route.live_listings, "stages", Meter())

    async def scenario():
        sub = {"make_name": "Synthetic", "model_name": "Model", "derivative_name": "Derivative"}
        assert [await route._catalogue_drive(sub) for _ in range(3)] == [None, None, "4x2"]
        rows = {r["key"]: r for r in route.live_listings.stages.summary(15)}
        assert set(rows) == {"catalogue_wait", "catalogue_read"}
        assert rows["catalogue_read"]["requests"] == 3 and rows["catalogue_read"]["failures"] == 1
        assert "Synthetic" not in str(rows)

    asyncio.run(scenario())


def test_disabled_link_and_denied_requests_never_lookup_drive(monkeypatch):
    from routes import live_listings as route

    calls = []

    async def find_one(*args):
        return {"mm_code": "synthetic"}

    async def allowed(sub, current):
        calls.append(current["id"])
        return current["id"] == "allowed"

    async def unexpected(*args, **kwargs):
        raise AssertionError("no drive needed")

    monkeypatch.setattr(route, "db", SimpleNamespace(submissions=SimpleNamespace(find_one=find_one)))
    monkeypatch.setattr(route, "_can_access_submission", allowed)
    monkeypatch.setattr(route.market_listings, "storing", lambda: False)
    monkeypatch.setattr(route, "_catalogue_drive", unexpected)
    monkeypatch.setattr(route.live_listings, "enabled", lambda: False)
    monkeypatch.setattr(route.live_listings, "LINK_ONLY", {"carscoza"})

    async def request(source, uid):
        return await route.get_live_listings(source, "Toyota", "Corolla", 2020, None, "", "", "", "",
                                             "car", {"id": uid})

    async def scenario():
        assert (await request("carscoza", "allowed"))["status"] == "link"
        assert (await request("autotrader", "allowed"))["status"] == "disabled"
        try:
            await request("carscoza", "denied")
        except HTTPException as err:
            assert err.status_code == 403
        else:
            raise AssertionError("authorization was skipped")
        assert calls == ["allowed", "allowed", "denied"]

    asyncio.run(scenario())


def test_market_measurements_are_opt_in_and_operator_only():
    from fastapi import Response
    from routes import operations_insights

    async def scenario():
        operator = {"security_operator": True}
        read = operations_insights.endpoints
        assert "market_timings" not in await read(Response(), 5, None, operator)
        assert "market_timings" not in await read(Response(), 5, None, {}, market_timings=True)
        response = Response()
        result = await read(response, 5, None, operator, market_timings=True)
        assert isinstance(result["market_timings"], list) and result["minutes"] == 5
        assert "no-store" in response.headers["Cache-Control"]

    asyncio.run(scenario())
