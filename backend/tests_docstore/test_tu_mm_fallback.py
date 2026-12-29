"""#1120: TransUnion finds no car for some VINs (MSG039), or matches one to another variant than the one picked (#1591).
Then, and only then, it is asked once more by the car's M&M code, which it values instead of the VIN's match. The supplier is a fake that records what it was asked by: no live or
paid call is made."""
from collections import defaultdict, deque
from datetime import datetime, timezone

import pytest

from test_api_core import auth, pytestmark, run  # noqa: F401  # pyflakes: ignore (pytestmark: skip without a database)
from test_paid_lookups import MSG039, PRICED, VIN, car, lookup

MM = "29035470"
def by_code(code, **fields):
    """TransUnion's priced reply naming `code` as the vehicle it valued (None: no code in the reply)."""
    return {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
        "TradePrice": "658200", "RetailPrice": "741500", "NewListPrice": "1091200",
        **({"VehicleCode": code} if code is not None else {}), **fields}}}}


BY_CODE = by_code(MM)


def supplier(monkeypatch, vin_reply, coded=by_code):
    """Asked by the VIN: `vin_reply`. Asked by an M&M code: `coded(code)`, by default that same code's values (an
    exception is raised). Records the code of each call."""
    from services import tu_supplier
    from services import tu_valuation
    monkeypatch.setattr(tu_valuation, "_lookups", defaultdict(deque))
    asked = []

    class Supplier:
        async def tu_values(self, **kw):
            asked.append(kw.get("mm_code"))
            reply = coded(kw["mm_code"]) if kw.get("mm_code") else vin_reply
            if isinstance(reply, Exception):
                raise reply
            return reply

    monkeypatch.setattr(tu_supplier, "get_kredo_client", Supplier)
    return asked


def test_a_vin_with_no_car_is_asked_again_by_the_cars_code_once(monkeypatch):
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        await car(db, "mm1", mm_code=MM)
        tu = lookup(api, tokens, "mm1")
        first = (await tu(auto=True)).json()
        again = (await tu(auto=True)).json()
        stored = await db.submissions.find_one({"id": "mm1"})
        return first, again, stored

    first, again, stored = run(monkeypatch, scenario)
    assert asked == [None, MM]  # by the VIN, then by the code: and not again on the next open
    assert first["trade"] == 658200 and first["retail"] == 741500 and first["mm_code"] == MM
    assert again["reused"] and again["trade"] == 658200
    assert stored["tu_values_trade"] == 658200 and stored["tu_values_attempt"]["mm_used"] == MM


def test_a_code_stored_without_its_leading_zero_is_sent_as_transunion_knows_it(monkeypatch):
    from services.tu_valuation import mm_code_of
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        await car(db, "mm5", mm_code="5020560")
        await lookup(api, tokens, "mm5")(auto=True)

    run(monkeypatch, scenario)
    assert asked == [None, "05020560"]
    assert mm_code_of("29035470") == "29035470" and mm_code_of("FREETEXT") is None and mm_code_of("") is None


def test_the_code_is_never_sent_when_the_vin_finds_the_car(monkeypatch):
    asked = supplier(monkeypatch, PRICED)

    async def scenario(api, tokens, db):
        await car(db, "mm2", mm_code="12345678")
        return (await lookup(api, tokens, "mm2")(auto=True)).json()

    reply = run(monkeypatch, scenario)
    assert asked == [None] and reply["trade"] == 250000 and reply["mm_code"] == "12345678" and reply["vin_vehicle"] is None


def test_a_car_without_a_code_pays_once_as_before(monkeypatch):
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        await car(db, "mm3")
        return (await lookup(api, tokens, "mm3")(auto=True)).json()

    reply = run(monkeypatch, scenario)
    assert asked == [None] and reply["result_code"] == "MSG039" and reply["trade"] is None


def test_a_stored_no_car_answer_is_asked_again_by_the_code_and_a_changed_code_again(monkeypatch):
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        await car(db, "mm4")
        tu = lookup(api, tokens, "mm4")
        await tu(auto=True)                                  # stored "no car", before the car had a code
        await db.submissions.update_one({"id": "mm4"}, {"$set": {"mm_code": MM}})
        by_code = (await tu(auto=True)).json()               # straight to the code: the VIN is known to miss
        await db.submissions.update_one({"id": "mm4"}, {"$set": {"mm_code": "11112222"}})
        await tu(auto=True)                                  # another code: asked by it
        await tu(auto=True)                                  # and then reused
        return by_code

    by_code = run(monkeypatch, scenario)
    assert asked == [None, MM, "11112222"]
    assert by_code["trade"] == 658200


def test_a_quote_by_code_values_only_a_car_with_that_code(monkeypatch):
    from services import tu_valuation
    asked = supplier(monkeypatch, MSG039)
    body = {"vin": VIN, "reg": "CA123456", "mileage": 1000, "manufacture_year": 2020}

    async def scenario(api, tokens, db):
        miss = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json=body)).json()
        quote = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]),
                                json={**body, "mm_code": MM})).json()
        again = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]),
                                json={**body, "mm_code": MM})).json()
        row = await db.tu_lookup_log.find_one({"id": quote["quote_id"]})
        return miss, quote, again, row

    miss, quote, again, row = run(monkeypatch, scenario)
    assert miss["trade"] is None and quote["trade"] == 658200 and again["reused"]
    assert asked == [None, MM]  # the known miss isn't paid for again: straight to the code, then reused
    doc = {"dealership_id": row["dealership_id"], "vin": VIN, "license_number": "CA123456", "mileage": 1000,
           "year_of_production": 2020, "mm_code": MM}
    assert row["mm_used"] == MM
    assert tu_valuation.quote_problem(row, doc, row["user_id"]) is None
    assert tu_valuation.quote_problem(row, {**doc, "mm_code": "11112222"}, row["user_id"]) == "the vehicle changed"
    assert tu_valuation.quote_problem(row, {**doc, "mm_code": None}, row["user_id"]) == "the vehicle changed"


# Review of fa66c2d9 (#1122): an answer by a code never stands for a car without it; only a confirmed MSG039 with no
# price goes on to the code; a code changed while a lookup waits or runs is caught; and the lock is by the VIN only.
BODY = {"vin": VIN, "reg": "CA123456", "mileage": 1000, "manufacture_year": 2020}


def test_removing_the_code_never_reuses_the_codes_price(monkeypatch):
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        post = lambda **kw: api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={**BODY, **kw})  # noqa: E731
        by_code = (await post(mm_code=MM)).json()
        manual = (await post()).json()                        # switched to manual entry: no code
        await car(db, "mm6", mm_code=MM)
        tu = lookup(api, tokens, "mm6")
        await tu(auto=True)
        await db.submissions.update_one({"id": "mm6"}, {"$unset": {"mm_code": ""}})
        stored = (await tu(auto=True)).json()
        return by_code, manual, stored, await db.submissions.find_one({"id": "mm6"})

    by_code, manual, stored, doc = run(monkeypatch, scenario)
    assert by_code["trade"] == 658200
    # Direct: the VIN's own "no car", kept from the coded request, is reused (not paid again), never the code's price.
    assert manual["trade"] is None and manual["result_code"] == "MSG039" and manual["quote_id"] != by_code["quote_id"]
    # The car: asked by the VIN again once its code is gone, and the answer stored as the VIN's.
    assert stored["trade"] is None and stored["result_code"] == "MSG039" and doc["tu_values_attempt"]["mm_used"] is None
    assert asked == [None, MM, None, MM, None]


VV_MSG039 = {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
    "ResultCode": "MSG039", "TradePrice": "0", "RetailPrice": "0", "VehicleCode": []}}}}
NO_CODE_PRICED = {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
    "ResultCode": "MSG000", "TradePrice": "250000", "RetailPrice": "290000"}}}}
EMPTY = {"code": 0, "data": {}}


def test_only_a_confirmed_no_car_answer_goes_on_to_the_code(monkeypatch):
    replies = {}
    for name, vin_reply in (("vcd", MSG039), ("vv", VV_MSG039), ("priced", NO_CODE_PRICED), ("empty", EMPTY)):
        asked = supplier(monkeypatch, vin_reply)

        async def scenario(api, tokens, db, name=name):
            await car(db, f"rc-{name}", mm_code=MM)
            return (await lookup(api, tokens, f"rc-{name}")(auto=True)).json()

        replies[name] = (run(monkeypatch, scenario), asked)
    for name in ("vcd", "vv"):  # both MSG039 shapes
        assert replies[name][1] == [None, MM] and replies[name][0]["trade"] == 658200
    assert replies["priced"][1] == [None] and replies["priced"][0]["trade"] == 250000  # the VIN's price stands
    assert replies["empty"][1] == [None] and replies["empty"][0]["trade"] is None


def test_a_code_changed_while_a_lookup_waits_is_not_answered_or_paid_for(monkeypatch):
    import asyncio
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        from datetime import datetime, timezone
        await car(db, "mm7", mm_code=MM, tu_values_claim={"by": "other", "at": datetime.now(timezone.utc).isoformat()})
        waiting = asyncio.create_task(lookup(api, tokens, "mm7")())
        await asyncio.sleep(1.2)  # the request is waiting on the other lookup's claim
        await db.submissions.update_one({"id": "mm7"}, {"$set": {"mm_code": "11112222"},
                                                       "$unset": {"tu_values_claim": ""}})
        return await waiting

    reply = run(monkeypatch, scenario)
    assert reply.status_code == 409 and asked == []


def test_a_code_changed_during_the_supplier_call_is_not_saved_or_shown(monkeypatch):
    from services import tu_supplier
    from services import tu_valuation
    monkeypatch.setattr(tu_valuation, "_lookups", defaultdict(deque))
    seen = {}

    class EditedMidCall:
        async def tu_values(self, **kw):
            seen["calls"] = seen.get("calls", 0) + 1
            await seen["db"].submissions.update_one({"id": "mm8"}, {"$set": {"mm_code": "11112222"}})
            return BY_CODE if kw.get("mm_code") else MSG039

    monkeypatch.setattr(tu_supplier, "get_kredo_client", EditedMidCall)

    async def scenario(api, tokens, db):
        seen["db"] = db
        await car(db, "mm8", mm_code=MM)
        reply = await lookup(api, tokens, "mm8")()
        return reply, await db.submissions.find_one({"id": "mm8"})

    reply, doc = run(monkeypatch, scenario)
    assert reply.status_code == 409
    assert seen["calls"] == 1  # the code changed during the VIN call: the second (by code) call is never paid for
    assert "tu_values_attempt" not in doc and "tu_values_trade" not in doc and "tu_values_claim" not in doc


def test_requests_at_once_for_one_vin_share_the_vin_lookup_whatever_code_they_name(monkeypatch):
    import asyncio
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        post = lambda **kw: api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={**BODY, **kw})  # noqa: E731
        same = await asyncio.gather(post(mm_code="5020560"), post(mm_code="05020560"))
        await db.tu_lookup_log.delete_many({})
        mixed = await asyncio.gather(post(), post(mm_code=MM))
        return [r.json() for r in same], [r.json() for r in mixed]

    same, mixed = run(monkeypatch, scenario)
    # Equivalent codes: one VIN call and one code call between them; the second request reuses the first's quote.
    assert asked[:2] == [None, "05020560"] and same[0]["trade"] == same[1]["trade"] == 658200
    assert sorted(r["reused"] for r in same if "reused" in r) == [True]
    # A manual request beside a coded one: still one VIN call and one code call, in either order.
    assert asked[2:] == [None, MM] and mixed[0]["trade"] is None and mixed[1]["trade"] == 658200


# Review of a2e5e49a (#1122): a reply asked by a code counts only when TransUnion's own returned code is that code; the
# VIN's "no car" is kept before the code is paid for; and a code is 6 to 8 digits.
OTHER = "11112222"


def test_a_reply_by_code_counts_only_when_transunion_names_that_code(monkeypatch):
    from services import tu_valuation
    outcomes = {}
    # What TransUnion names as the vehicle it valued, for a car whose code is stored without its leading zero.
    for name, returned in (("same", "05020560"), ("unpadded", 5020560), ("other", OTHER), ("none", None)):
        asked = supplier(monkeypatch, MSG039, coded=lambda code, returned=returned: by_code(returned))

        async def scenario(api, tokens, db, name=name):
            await car(db, f"pv-{name}", mm_code="5020560")
            tu = lookup(api, tokens, f"pv-{name}")
            first, again = (await tu(auto=True)).json(), (await tu(auto=True)).json()
            post = lambda: api.post("/api/kredo/tu-values", headers=auth(tokens["a"]),  # noqa: E731
                                    json={**BODY, "reg": "CA999999", "mm_code": "5020560"})
            quote, repeat = (await post()).json(), (await post()).json()
            row = await db.tu_lookup_log.find_one({"id": quote["quote_id"]})
            return first, again, await db.submissions.find_one({"id": f"pv-{name}"}), quote, repeat, row

        outcomes[name] = (*run(monkeypatch, scenario), list(asked))

    for name in ("same", "unpadded"):  # the code asked, however TransUnion writes it
        first, again, doc, quote, repeat, row, asked = outcomes[name]
        assert first["trade"] == 658200 and again["reused"] and doc["tu_values_trade"] == 658200
        assert quote["trade"] == 658200 and repeat["reused"] and row["mm_used"] == "05020560"
        assert tu_valuation.quote_problem(row, _doc(row, "5020560", "CA999999"), row["user_id"]) is None
        assert asked == [None, "05020560", None, "05020560"]
    for name in ("other", "none"):  # another car's figures, or unverifiable: no price anywhere, and not paid for again
        first, again, doc, quote, repeat, row, asked = outcomes[name]
        for reply in (first, again, quote, repeat):
            assert reply["trade"] is None and reply["retail"] is None and reply["list_price"] is None
            assert reply["mm_code"] is None and reply["raw"] is None and reply["make"] is None
        assert again["reused"] and repeat["reused"] and repeat["quote_id"] == quote["quote_id"]
        assert "tu_values_trade" not in doc and "tu_values_raw" not in doc and "tu_values_mm_code" not in doc
        assert doc["tu_values_attempt"]["trade"] is None and doc["tu_values_attempt"]["mm_code"] is None
        assert row["trade"] is None and row["mm_code"] is None and row["mm_used"] == "05020560"
        assert tu_valuation.quote_problem(row, _doc(row, "5020560", "CA999999"), row["user_id"]) is not None
        assert asked == [None, "05020560", None, "05020560"]  # one VIN call and one code call per form, then reused


def _doc(row, mm_code, plate="CA123456"):
    return {"dealership_id": row["dealership_id"], "vin": VIN, "license_number": plate, "mileage": 1000,
            "year_of_production": 2020, "mm_code": mm_code}


def test_a_stored_price_by_code_that_names_another_code_is_never_accepted_or_reused():
    """Rows written before the check (none in production: defence in depth)."""
    from datetime import datetime, timezone
    from routes.market_values import _misfits
    from services import tu_valuation
    row = {"user_id": "ua", "dealership_id": "DA", "vin": VIN, "plate": "CA123456", "mileage": 1000,
           "manufacture_year": 2020, "condition": "G", "timestamp": datetime.now(timezone.utc), "trade": 658200,
           "mm_used": MM, "mm_code": MM, "source": "tu-values-guide"}
    assert tu_valuation.quote_problem(row, _doc(row, MM), "ua") is None and not _misfits(row, MM)
    for returned in (OTHER, None, "", "FREETEXT"):
        bad = {**row, "mm_code": returned}
        assert tu_valuation.quote_problem(bad, _doc(row, MM), "ua") == "TransUnion valued a different vehicle"
        assert _misfits(bad, MM)
    # The VIN's own answer: for the car it names, or one without a code to compare; never for another variant (#1591).
    by_vin = {**row, "mm_used": None}
    assert tu_valuation.quote_problem(by_vin, _doc(row, MM), "ua") is None and not _misfits(by_vin, MM)
    assert tu_valuation.quote_problem({**by_vin, "mm_code": None}, _doc(row, MM), "ua") is None
    assert tu_valuation.quote_problem({**by_vin, "mm_code": OTHER}, _doc(row, None), "ua") is None
    assert tu_valuation.quote_problem({**by_vin, "mm_code": OTHER}, _doc(row, MM), "ua") == "TransUnion valued a different vehicle"
    assert _misfits({**by_vin, "mm_code": OTHER}, MM) and not _misfits({**by_vin, "mm_code": OTHER}, None)


def test_how_transunion_found_the_car_stays_with_its_value(monkeypatch):
    """Third review of PR 1122: the admin card's "Found by" reads `tu_values_found_by`, kept with the last good
    valuation on submission and on a lookup, and every reply says the code it was asked by (`mm_used`)."""
    from test_lifecycle import CAR
    from services import tu_valuation
    asked = supplier(monkeypatch, MSG039)

    async def scenario(api, tokens, db):
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        await db.users.update_one({"id": "ua"}, {"$set": {
            "dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
            "company_info": {"company_name": "A Motors"}}})
        body = {"vin": VIN, "reg": "CA123456", "mileage": 50000, "manufacture_year": 2020, "mm_code": MM}
        quote = (await api.post("/api/kredo/tu-values", headers=a, json=body)).json()
        quote_again = (await api.post("/api/kredo/tu-values", headers=a, json=body)).json()
        # Picked from the catalogue (manual entry keeps no code), so the car's code is the catalogue's.
        await db.vehicle_specs.insert_one({"make": CAR["make"], "model": CAR["model"], "derivative": CAR["derivative"],
                                           "year_of_production": 2020, "mm_code": MM})
        sent = await api.post("/api/submissions", headers=a, json={
            **CAR, "manual_entry": False, "vin": VIN, "license_number": "CA 123456",
            "tu_quote_id": quote["quote_id"]})
        assert sent.status_code == 200, sent.text
        sid = sent.json()["id"]
        submitted = await db.submissions.find_one({"id": sid})
        refresh = lambda: api.post("/api/kredo/tu-values", headers=admin, json={"submission_id": sid})  # noqa: E731
        fresh, reused = (await refresh()).json(), (await refresh()).json()   # the admin's Look up again, twice
        refreshed = await db.submissions.find_one({"id": sid})
        # A quote from before the code was recorded doesn't say how the car was found.
        row = await db.tu_lookup_log.find_one({"id": quote["quote_id"]}, {"_id": 0})
        old = {k: v for k, v in row.items() if k != "mm_used"}
        return quote, quote_again, submitted, fresh, reused, refreshed, tu_valuation.found_by(None), old

    quote, quote_again, submitted, fresh, reused, refreshed, by_vin, old = run(monkeypatch, scenario)
    assert quote["mm_used"] == MM and quote_again["reused"] and quote_again["mm_used"] == MM
    assert submitted["tu_values_trade"] == 658200 and submitted["tu_values_found_by"] == "mm_code"
    assert fresh["trade"] == 658200 and fresh["mm_used"] == MM and not fresh.get("reused")
    assert reused["reused"] and reused["mm_used"] == MM
    assert refreshed["tu_values_found_by"] == "mm_code" and refreshed["tu_values_attempt"]["mm_used"] == MM
    assert by_vin == "vin" and "mm_used" not in old
    assert asked == [None, MM, None, MM]  # the quote, then the admin's first lookup; both repeats reused


def test_a_value_found_by_the_vin_says_so_and_an_old_quote_says_nothing(monkeypatch):
    from services import tu_valuation
    supplier(monkeypatch, PRICED)

    async def scenario(api, tokens, db):
        await car(db, "fb1", mm_code="12345678")
        reply = (await lookup(api, tokens, "fb1")()).json()
        doc = await db.submissions.find_one({"id": "fb1"})
        quote = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json=BODY)).json()
        row = await db.tu_lookup_log.find_one({"id": quote["quote_id"]}, {"_id": 0})
        await db.tu_lookup_log.insert_one({**{k: v for k, v in row.items() if k != "mm_used"}, "id": "old-quote"})
        new_doc = {"dealership_id": "DA", "vin": VIN, "license_number": "CA123456", "mileage": 1000,
                   "year_of_production": 2020}
        return (reply, doc, await tu_valuation.value(new_doc, quote["quote_id"], "ua"),
                await tu_valuation.value(new_doc, "old-quote", "ua"))

    reply, doc, valued, valued_old = run(monkeypatch, scenario)
    assert reply["trade"] == 250000 and reply["mm_used"] is None and doc["tu_values_found_by"] == "vin"
    assert valued["tu_values_trade"] == 250000 and valued["tu_values_found_by"] == "vin"
    assert valued_old["tu_values_trade"] == 250000 and "tu_values_found_by" not in valued_old  # unknown, not assumed


def test_a_code_is_six_to_eight_digits():
    from services.tu_valuation import mm_code_of
    assert mm_code_of("125250") == "00125250" and mm_code_of(5020560) == "05020560" and mm_code_of(" 29035470 ") == MM
    for raw in ("12345", "123456789", "050205600000", "2903547O", "٢٩٠٣٥٤٧٠", "-5020560", None, 0):
        assert mm_code_of(raw) is None, raw


def test_a_failed_code_lookup_never_pays_for_the_vin_again(monkeypatch):
    replies = [RuntimeError("offline")]
    asked = supplier(monkeypatch, MSG039, coded=lambda code: replies.pop(0) if replies else by_code(code))

    async def scenario(api, tokens, db):
        await car(db, "mm9", mm_code=MM)
        tu = lookup(api, tokens, "mm9")
        failed = await tu()
        kept = await db.submissions.find_one({"id": "mm9"})
        retry = (await tu()).json()                           # a Refresh: straight to the code
        post = lambda: api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={**BODY, "mm_code": MM})  # noqa: E731
        replies.append(RuntimeError("offline"))
        direct_failed = await post()
        direct_retry = (await post()).json()
        return failed, kept, retry, direct_failed, direct_retry

    failed, kept, retry, direct_failed, direct_retry = run(monkeypatch, scenario)
    assert failed.status_code == 502 and "tu_values_claim" not in kept
    # The VIN's "no car" was kept before the code was asked, as the VIN's own answer.
    assert kept["tu_values_attempt"]["result_code"] == "MSG039" and kept["tu_values_attempt"]["mm_used"] is None
    assert retry["trade"] == 658200
    assert direct_failed.status_code == 502 and direct_retry["trade"] == 658200
    assert asked == [None, MM, MM, None, MM, MM]  # per form: the VIN once, the failed code call, the code again


# #1182: where how TransUnion found a car was never recorded, nothing says "VIN".
def test_an_older_answer_reused_says_nothing_about_how_the_car_was_found(monkeypatch):
    from test_paid_lookups import ago
    asked = supplier(monkeypatch, PRICED)
    old = {"at": ago(seconds=30), "trade": 250000.0, "retail": 290000.0, "list_price": None, "mm_code": "12345678",
           "result_code": "MSG000"}  # stored before mm_used was recorded

    async def scenario(api, tokens, db):
        from routes.market_values import _tu_key, _submission_inputs, TUValuesRequest
        await car(db, "u1")
        sub = await db.submissions.find_one({"id": "u1"})
        vin, reg, mileage, year = _submission_inputs(sub)
        key = _tu_key(vin, reg, mileage, year, "G", TUValuesRequest(submission_id="u1"))
        await db.submissions.update_one({"id": "u1"}, {"$set": {"tu_values_attempt": {**old, "key": key},
                                                               "tu_values_trade": 250000.0}})
        reply = (await lookup(api, tokens, "u1")(auto=True)).json()
        await db.submissions.update_one({"id": "u1"}, {"$set": {"tu_values_attempt.mm_used": None}})
        recorded = (await lookup(api, tokens, "u1")(auto=True)).json()
        # A pre-submit quote logged before mm_used was recorded, reused.
        quote = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json=BODY)).json()
        await db.tu_lookup_log.update_one({"id": quote["quote_id"]}, {"$unset": {"mm_used": ""}})
        reused_quote = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json=BODY)).json()
        return reply, recorded, quote, reused_quote

    reply, recorded, quote, reused_quote = run(monkeypatch, scenario)
    assert reply["reused"] and reply["trade"] == 250000 and "mm_used" not in reply   # unknown: left out
    assert recorded["reused"] and recorded["mm_used"] is None                      # recorded as by the VIN
    assert quote["mm_used"] is None
    assert reused_quote["reused"] and reused_quote["quote_id"] == quote["quote_id"] and "mm_used" not in reused_quote
    assert asked == [None]  # the pre-submit quote; both car opens reused the stored answer


def test_a_failure_records_how_it_asked_and_the_set_valuation_keeps_its_own_way(monkeypatch):
    from test_lifecycle import CAR
    replies = [RuntimeError("offline")]
    supplier(monkeypatch, MSG039, coded=lambda code: replies.pop(0) if replies else by_code(code))

    async def scenario(api, tokens, db):
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        await car(db, "f1", mm_code=MM)
        assert (await lookup(api, tokens, "f1")()).status_code == 502          # the VIN missed; the code call failed
        failure = (await db.submissions.find_one({"id": "f1"}))["tu_values_failure"]
        rows = (await api.get("/api/admin/submissions/f1/records", headers=admin)).json()["tu_lookups"]
        # A car valued by the VIN at submission, then refreshed by the code: its set valuation still says VIN.
        await db.users.update_one({"id": "ua"}, {"$set": {
            "dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
            "company_info": {"company_name": "A Motors"}}})
        await db.tu_lookup_log.insert_one({
            "id": "qv", "user_id": "ua", "dealership_id": "DA", "vin": VIN, "plate": "CA123456", "mileage": 50000,
            "manufacture_year": 2020, "condition": "G", "guide_year": None, "guide_month": None, "trade": 240000,
            "retail": 280000, "mm_code": MM, "result_code": "MSG000", "mm_used": None, "source": "tu-values-guide",
            "fetched_at": datetime.now(timezone.utc).isoformat(), "timestamp": datetime.now(timezone.utc)})
        sent = await api.post("/api/submissions", headers=a, json={
            **CAR, "vin": VIN, "license_number": "CA 123456", "tu_quote_id": "qv"})
        assert sent.status_code == 200, sent.text
        sid = sent.json()["id"]
        valued = await db.submissions.find_one({"id": sid})
        await db.submissions.update_one({"id": sid}, {"$set": {"mm_code": MM}})
        await api.post("/api/kredo/tu-values", headers=admin, json={"submission_id": sid})  # VIN misses; the code prices
        refreshed = await db.submissions.find_one({"id": sid})
        return failure, rows, valued, refreshed

    failure, rows, valued, refreshed = run(monkeypatch, scenario)
    assert failure["mm_used"] == MM                                     # the failed call was the one by the code
    assert [(r["result"], r["by"], r["mm_used"]) for r in rows if r["result"] == "error"] == [("error", "mm_code", MM)]
    assert valued["price"] == 240000 and valued["price_found_by"] == "vin" and valued["tu_values_found_by"] == "vin"
    assert refreshed["tu_values_found_by"] == "mm_code" and refreshed["tu_values_trade"] == 658200
    assert refreshed["price"] == 240000 and refreshed["price_found_by"] == "vin"  # the set valuation keeps its own


# #1591: a 2019 diesel (MM) whose VIN TransUnion matched to the petrol (PETROL) was shown the petrol's prices.
PETROL = "35081410"
PETROL_PRICED = by_code(PETROL, TradePrice="648800", RetailPrice="802800")


def _specs(db):
    return db.vehicle_specs.insert_many([
        {"id": "sp", "make": "LAND ROVER", "model": "RANGE ROVER", "derivative": "SPORT 3.0 HSE (250KW)", "year_of_production": 2020, "mm_code": PETROL},
        {"id": "sd", "make": "LAND ROVER", "model": "RANGE ROVER", "derivative": "SPORT 3.0D HSE (190KW)", "year_of_production": 2020, "mm_code": MM}])


def test_a_vin_matched_to_another_variant_is_valued_as_the_one_picked(monkeypatch):
    asked = supplier(monkeypatch, PETROL_PRICED)

    async def scenario(api, tokens, db):
        await _specs(db)
        await car(db, "v1", mm_code=MM)
        tu = lookup(api, tokens, "v1")
        first, again = (await tu(auto=True)).json(), (await tu(auto=True)).json()
        post = lambda **kw: api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={**BODY, **kw})  # noqa: E731
        quote, repeat = (await post(mm_code=MM)).json(), (await post(mm_code=MM)).json()
        petrol = (await post(mm_code=PETROL)).json()   # the dealer corrects the pick to what the VIN said
        return first, again, await db.submissions.find_one({"id": "v1"}), quote, repeat, petrol

    first, again, doc, quote, repeat, petrol = run(monkeypatch, scenario)
    other = {"mm_code": PETROL, "name": "SPORT 3.0 HSE (250KW)"}
    for reply in (first, again, quote, repeat):
        assert (reply["trade"], reply["retail"], reply["mm_code"], reply["mm_used"]) == (658200, 741500, MM, MM)
        assert reply["vin_vehicle"] == other
    assert quote["derivative"] == "SPORT 3.0D HSE (190KW)"
    assert doc["tu_values_trade"] == 658200 and doc["tu_values_mm_code"] == MM and doc["tu_values_found_by"] == "mm_code"
    assert petrol["reused"] and petrol["trade"] == 648800 and petrol["vin_vehicle"] is None and petrol["derivative"] == other["name"]
    assert asked == [None, MM, None, MM]  # the VIN and the code once each per form; every repeat reused


@pytest.mark.parametrize("vin_reply, why", [
    (PETROL_PRICED, {"vin_vehicle": {"mm_code": PETROL, "name": "SPORT 3.0 HSE (250KW)"}}), (MSG039, {"vin_missed": True})])
def test_a_submitted_car_keeps_why_its_code_was_used(monkeypatch, vin_reply, why):
    """#1596 review: the admin page says why before any refresh, from the accepted quote and with no further supplier
    call; the car's dealer isn't sent it. A quote that doesn't say leaves it empty: not known, never "no car"."""
    from test_lifecycle import CAR
    from services import tu_valuation
    asked = supplier(monkeypatch, vin_reply)

    async def scenario(api, tokens, db):
        a, admin = auth(tokens["a"]), auth(tokens["admin"])
        await db.users.update_one({"id": "ua"}, {"$set": {
            "dealer_info": {"first_name": "Ann", "last_name": "A", "phone": "0820000000"},
            "company_info": {"company_name": "A Motors"}}})
        await _specs(db)
        await db.vehicle_specs.insert_one({"make": CAR["make"], "model": CAR["model"], "derivative": CAR["derivative"],
                                           "year_of_production": 2020, "mm_code": MM})
        body = {"vin": VIN, "reg": "CA123456", "mileage": 50000, "manufacture_year": 2020}
        ask = lambda code: api.post("/api/kredo/tu-values", headers=a, json={**body, "mm_code": code})  # noqa: E731
        quote = (await ask(MM)).json()
        await ask("33334444")  # another pick: straight to its code, still knowing what the VIN had said
        rows = [r for r in await db.tu_lookup_log.find({}, {"_id": 0}).to_list(9) if r.get("mm_used")]
        paid = len(asked)
        sent = await api.post("/api/submissions", headers=a, json={
            **CAR, "manual_entry": False, "vin": VIN, "license_number": "CA 123456", "tu_quote_id": quote["quote_id"]})
        assert sent.status_code == 200, sent.text
        path = f"/api/submissions/{sent.json()['id']}"
        dealer = [sent.json(), (await api.get(path, headers=a)).json(), (await api.get("/api/submissions/my", headers=a)).json()]
        submitted = (await api.get(path, headers=admin)).json()["submission"]
        assert len(asked) == paid
        await api.post("/api/kredo/tu-values", headers=admin, json={"submission_id": sent.json()["id"]})
        refreshed = (await api.get(path, headers=admin)).json()["submission"]
        row = next(r for r in rows if r["id"] == quote["quote_id"])
        old = {k: v for k, v in row.items() if k not in ("vin_vehicle", "vin_missed")}
        await db.tu_lookup_log.insert_one({**old, "id": "old-quote"})
        unsaid = await tu_valuation.value({"dealership_id": "DA", "vin": VIN, "license_number": "CA123456", "mileage": 50000,
                                           "year_of_production": 2020, "mm_code": MM}, "old-quote", "ua")
        return rows, dealer, submitted, refreshed, unsaid

    rows, dealer, submitted, refreshed, unsaid = run(monkeypatch, scenario)
    assert len(rows) == 2 and all(row.get(k) == v for row in rows for k, v in why.items())
    assert "tu_values_attempt" not in submitted and submitted["tu_values_vin_match"] == why
    assert refreshed["tu_values_vin_match"] == why and refreshed["tu_values_found_by"] == "mm_code"
    assert "tu_values_vin_match" not in str(dealer) and "658200" in str(dealer)
    assert unsaid["tu_values_found_by"] == "mm_code" and unsaid["tu_values_vin_match"] == {}


def test_another_variants_price_is_never_shown_when_the_picked_one_has_none_or_fails(monkeypatch):
    replies = [RuntimeError("offline")]
    no_price = lambda code: by_code(code, TradePrice="0", RetailPrice="0", NewListPrice="0")  # noqa: E731
    asked = supplier(monkeypatch, PETROL_PRICED, coded=lambda code: replies.pop(0) if replies else no_price(code))

    async def scenario(api, tokens, db):
        await _specs(db)
        await car(db, "v2", mm_code=MM)
        tu = lookup(api, tokens, "v2")
        failed = await tu()
        kept = await db.submissions.find_one({"id": "v2"})
        retry = (await tu()).json()
        return failed, kept, retry, await db.submissions.find_one({"id": "v2"})

    failed, kept, retry, doc = run(monkeypatch, scenario)
    assert failed.status_code == 502 and kept["tu_values_attempt"]["trade"] is None and "tu_values_trade" not in kept
    assert retry["trade"] is None and retry["retail"] is None and retry["vin_vehicle"]["mm_code"] == PETROL
    assert "tu_values_trade" not in doc
    assert asked == [None, MM, MM]  # the retry goes straight to the code


def test_the_vin_check_still_names_another_model_behind_a_value_by_code(monkeypatch):
    """The model warning (#1044) reads the accepted quote: asked by the code, it carries what the VIN had said."""
    from core import vin_match
    supplier(monkeypatch, PETROL_PRICED)

    async def scenario(api, tokens, db):
        await _specs(db)
        quote = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={**BODY, "mm_code": MM})).json()
        return await vin_match._vin_answer(VIN, "ua", "DA", quote["quote_id"])

    assert run(monkeypatch, scenario) == PETROL
