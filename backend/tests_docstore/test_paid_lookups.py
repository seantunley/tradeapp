"""Paid supplier calls a car page makes by itself (#553, #551). The supplier is a fake that counts its calls: no live
or paid call is made.

TransUnion (a paid lookup per call): an answer without a price ("not in the catalogue") is stored and opening the car
again doesn't pay for it again; two opens at once pay once; a lookup that finishes (or fails) between another
request's read and its claim isn't paid for again; a retry can't pay twice (after an answer it gets that answer, after
a failure it waits for the back-off); an answer is reused only for the same inputs, so an edited plate is looked up
once and two lookups for different inputs each get their own. Market values: the "Fetching" card's poll reads only
the market values, never the whole record, and never calls the supplier."""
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


def supplier(monkeypatch, replies, delay=0.0, plates=None):
    """The TransUnion lookup, faked: each call takes the next reply (the last one repeats); an exception is raised."""
    from routes import market_values
    calls = []

    class Supplier:
        async def tu_values(self, **kw):
            calls.append(kw["vin_number"])
            if plates is not None:
                plates.append(kw["reg_number"])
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


def test_direct_guide_reuses_definite_misses_but_retries_failures(monkeypatch):
    from collections import defaultdict, deque
    from services import tu_valuation

    monkeypatch.setattr(tu_valuation, "_lookups", defaultdict(deque))
    no_values = {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
        "VehicleCode": "12345678", "ResultCode": "MSG000", "TradePrice": "0", "RetailPrice": "0"}}}}
    calls = supplier(monkeypatch, [MSG039, no_values, RuntimeError("offline"), PRICED])

    async def scenario(api, tokens, db):
        async def direct(plate):
            return await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={"vin": VIN, "reg": plate})

        for expected, plate, code in [(1, "CA123456", "MSG039"), (2, "CA123457", "MSG000")]:
            first = (await direct(plate)).json()
            repeat = (await direct(plate)).json()
            assert first["trade"] is None and first["result_code"] == code
            assert repeat["reused"] and repeat["quote_id"] == first["quote_id"]
            assert repeat["result_code"] == code and repeat["trade"] is None
            assert len(calls) == expected
        assert (await direct("CA123458")).status_code >= 500
        assert (await direct("CA123458")).json()["trade"] == 250000
        assert len(calls) == 4

    run(monkeypatch, scenario)


def vehicle_value(**prices):
    return {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
        "VehicleCode": "22048150", "ResultCode": [], "NewListPrice": "416900", **prices}}}}


ESTIMATED = dict(EstimatedTradePrice="220200", EstimatedRetailPrice="255300",
                 AdjustedEstimatedTradePrice="242220", AdjustedEstimatedRetailPrice="280830")


def test_transunions_estimated_prices_count_when_its_normal_ones_are_zero(monkeypatch):
    """#1013: the 2022 EcoSport. Both lookups (before submitting, and the car page) read them, unadjusted."""
    calls = supplier(monkeypatch, [vehicle_value(TradePrice="0", RetailPrice="0", **ESTIMATED)])

    async def scenario(api, tokens, db):
        quote = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]),
                                json={"vin": VIN, "reg": "CA123456"})).json()
        logged = await db.tu_lookup_log.find_one({"id": quote["quote_id"]})
        await car(db, "ecosport", market_values={"status": "ok", "trade_price_zar": 284318})
        await lookup(api, tokens, "ecosport")(auto=True)
        again = (await lookup(api, tokens, "ecosport")(auto=True)).json()
        return quote, logged, again, await db.submissions.find_one({"id": "ecosport"})

    quote, logged, again, sub = run(monkeypatch, scenario)
    for reply in (quote, logged, again):
        assert (reply["trade"], reply["retail"], reply["list_price"]) == (220200, 255300, 416900)
    assert (sub["tu_values_trade"], sub["tu_values_retail"]) == (220200, 255300)
    assert logged["estimated"] is sub["tu_values_attempt"]["estimated"] is sub["tu_values_estimated"] is True
    assert len(calls) == 2 and again["reused"]


def test_the_estimated_mark_stays_with_the_figures_it_describes(monkeypatch):
    """#1016 review: from the accepted quote to the car, kept through an answer without a price, reset by a normal one."""
    from test_lifecycle import CAR
    calls = supplier(monkeypatch, [vehicle_value(TradePrice="0", RetailPrice="0", **ESTIMATED), MSG039, PRICED])

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        await db.users.update_one({"id": "ua"}, {"$set": {
            "dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
            "company_info": {"company_name": "A Motors"}}})
        quote = (await api.post("/api/kredo/tu-values", headers=a, json={
            "vin": VIN, "reg": "CA123456", "mileage": 50000, "manufacture_year": 2020})).json()
        sent = await api.post("/api/submissions", headers=a, json={
            **CAR, "vin": VIN, "license_number": "CA 123456", "tu_quote_id": quote["quote_id"]})
        assert sent.status_code == 200, sent.text
        sid = sent.json()["id"]

        async def saved():
            s = await db.submissions.find_one({"id": sid})
            return s["tu_values_trade"], s["tu_values_retail"], s["tu_values_estimated"]
        seen = [await saved()]
        for _ in range(2):
            assert (await lookup(api, tokens, sid)()).status_code == 200
            seen.append(await saved())
            await db.submissions.update_one({"id": sid}, {"$set": {"tu_values_attempt.at": ago(days=1)}})
        return seen

    accepted, after_no_price, after_normal = run(monkeypatch, scenario)
    assert accepted == after_no_price == (220200, 255300, True)
    assert after_normal == (250000, 290000, False)
    assert len(calls) == 3


def test_a_price_that_is_no_real_amount_is_no_price(monkeypatch):
    """#1016 review: an infinite, negative or unreadable figure is never stored, and never hides a good estimated one."""
    from routes.market_values import _tu_prices
    for bad in ("1e999", "-1e999", "inf", "nan", "-5", "0.0", "", "n/a", None, []):
        assert _tu_prices({"TradePrice": bad, "RetailPrice": bad, **ESTIMATED}) == (220200, 255300, True), bad
        assert _tu_prices({"EstimatedTradePrice": bad, "EstimatedRetailPrice": bad}) == (None, None, False), bad
    calls = supplier(monkeypatch, [vehicle_value(TradePrice="-1", RetailPrice="nan", NewListPrice="inf",
                                                 EstimatedTradePrice="1e999", EstimatedRetailPrice="255300")])

    async def scenario(api, tokens, db):
        ask = {"vin": VIN, "reg": "CA123456"}
        return [await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json=ask) for _ in range(2)]

    for reply in run(monkeypatch, scenario):
        assert reply.status_code == 200
        assert [reply.json()[k] for k in ("trade", "retail", "list_price")] == [None, 255300, None]
    assert calls


def test_transunions_normal_price_is_never_mixed_with_an_estimated_one():
    from routes.market_values import _tu_prices
    assert _tu_prices({"TradePrice": "250000", "RetailPrice": "290000", **ESTIMATED}) == (250000, 290000, False)
    assert _tu_prices({"TradePrice": "250000", "RetailPrice": "0", **ESTIMATED}) == (250000, None, False)
    assert _tu_prices({"TradePrice": "0", "RetailPrice": "0"}) == (None, None, False)
    assert _tu_prices({}) == (None, None, False)


def test_an_unpriceable_car_is_not_looked_up_again_on_the_next_open(monkeypatch):
    calls = supplier(monkeypatch, [MSG039])

    async def scenario(api, tokens, db):
        await car(db, "tu1")
        tu = lookup(api, tokens, "tu1")
        first = (await tu(auto=True)).json()
        again = (await tu(auto=True)).json()        # opened again at once
        refresh = (await tu()).json()               # a Refresh within 10 minutes: the same answer
        stored = await db.submissions.find_one({"id": "tu1"})
        await db.submissions.update_one({"id": "tu1"}, {"$set": {"tu_values_attempt.at": ago(days=3)}})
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


KEY = f"{VIN}|CA123456|1000|2020|G|None|None"  # the car's lookup inputs, as routes/market_values keys them


def racing(monkeypatch, finish, coll="submissions", who=None):
    """The lookup guard's first read of the car, then something changing (`finish` written to `coll`, on the car or on
    `who`) before it goes on: another lookup finishing, the car edited or moved, the user's access changed (#571 review)."""
    from routes import market_values
    real = market_values.db
    raced = []

    class Subs:
        async def find_one(self, flt, projection=None, *a, **k):
            doc = await real.submissions.find_one(flt, projection, *a, **k)
            if projection is market_values._TU_STATE and not raced:
                raced.append(1)
                await getattr(real, coll).update_one({"id": who or flt["id"]}, {"$set": finish})
            return doc

        def __getattr__(self, name):
            return getattr(real.submissions, name)

    class Db:
        submissions = Subs()

        def __getattr__(self, name):
            return getattr(real, name)

    monkeypatch.setattr(market_values, "db", Db())
    return raced


def test_a_lookup_that_finishes_between_the_read_and_the_claim_is_not_paid_for_again(monkeypatch):
    calls = supplier(monkeypatch, [PRICED])

    async def scenario(api, tokens, db):
        await car(db, "race-ok")
        await car(db, "race-fail")
        racing(monkeypatch, {"tu_values_attempt": {"key": KEY, "at": ago(seconds=1), "trade": 1.0}})
        ok = await lookup(api, tokens, "race-ok")()
        racing(monkeypatch, {"tu_values_failure": {"at": ago(seconds=1), "key": KEY, "count": 1}})
        failed = await lookup(api, tokens, "race-fail")()  # a Refresh: the lookup it raced failed, so no second call
        return ok.status_code, ok.json(), failed.status_code, [await db.submissions.find_one({"id": i})
                                                               for i in ("race-ok", "race-fail")]

    ok_code, ok, failed_code, docs = run(monkeypatch, scenario)
    assert ok_code == 200 and ok["reused"] is True and ok["trade"] == 1.0
    assert failed_code == 502
    assert calls == []
    assert all("tu_values_claim" not in d for d in docs)


def test_an_edited_plate_is_looked_up_once_and_simultaneous_inputs_each_get_their_own_answer(monkeypatch):
    plates = []
    calls = supplier(monkeypatch, [PRICED], delay=1.5, plates=plates)

    async def scenario(api, tokens, db):
        r = {}
        # The plate is corrected after an answer: the old answer isn't reused for the new plate, the new one is.
        await car(db, "edit")
        tu = lookup(api, tokens, "edit")
        await tu(auto=True)
        r["first"] = len(calls)
        await db.submissions.update_one({"id": "edit"}, {"$set": {"license_plate": "CA999999"}})
        r["edited"] = [(await tu(auto=True)).json().get("reused"), (await tu(auto=True)).json().get("reused")]
        r["edited calls"] = len(calls)

        # Two lookups at once for different inputs: the plate changes while the first is with the supplier. The second
        # waits, then pays for its own plate rather than taking the first one's answer.
        await car(db, "both")
        tu = lookup(api, tokens, "both")
        first = asyncio.create_task(tu(auto=True))
        await asyncio.sleep(0.3)
        await db.submissions.update_one({"id": "both"}, {"$set": {"license_plate": "CA777777"}})
        second = await tu(auto=True)
        first = await first
        r["both"] = [first.status_code, first.json().get("reused"), second.status_code, second.json().get("reused")]
        r["both key"] = (await db.submissions.find_one({"id": "both"}))["tu_values_attempt"]["key"]
        return r

    r = run(monkeypatch, scenario)
    assert r["first"] == 1
    assert r["edited"] == [None, True] and r["edited calls"] == 2
    assert r["both"] == [200, None, 200, None]
    assert plates == ["CA123456", "CA999999", "CA123456", "CA777777"]
    assert r["both key"] == KEY.replace("CA123456", "CA777777")


def test_a_no_price_answer_for_new_inputs_is_replayed_as_it_came_not_with_the_old_prices(monkeypatch):
    """Priced for plate A, plate changed to B, B has no price: asking for B again replays B's answer (no prices, B's
    time), with no second charge, and the car keeps A's valuation as its last good one (#571 review)."""
    calls = supplier(monkeypatch, [PRICED, MSG039])

    async def scenario(api, tokens, db):
        await car(db, "ab")
        tu = lookup(api, tokens, "ab")
        a = (await tu(auto=True)).json()
        await db.submissions.update_one({"id": "ab"}, {"$set": {"license_plate": "CA999999"}})
        b = (await tu(auto=True)).json()
        n = len(calls)
        replays = [(await tu(auto=True)).json(), (await tu()).json()]  # opened again, and a Refresh within 10 min
        return a, b, n, replays, len(calls), await db.submissions.find_one({"id": "ab"})

    a, b, n, replays, n_after, doc = run(monkeypatch, scenario)
    assert a["trade"] == 250000.0 and b["trade"] is None and b["result_code"] == "MSG039" and n == 2
    for r in replays:
        assert r["reused"] is True
        assert {k: r[k] for k in ("trade", "retail", "list_price", "result_code", "fetched_at", "last_attempt_at")} == \
            {k: b[k] for k in ("trade", "retail", "list_price", "result_code", "fetched_at", "last_attempt_at")}
    assert n_after == 2                                   # no extra charge
    assert doc["tu_values_trade"] == 250000.0             # the last good valuation is kept, separately
    assert doc["tu_values_valued_key"] == KEY            # with the details it was for (the page labels it, #571)
    assert b["key"] == KEY.replace("CA123456", "CA999999") and all(r["key"] == b["key"] for r in replays)
    assert doc["tu_values_attempt"]["key"] == KEY.replace("CA123456", "CA999999")


def test_the_car_is_checked_again_once_claimed(monkeypatch):
    """The car changes or moves while a lookup waits for its claim: nothing is sent and the claim is let go."""
    calls = supplier(monkeypatch, [PRICED])

    async def scenario(api, tokens, db):
        await car(db, "moved")
        await car(db, "edited")
        racing(monkeypatch, {"license_plate": "CA555555"})
        edited = await lookup(api, tokens, "edited")()
        racing(monkeypatch, {"dealership_id": "DB"})
        moved = await lookup(api, tokens, "moved")()
        docs = [await db.submissions.find_one({"id": i}) for i in ("edited", "moved")]
        return edited.status_code, edited.json()["detail"], moved.status_code, docs

    edited, detail, moved, docs = run(monkeypatch, scenario)
    assert edited == 409 and "Kredo" not in detail
    assert moved == 403
    assert calls == []
    assert all("tu_values_claim" not in d for d in docs)


def test_a_stored_answer_is_refused_when_access_or_the_details_change_during_the_wait(monkeypatch):
    """A reused answer gets the same fresh checks as a new lookup: the car moved to another dealership, its plate
    changed, or the user moved to another dealership while the request waited: 403 or 409, the stored answer is not
    handed out, and nothing is sent to the supplier (#571 review)."""
    calls = supplier(monkeypatch, [PRICED])
    stored = {"key": KEY, "at": ago(seconds=30), "trade": 250000.0, "retail": 290000.0, "list_price": None,
              "mm_code": "12345678", "result_code": "MSG000", "result_description": None}

    async def scenario(api, tokens, db):
        r = {}
        for sub_id, change in (("moved", {"dealership_id": "DB"}), ("replated", {"license_plate": "CA555555"})):
            await car(db, sub_id, tu_values_attempt=stored)
            racing(monkeypatch, change)
            reply = await lookup(api, tokens, sub_id)(auto=True)
            r[sub_id] = (reply.status_code, "250000" in reply.text)
        await car(db, "user-moved", tu_values_attempt=stored)
        racing(monkeypatch, {"dealership_id": "DB"}, coll="users", who="ua")
        reply = await lookup(api, tokens, "user-moved")(auto=True)
        r["user-moved"] = (reply.status_code, "250000" in reply.text)
        r["claims"] = [d for d in await db.submissions.find({"tu_values_claim": {"$exists": True}}).to_list(None)]
        return r

    r = run(monkeypatch, scenario)
    assert r["moved"] == (403, False)
    assert r["replated"] == (409, False)
    assert r["user-moved"] == (403, False)
    assert calls == [] and r["claims"] == []


def test_the_fetching_poll_reads_only_the_market_values(monkeypatch):
    from routes import kredo

    def never():
        raise AssertionError("the poll never calls the supplier")

    monkeypatch.setattr(kredo, "get_kredo_client", never)
    loading = {"status": "loading", "fetched_at": datetime.now(timezone.utc).isoformat()}

    async def scenario(api, tokens, db):
        # a heavy record (wherever its photos live, #546): the poll carries none of it
        await car(db, "mv1", market_values=loading, notes="A" * 400_000, tu_values_raw={"big": "B" * 100_000})
        small = await api.get("/api/submissions/mv1/market-values", headers=auth(tokens["a"]))
        other = await api.get("/api/submissions/mv1/market-values", headers=auth(tokens["b"]))
        return small, other

    small, other = run(monkeypatch, scenario)
    assert small.status_code == 200 and small.json() == {"market_values": loading}
    assert len(small.content) < 200
    assert other.status_code == 403


def test_a_cars_lookup_answers_with_the_estimate_dealers_see_and_fetches_no_guide(monkeypatch):
    """#1126 review: the admin car page takes the estimate dealers see from the lookup's answer (set, or None when
    TransUnion's value stands), never from a car read that can start the market guide's own supplier fetch."""
    from core.value_estimate import guide_inputs
    from routes import submissions
    guide_fetches = []

    async def guide_fetch(sub):
        guide_fetches.append(sub.get("id"))

    monkeypatch.setattr(submissions, "_ensure_market_values", guide_fetch)
    # These cars have an M&M code, so a VIN that finds no car is asked once more by the code (#1120): "no car" is
    # both replies.
    supplier(monkeypatch, [MSG039, MSG039, PRICED, MSG039])
    details = {"make_name": "VW", "model_name": "Polo", "derivative_name": "1.0 TSI", "year_of_production": 2020,
               "mileage": 1000, "mm_code": "12345678"}
    guide = {"status": "ok", "inputs": guide_inputs(details), "mm_code": "12345678", "resolved_year": 2020,
             "input_mileage": 1000, "trade_price_zar": 195000, "retail_price_zar": 221000, "fetched_at": ago(days=1)}

    async def scenario(api, tokens, db):
        await car(db, "e1", **details, market_values=guide)                       # no car: the guide's estimate
        await car(db, "e2", **details, market_values=guide)                       # a price: TransUnion's stands
        await car(db, "e3", **details, market_values={"status": "error", "fetched_at": ago(seconds=301)})  # retry due
        return [(await lookup(api, tokens, i)()).json() for i in ("e1", "e2", "e3")]

    no_car, priced, retry_due = run(monkeypatch, scenario)
    assert no_car["trade"] is None and no_car["value_estimate"]["trade"] == 195000
    assert priced["trade"] == 250000 and priced["value_estimate"] is None
    assert "value_estimate" in retry_due and retry_due["value_estimate"] is None
    assert guide_fetches == []  # the answer carries the estimate: no car read, so no guide fetch


def test_equivalent_direct_lookup_defaults_claim_once_and_distinct_input_stays_distinct(monkeypatch):
    from collections import defaultdict, deque
    from services import tu_valuation

    monkeypatch.setattr(tu_valuation, "_lookups", defaultdict(deque))
    calls = supplier(monkeypatch, [PRICED], delay=0.05)

    async def scenario(api, tokens, db):
        async def direct(condition):
            return await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={
                "vin": VIN, "reg": "CA123456", "manufacture_year": 2020, "condition": condition})

        first, second = await asyncio.gather(direct("G"), direct("unknown"))
        other = await direct("F")
        assert first.status_code == second.status_code == other.status_code == 200
        assert first.json()["quote_id"] == second.json()["quote_id"] != other.json()["quote_id"]

    run(monkeypatch, scenario)
    assert calls == [VIN, VIN]
    assert not tu_valuation._locks


def test_live_lookup_waits_for_owner_without_rewriting_claim(monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from routes import market_values as mv

    async def scenario():
        signal = asyncio.Event()
        monkeypatch.setattr(mv, "_lookup_finished", {"owner": signal})
        count = 0

        async def find_one(query, projection):
            nonlocal count
            count += 1
            if count == 1:
                asyncio.get_running_loop().call_soon(signal.set)
                return {"tu_values_claim": {"by": "owner", "at": ago(seconds=1)}}
            return {"tu_values_attempt": {"key": KEY, "at": ago(seconds=1), "trade": 120000}}

        update = AsyncMock()
        monkeypatch.setattr(mv, "db", SimpleNamespace(submissions=SimpleNamespace(find_one=find_one, update_one=update)))
        answer, _ = await asyncio.wait_for(mv._tu_answer_or_claim("car", KEY, True, "reader"), 0.5)
        assert answer["trade"] == 120000 and answer["reused"] and count == 2
        update.assert_not_awaited()

    asyncio.run(scenario())


def test_accident_history_cache_reads_only_authorisation_and_one_report(monkeypatch):
    from types import SimpleNamespace
    from routes import kredo_vin_history as history

    async def find_one(query, fields):
        # The VIN as well: the lookup is always for the car's own, never the one a request names (#1499).
        assert fields == {"_id": 0, "id": 1, "dealer_id": 1, "dealership_id": 1, "vin": 1, "reports.kredo_vin_history": 1}
        return {"vin": VIN, "reports": {"kredo_vin_history": {"result": {"claim_count": 0}, "fetched_at": RECENT}}}

    monkeypatch.setattr(history, "db", SimpleNamespace(submissions=SimpleNamespace(find_one=find_one)))
    payload = history.KredoVinHistoryRequest(vin=VIN, submission_id="car", cache_only=True)
    reply = asyncio.run(history.kredo_vin_history(payload, {"id": "admin", "role": "admin"}))
    assert reply["result"] == {"claim_count": 0} and reply["source"] == "cache"
