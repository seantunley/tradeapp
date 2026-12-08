"""Market values: a lookup started recently (on any server) isn't started again, an orphaned one is, a vehicle Kredo
can't identify isn't retried automatically, and opening a car after a failed lookup re-calls Kredo (paid) only after
a wait that grows with each failure in a row (#551). The supplier is a fake: no live or paid call is made."""
import asyncio
import os
from datetime import datetime, timedelta, timezone


def _app(monkeypatch, subs=None):
    os.environ.setdefault("JWT_SECRET", "test-only")
    os.environ.setdefault("ADMIN_PASSWORD", "test-only")
    os.environ.setdefault("DB_NAME", "unused")
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")
    import server  # noqa: F401
    from routes import kredo

    written = []

    class Done:
        matched_count = 1

    class FakeSubs:
        async def update_one(self, flt, update):
            written.append({**update["$set"], "_filter": flt})
            return Done()

        async def find_one(self, flt, *a, **k):
            return (subs or {}).get(flt["id"])

    class FakeSpecs:
        async def find_one(self, *a, **k):
            return None

    class FakeDb:
        submissions = FakeSubs()
        vehicle_specs = FakeSpecs()

    monkeypatch.setattr(kredo, "db", FakeDb())
    return kredo, written


def ago(s):
    return (datetime.now(timezone.utc) - timedelta(seconds=s)).isoformat()


def test_market_value_lookup_reuse_and_backoff(monkeypatch):
    kredo, _ = _app(monkeypatch)
    started = []

    async def fake_fetch(sub_id, failures=0, claimed_at=None):
        started.append(sub_id)
        return {"status": "ok"}

    monkeypatch.setattr(kredo, "_run_market_values_fetch", fake_fetch)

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


def test_a_failed_market_value_lookup_is_not_re_called_on_open_within_its_back_off(monkeypatch):
    kredo, written = _app(monkeypatch)
    started = []

    async def fake_fetch(sub_id, failures=0, claimed_at=None):
        started.append((sub_id, failures))
        return {"status": "ok"}

    monkeypatch.setattr(kredo, "_run_market_values_fetch", fake_fetch)
    error = lambda age, n=None: {"status": "error", "fetched_at": ago(age), **({"failures": n} if n else {})}  # noqa: E731
    cars = {
        "fresh-fail": error(60, 1),        # failed a minute ago: waits 5 min
        "old-style": error(120),           # failed before the count was kept: counts as one failure
        "one-due": error(400, 1),          # 5 min passed: tried again
        "two-wait": error(1800, 2),        # second failure 30 min ago: waits 1 h
        "two-due": error(4000, 2),         # 1 h passed: tried again
        "three-wait": error(7200, 3),      # third failure 2 h ago: waits 24 h
        "four-cap": error(30 * 86400, 4),  # four in a row: only the dealer's Refresh tries again
    }

    async def scenario():
        out = {k: await kredo._ensure_market_values({"id": k, "market_values": mv}) for k, mv in cars.items()}
        await asyncio.sleep(0)
        return out

    out = asyncio.run(scenario())
    assert sorted(started) == [("one-due", 1), ("two-due", 2)]  # each fetch is told how many failed before it
    assert all(out[k]["status"] == "error" for k in ("fresh-fail", "old-style", "two-wait", "three-wait", "four-cap"))
    # the claim keeps the count, so the next failure waits longer
    assert [w["market_values"].get("failures") for w in written] == [1, 2]


def test_the_second_guide_never_writes_the_transunion_fields(monkeypatch):
    """#652: a successful fetch writes market_values only; the car's TransUnion trade and retail stay TransUnion's."""
    kredo, written = _app(monkeypatch, {"s": {"id": "s", "mileage": 1000, "make_name": "VW"}})

    async def identifiers(sub):
        return "VW", "Polo", "2020", "1.0 TSI"

    class Up:
        async def value(self, **kw):
            return {"data": {"truetrade_adjustedTradePrice": "292093", "truetrade_retailPrice": "339427"}}

    monkeypatch.setattr(kredo, "_resolve_kredo_identifiers", identifiers)
    monkeypatch.setattr(kredo, "get_kredo_client", Up)
    mv = asyncio.run(kredo._run_market_values_fetch("s", 0, "claim-time"))
    assert mv["status"] == "ok" and mv["trade_price_zar"] == 292093
    assert set(written[-1]) == {"market_values", "_filter"}  # no tu_values_* at all


def test_each_failure_in_a_row_is_counted(monkeypatch):
    # The car as #555 reads it for the fetch (no market_values): the count comes from the claim, not the record.
    kredo, written = _app(monkeypatch, {"s": {"id": "s", "mileage": 1000, "make_name": "VW"}})

    async def identifiers(sub):
        return "VW", "Polo", "2020", "1.0 TSI"

    class Down:
        async def value(self, **kw):
            raise kredo.KredoAPIError("down", upstream_status=503)

    monkeypatch.setattr(kredo, "_resolve_kredo_identifiers", identifiers)
    monkeypatch.setattr(kredo, "get_kredo_client", Down)
    mv = asyncio.run(kredo._run_market_values_fetch("s", 2, "claim-time"))
    assert mv["status"] == "error" and mv["failures"] == 3
    assert "Kredo" not in mv["error"]  # dealers see it: no supplier name
    assert written[-1]["market_values"]["failures"] == 3
    # written only while its own placeholder is the one on record
    assert written[-1]["_filter"] == {"id": "s", "market_values.fetched_at": "claim-time"}
