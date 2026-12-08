"""Paid supplier calls a car page makes by itself (#553, #551). The supplier is a fake that counts its calls: no live
or paid call is made.

TransUnion (a paid lookup per call): an answer without a price ("not in the catalogue") is stored and opening the car
again doesn't pay for it again; two opens at once pay once; a retry can't pay twice (after an answer it gets that
answer, after a failure it waits for the back-off). Market values: the "Fetching" card's poll reads only the market
values, never the whole record, and never calls the supplier."""
import asyncio
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)

RECENT = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
VIN = "WVWZZZ1KZAW000001"
MSG039 = {"code": 0, "data": {"VehicleValueInfo": [], "VehicleCodeAndDescptionInfo": {"VehicleCodeAndDescription": {
    "ResultCode": "MSG039", "ResultCodeDescription": "No vehicle code linked to the input provided"}}}}
PRICED = {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
    "TradePrice": "250000", "RetailPrice": "290000", "VehicleCode": "12345678", "ResultCode": "MSG000"}}}}


def ago(**kw):
    return (datetime.now(timezone.utc) - timedelta(**kw)).isoformat()


def supplier(monkeypatch, replies, delay=0.0):
    """The TransUnion lookup, faked: each call takes the next reply (the last one repeats); an exception is raised."""
    from routes import market_values
    calls = []

    class Supplier:
        async def tu_values(self, **kw):
            calls.append(kw["vin_number"])
            await asyncio.sleep(delay)
            reply = replies.pop(0) if len(replies) > 1 else replies[0]
            if isinstance(reply, Exception):
                raise reply
            return reply

    monkeypatch.setattr(market_values, "get_kredo_client", Supplier)
    return calls


async def car(db, sub_id, **extra):
    await db.submissions.insert_one({"id": sub_id, "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
                                     "vin": VIN, "make_name": "VW", "license_plate": "CA123456", "mileage": 1000,
                                     "year": 2020, "created_at": RECENT, **extra})


def lookup(api, tokens, sub_id):
    return lambda **kw: api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={"submission_id": sub_id, **kw})


def test_an_unpriceable_car_is_not_looked_up_again_on_the_next_open(monkeypatch):
    calls = supplier(monkeypatch, [MSG039])

    async def scenario(api, tokens, db):
        await car(db, "tu1")
        tu = lookup(api, tokens, "tu1")
        first = (await tu(auto=True)).json()
        again = (await tu(auto=True)).json()        # opened again at once
        refresh = (await tu()).json()               # a Refresh within 10 minutes: the same answer
        stored = await db.submissions.find_one({"id": "tu1"})
        await db.submissions.update_one({"id": "tu1"}, {"$set": {"tu_values_last_attempt_at": ago(days=3)}})
        later_open = (await tu(auto=True)).json()   # opened days later: still the stored answer
        n_before_refresh = len(calls)
        later_refresh = (await tu()).status_code    # the dealer's Refresh after 10 minutes does ask again
        return first, again, refresh, stored, later_open, n_before_refresh, later_refresh

    first, again, refresh, stored, later_open, n_before_refresh, later_refresh = run(monkeypatch, scenario)
    assert first["result_code"] == "MSG039" and first["trade"] is None and not first.get("reused")
    assert stored["tu_values_result_code"] == "MSG039" and stored["tu_values_last_attempt_at"]
    assert "tu_values_claim" not in stored  # the claim is let go
    for reply in (again, refresh, later_open):
        assert reply["reused"] is True and reply["result_code"] == "MSG039" and reply["trade"] is None
    assert n_before_refresh == 1                   # one paid lookup for three opens and a Refresh
    assert later_refresh == 200 and calls == [VIN, VIN]


def test_two_opens_at_once_make_one_supplier_call(monkeypatch):
    calls = supplier(monkeypatch, [PRICED], delay=1.5)

    async def scenario(api, tokens, db):
        await car(db, "tu2")
        await car(db, "tu3")
        opens = await asyncio.gather(lookup(api, tokens, "tu2")(auto=True), lookup(api, tokens, "tu2")(auto=True))
        taps = await asyncio.gather(lookup(api, tokens, "tu3")(), lookup(api, tokens, "tu3")())  # two Refresh taps
        return [r.status_code for r in opens + taps], [r.json()["trade"] for r in opens + taps]

    codes, trades = run(monkeypatch, scenario)
    assert codes == [200] * 4 and trades == [250000.0] * 4
    assert calls == [VIN, VIN]  # one per car


def test_a_retry_cannot_pay_twice(monkeypatch):
    from services.kredo_client import KredoAPIError
    down = KredoAPIError("down", upstream_status=503)
    calls = supplier(monkeypatch, [PRICED])

    async def scenario(api, tokens, db):
        r = {}
        # The reply was lost on the way (the edge's 502) and the request is sent again: the answer, not a new lookup.
        await car(db, "ok")
        tu = lookup(api, tokens, "ok")
        r["answered"] = [(await tu(auto=True)).json()["trade"], (await tu(auto=True)).json()["reused"],
                         (await tu()).json()["reused"], len(calls)]

        # The lookup failed: sending it again at once doesn't call; after the back-off it does.
        paid = supplier(monkeypatch, [down, down, PRICED])
        await car(db, "flaky")
        tu = lookup(api, tokens, "flaky")
        r["failed"] = (await tu(auto=True)).status_code
        r["retry at once"] = ((await tu(auto=True)).status_code, len(paid))
        await db.submissions.update_one({"id": "flaky"}, {"$set": {"tu_values_failure.at": ago(minutes=6)}})
        r["after 5 min"] = ((await tu(auto=True)).status_code, len(paid))   # 2nd failure: now waits 1 h
        r["failure"] = (await db.submissions.find_one({"id": "flaky"}))["tu_values_failure"]["count"]
        await db.submissions.update_one({"id": "flaky"}, {"$set": {"tu_values_failure.at": ago(minutes=30)}})
        r["30 min later"] = ((await tu(auto=True)).status_code, len(paid))
        r["refresh"] = ((await tu()).status_code, len(paid))                # the dealer's tap does ask
        r["after"] = await db.submissions.find_one({"id": "flaky"})
        return r

    r = run(monkeypatch, scenario)
    assert r["answered"] == [250000.0, True, True, 1]
    assert r["failed"] == 502
    assert r["retry at once"] == (502, 1)
    assert r["after 5 min"] == (502, 2) and r["failure"] == 2
    assert r["30 min later"] == (502, 2)
    assert r["refresh"] == (200, 3)
    assert "tu_values_failure" not in r["after"] and r["after"]["tu_values_trade"] == 250000.0


def test_the_fetching_poll_reads_only_the_market_values(monkeypatch):
    from routes import kredo

    def never():
        raise AssertionError("the poll never calls the supplier")

    monkeypatch.setattr(kredo, "get_kredo_client", never)
    loading = {"status": "loading", "fetched_at": datetime.now(timezone.utc).isoformat()}

    async def scenario(api, tokens, db):
        await car(db, "mv1", market_values=loading, photos={"front": "data:image/jpeg;base64," + "A" * 400_000})
        small = await api.get("/api/submissions/mv1/market-values", headers=auth(tokens["a"]))
        full = await api.get("/api/submissions/mv1", headers=auth(tokens["a"]))
        other = await api.get("/api/submissions/mv1/market-values", headers=auth(tokens["b"]))
        return small, full, other

    small, full, other = run(monkeypatch, scenario)
    assert small.status_code == 200 and small.json() == {"market_values": loading}
    assert len(small.content) < 200 and len(full.content) > 400_000
    assert other.status_code == 403
