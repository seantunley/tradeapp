"""#1593: a lookup asks for the newest TransUnion guide that is out. Near the month's end one lookup in 4 hours tries the
next month's guide; a price means it is out and everyone uses it, none means that lookup pays once more for this
month's. An answer from an older guide is never reused, or accepted for a new car.
The supplier is a fake that records the guide of each call: no live or paid call is made."""
from collections import defaultdict, deque
from datetime import datetime, timezone

from core.util import SAST
from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)
from test_paid_lookups import VIN, car, lookup

PRICES = {"2026-12": "589900", "2027-01": "584100"}


def guides(monkeypatch, out):
    """TransUnion with the guides in `out` published, on a settable SAST day. Returns (the guides asked for, the day)."""
    from services import tu_guide, tu_supplier, tu_valuation
    asked, day = [], {"now": datetime(2026, 12, 28, 9, tzinfo=SAST)}
    monkeypatch.setattr(tu_valuation, "_lookups", defaultdict(deque))
    monkeypatch.setattr(tu_guide, "FROM_DAY", 20)
    monkeypatch.setattr(tu_guide, "_now", lambda: day["now"].astimezone(timezone.utc))

    class Supplier:
        async def tu_values(self, **kw):
            month = f"{kw['guide_year']}-{kw['guide_month']:02d}"
            asked.append(month)
            price = PRICES[month] if month in out and kw["reg_number"] != "NOPRICE" else "0"  # as the real reply for a guide that isn't out yet
            adjusted = str(int(price) + 46728) if price != "0" else "0"  # for the car's mileage and condition (#1595)
            return {"code": 0, "data": {"VehicleValueInfo": {"VehicleValue": {
                "TradePrice": price, "RetailPrice": price, "AdjustedTradePrice": adjusted, "AdjustedRetailPrice": adjusted,
                "NewListPrice": "900000",  # a list price alone shows nothing
                "VehicleCode": "35081360"}}}}

    monkeypatch.setattr(tu_supplier, "get_kredo_client", Supplier)
    return asked, day


def test_a_new_guide_is_found_once_and_used_from_then_on(monkeypatch):
    asked, day = guides(monkeypatch, {"2026-12", "2027-01"})

    async def scenario(api, tokens, db):
        async def in_use():
            return (await api.get("/api/admin/submissions/counts", headers=auth(tokens["admin"]))).json()["tu_guide"]
        before = await in_use()
        for name in ("g1", "g2"):
            await car(db, name)
        first = (await lookup(api, tokens, "g1")(auto=True)).json()
        again = (await lookup(api, tokens, "g1")(auto=True)).json()
        await lookup(api, tokens, "g2")(auto=True)
        found = await in_use()
        day["now"] = datetime(2027, 1, 5, 9, tzinfo=SAST)
        quote = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={
            "vin": "WVWZZZ1KZAW000009", "reg": "CA999", "mileage": 1000, "manufacture_year": 2020})).json()
        logged = await db.tu_lookup_log.find_one({"id": quote["quote_id"]})
        return before, first, again, found, await in_use(), await db.submissions.find_one({"id": "g1"}), quote, logged

    before, first, again, found, january, stored, quote, logged = run(monkeypatch, scenario)
    assert asked == ["2027-01"] * 3  # found by the first lookup: nobody paid for December's as well
    assert before == {"month": "2026-12", "found_at": None, "checked_at": None}
    assert first["trade"] == 584100 and first["guide"] == again["guide"] == "2027-01" and again["reused"]
    assert stored["tu_values_guide"] == stored["tu_values_attempt"]["guide"] == "2027-01"
    assert found["month"] == january["month"] == "2027-01" and found["found_at"] and found["checked_at"][:10] == "2026-12-28"
    assert quote["guide"] == logged["guide"] == "2027-01"


def test_a_guide_that_is_not_out_costs_one_extra_lookup_in_four_hours(monkeypatch):
    out = {"2026-12"}
    asked, day = guides(monkeypatch, out)

    async def scenario(api, tokens, db):
        replies = []
        for name, hour in (("g1", 8), ("g2", 11), ("g3", 12), ("g4", 17)):
            if name == "g4":
                out.add("2027-01")
            day["now"] = datetime(2026, 12, 28, hour, 1, tzinfo=SAST)
            await car(db, name)
            replies.append((await lookup(api, tokens, name)(auto=True)).json())
        return replies

    replies = run(monkeypatch, scenario)
    assert asked == ["2027-01", "2026-12",  # tried, not out: this month's instead
                     "2026-12",             # three hours later: not tried again
                     "2027-01", "2026-12",  # four hours later: tried once more
                     "2027-01"]             # out
    assert [(r["trade"], r["guide"]) for r in replies] == [
        (589900, "2026-12"), (589900, "2026-12"), (589900, "2026-12"), (584100, "2027-01")]


def test_a_check_with_a_car_without_a_price_still_waits_four_hours(monkeypatch):
    """It was paid for, so it counts, whatever it showed (#1592 review). A miss from the older guide isn't reused either."""
    asked, day = guides(monkeypatch, {"2026-12", "2027-01"})

    async def scenario(api, tokens, db):
        async def quote():
            return (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={
                "vin": VIN, "reg": "NOPRICE", "mileage": 1000, "manufacture_year": 2020})).json()
        replies = [await quote()]
        await car(db, "g1", license_plate="NOPRICE", mileage=2000)
        replies.append((await lookup(api, tokens, "g1")(auto=True)).json())
        replies.append(await quote())
        assert asked == ["2027-01", "2026-12", "2026-12"] and replies[2]["reused"]
        day["now"] = datetime(2026, 12, 28, 13, 1, tzinfo=SAST)
        await car(db, "g2")
        replies.append((await lookup(api, tokens, "g2")(auto=True)).json())
        replies.append(await quote())
        return replies

    replies = run(monkeypatch, scenario)
    assert asked == ["2027-01", "2026-12", "2026-12", "2027-01", "2027-01"]
    assert [r["trade"] for r in replies] == [None, None, None, 584100, None] and replies[4]["guide"] == "2027-01"


def test_someone_over_their_hourly_limit_does_not_use_up_the_check(monkeypatch):
    """#1592 review: they are refused before anything is claimed or paid; and the first paid lookup counts once."""
    import time

    from services import tu_valuation
    asked, _ = guides(monkeypatch, {"2026-12", "2027-01"})

    async def scenario(api, tokens, db):
        tu_valuation._lookups["ua"].extend([time.monotonic()] * tu_valuation.LOOKUPS_PER_HOUR)
        await car(db, "g1")
        refused = (await lookup(api, tokens, "g1")(auto=True)).status_code
        assert not asked
        other = (await api.post("/api/kredo/tu-values", headers=auth(tokens["b"]), json={
            "vin": VIN, "reg": "CA123456", "mileage": 1000, "manufacture_year": 2020})).json()
        return refused, other, len(tu_valuation._lookups["ub"])

    refused, other, counted = run(monkeypatch, scenario)
    assert refused == 429 and asked == ["2027-01"] and other["trade"] == 584100 and counted == 1


def test_an_unclear_miss_is_paid_for_once_in_ten_minutes(monkeypatch):
    """The last step of loading a car asks each time it is opened (#1592 review): an answer without a price, a code or a
    reason is reused as long as a loaded car's is (TU_REUSE_S), then asked again."""
    from datetime import timedelta

    from services import tu_supplier
    guides(monkeypatch, {"2026-12"})
    paid = []

    async def unclear(**kw):
        paid.append(kw["guide"])
        return {}, {"trade": None, "retail": None, "estimated": False, "list_price": None, "adjusted": None,
                    "mm_code": None, "result_code": "MSG001", "result_description": None}

    monkeypatch.setattr(tu_supplier, "ask", unclear)

    async def scenario(api, tokens, db):
        async def quote():
            return (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={
                "vin": VIN, "reg": "CA123456", "mileage": 1000, "manufacture_year": 2020})).json()
        first, again, calls = await quote(), await quote(), len(paid)
        await db.tu_lookup_log.update_one({"id": first["quote_id"]}, {
            "$set": {"timestamp": datetime.now(timezone.utc) - timedelta(minutes=11)}})
        return first, again, calls, await quote()

    first, again, calls, later = run(monkeypatch, scenario)
    assert calls == 2 and again["quote_id"] == first["quote_id"]  # the next guide, then this month's
    assert len(paid) == 3 and later["quote_id"] != first["quote_id"]


def test_an_answer_from_an_older_guide_is_asked_again_and_not_accepted(monkeypatch):
    import pytest
    from services import tu_valuation
    out = {"2026-12"}
    asked, day = guides(monkeypatch, out)
    body = {"vin": VIN, "reg": "CA123456", "mileage": 1000, "manufacture_year": 2020}
    doc = {"dealership_id": "DA", "vin": VIN, "license_number": "CA123456", "mileage": 1000, "year_of_production": 2020}

    async def scenario(api, tokens, db):
        async def quote():
            return (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json=body)).json()
        december = await quote()
        assert (await quote())["reused"]
        accepted = await tu_valuation.value(doc, december["quote_id"], "ua")
        out.add("2027-01")
        day["now"] = datetime(2026, 12, 28, 14, tzinfo=SAST)
        await car(db, "g2")
        await lookup(api, tokens, "g2")(auto=True)  # another car's lookup finds January's guide
        with pytest.raises(tu_valuation.QuoteRefused, match="TransUnion has newer values"):
            await tu_valuation.value(doc, december["quote_id"], "ua")
        january = await quote()
        return accepted, january, await tu_valuation.value(doc, january["quote_id"], "ua")

    accepted, january, valued = run(monkeypatch, scenario)
    assert accepted["price"] == 589900 and accepted["tu_values_guide"] == "2026-12"
    assert not january.get("reused") and valued["price"] == 584100 and valued["tu_values_guide"] == "2027-01"
    assert asked == ["2027-01", "2026-12", "2027-01", "2027-01"]


def test_a_loaded_car_keeps_its_price_and_only_admins_get_the_adjusted_one(monkeypatch):
    """#1595, owner 28 December 2026: dealers see the guide price, admins also the price adjusted for mileage and
    condition; and a new guide never changes a loaded car on its own."""
    from services import submission_builder, tu_valuation
    out = {"2026-12"}
    asked, day = guides(monkeypatch, out)

    async def scenario(api, tokens, db):
        async def read(who, path):
            return (await api.get(path, headers=auth(tokens[who]))).json()
        for name in ("g1", "g2"):
            await car(db, name, submitted_by_user_id="ua")
        quote = (await api.post("/api/kredo/tu-values", headers=auth(tokens["a"]), json={
            "vin": VIN, "reg": "CA123456", "mileage": 1000, "manufacture_year": 2020})).json()
        valued = await tu_valuation.value({"dealership_id": "DA", "vin": VIN, "license_number": "CA123456", "mileage": 1000,
                                           "year_of_production": 2020}, quote["quote_id"], "ua")
        dealer = [quote, (await lookup(api, tokens, "g1")(auto=True)).json()]
        dealer += [await read("a", path) for path in ("/api/submissions/g1", "/api/submissions/g1?light=1", "/api/submissions/my")]
        admin = (await read("admin", "/api/submissions/g1"))["submission"]
        # The two replies that send the car's record back without opening it: a scanned disc and a repeated Submit.
        priced = {k: v for k, v in (await db.submissions.find_one({"id": "g1"})).items() if k.startswith("tu_values")}
        await car(db, "g4", vin="TBC", make_name="", dealer_id="ua", idempotency_key="k9", **priced)
        dealer.append(await submission_builder.repeated("k9", None, {"id": "ua", "role": "dealer", "dealership_id": "DA"}))
        disc = await api.patch("/api/submissions/g4/license-disk", headers=auth(tokens["a"]),
                               json={"license_disk_data": f"%{VIN}%CA123456%"})
        assert disc.status_code == 200, disc.text
        dealer.append(disc.json())
        again = (await api.post("/api/kredo/tu-values", headers=auth(tokens["admin"]), json={"submission_id": "g2"})).json()

        out.add("2027-01")
        day["now"] = datetime(2026, 12, 28, 14, tzinfo=SAST)
        await car(db, "g3")
        await lookup(api, tokens, "g3")(auto=True)  # finds January's guide
        paid = len(asked)
        opened = (await lookup(api, tokens, "g1")(auto=True)).json()
        kept = await db.submissions.find_one({"id": "g1"})
        assert len(asked) == paid

        await db.submissions.update_one({"id": "g1"}, {"$unset": {"tu_values_adjusted": ""}})  # looked up before #1595
        older = (await read("admin", "/api/submissions/g1"))["submission"]["tu_values_adjusted"]
        await db.submissions.update_one({"id": "g1"}, {"$set": {"tu_values_trade": 1}})  # the kept answer is another one's
        other = (await read("admin", "/api/submissions/g1"))["submission"]["tu_values_adjusted"]
        return valued, dealer, admin, again, opened, kept, older, other

    valued, dealer, admin, again, opened, kept, older, other = run(monkeypatch, scenario)
    both = {"trade": 589900 + 46728, "retail": 589900 + 46728}
    assert valued["tu_values_adjusted"] == admin["tu_values_adjusted"] == again["adjusted"] == older == both and other is None
    assert all("589900" in str(dealer[i]) for i in (2, 4, 5, 6))
    for reply in dealer:
        assert "636628" not in str(reply) and "adjusted" not in str(reply).lower()
    assert opened["reused"] and opened["trade"] == kept["tu_values_trade"] == 589900 and kept["tu_values_guide"] == "2026-12"


def test_the_rules_hold_whoever_answers_for_transunion(monkeypatch):
    """TradeAPP moves from Kredo to TransUnion itself in 2027: only `tu_supplier.ask` changes. The newest guide, the
    variant picked and one payment per answer are kept by code that never sees the supplier."""
    from pathlib import Path

    from services import tu_supplier
    guides(monkeypatch, set())
    asked = []

    async def direct(*, guide, mm_code, **_):
        asked.append((guide, mm_code))
        found = mm_code or "35081410"  # the VIN alone is matched to another variant (#1591)
        price = {"35081410": 648800.0, "35081360": 584100.0}[found]
        return {}, {"trade": price, "retail": price, "estimated": False, "list_price": None, "adjusted": None,
                    "mm_code": found, "result_code": None, "result_description": None}

    monkeypatch.setattr(tu_supplier, "ask", direct)

    async def scenario(api, tokens, db):
        await car(db, "g1", mm_code="35081360")
        first = (await lookup(api, tokens, "g1")(auto=True)).json()
        return first, (await lookup(api, tokens, "g1")(auto=True)).json()

    first, again = run(monkeypatch, scenario)
    assert asked == [("2027-01", None), ("2027-01", "35081360")] and again["reused"]
    assert first["trade"] == again["trade"] == 584100 and first["guide"] == "2027-01"
    assert first["vin_vehicle"]["mm_code"] == "35081410"
    for rules in ("routes/market_values.py", "services/tu_guide.py", "services/tu_valuation.py"):
        assert "kredo_client" not in (Path(tu_supplier.__file__).parents[1] / rules).read_text("utf-8"), rules


def test_the_next_guide_is_not_tried_early_in_the_month_and_a_named_one_is_asked_for_as_it_is(monkeypatch):
    from services import tu_guide
    asked, day = guides(monkeypatch, {"2026-12", "2027-01"})
    day["now"] = datetime(2026, 12, 19, 23, tzinfo=SAST)

    async def scenario(api, tokens, db):
        await car(db, "g1")
        await lookup(api, tokens, "g1")(auto=True)
        day["now"] = datetime(2026, 12, 28, 9, tzinfo=SAST)
        await lookup(api, tokens, "g1")(guide_year=2026, guide_month=12)
        return await db.operations_settings.find_one({"id": tu_guide.ROW})

    assert run(monkeypatch, scenario) is None and asked == ["2026-12", "2026-12"]
    assert tu_guide._after("2026-12") == "2027-01" and tu_guide._after("2027-01") == "2027-02"
    assert tu_guide._after("2026-09") == "2026-10" and tu_guide._after("2026-11") == "2026-12"
