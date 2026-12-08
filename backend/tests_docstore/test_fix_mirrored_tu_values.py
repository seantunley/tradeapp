"""#652 (review of #653): the clean-up classes every car with TransUnion figures, puts back TransUnion's newest datable
answer with the inputs it was for, never stamps an unknown time, lists what it can't decide, and writes only while
nothing changed (compare-and-set on the figures and their provenance)."""
import importlib.util
import json
import os
import pathlib

import pytest

from test_api_core import URL, run

_path = pathlib.Path(__file__).resolve().parents[1] / "scripts" / "fix_mirrored_tu_values.py"
_spec = importlib.util.spec_from_file_location("fix_mirrored_tu_values", _path)
fix = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fix)
db_test = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")

MV = {"status": "ok", "trade_price_zar": 292093.0, "retail_price_zar": 339427.0, "new_list_price_zar": 398400.0,
      "mm_code": "64027891", "fetched_at": "2026-12-08T19:08:00+00:00"}
COPIED = {"market_values": MV, "tu_values_trade": 292093.0, "tu_values_retail": 339427.0,
          "tu_values_list_price": 398400.0, "tu_values_mm_code": "64027891", "tu_values_fetched_at": MV["fetched_at"]}
QUOTE = {"id": "q1", "vin": "WVWZZZAWZKU000001", "plate": "CA123456", "mileage": 180000, "manufacture_year": 2019,
         "condition": "G", "guide_year": None, "guide_month": None, "trade": 285000, "retail": 321600,
         "list_price": 398400, "mm_code": "64027891", "fetched_at": "2026-12-08T19:06:45+00:00"}
RAW = {"VehicleValueInfo": {"VehicleValue": {"TradePrice": "280000", "RetailPrice": "318000", "NewListPrice": "0",
                                             "ListPrice": "398400", "VehicleCode": "64027891"}}}
MINE = ["c-quote", "c-raced", "c-genuine", "c-ambiguous"]  # the cars this test adds (the app's fixture adds others)
NO_PRICE = {"key": "k-now", "at": "2026-12-08T20:00:00+00:00", "trade": None, "retail": None, "list_price": None}


def test_the_quote_key_is_built_as_the_app_builds_a_key():
    import os
    for k, v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
                 ("DATABASE_URL", "postgresql://unused")):
        os.environ.setdefault(k, v)
    from routes.market_values import TUValuesRequest, _tu_key
    payload = TUValuesRequest(vin=QUOTE["vin"], reg=QUOTE["plate"])
    assert fix.quote_key(QUOTE) == _tu_key(QUOTE["vin"], QUOTE["plate"], 180000, 2019, "G", payload)


def test_a_copy_gets_the_quote_back_with_its_key_and_time():
    kind, why, fields = fix.classify(dict(COPIED), QUOTE)
    assert (kind, why) == ("copy", "submission quote")
    assert fields == {"tu_values_trade": 285000.0, "tu_values_retail": 321600.0, "tu_values_list_price": 398400.0,
                      "tu_values_mm_code": "64027891", "tu_values_fetched_at": QUOTE["fetched_at"],
                      "tu_values_valued_key": fix.quote_key(QUOTE)}


def test_a_newer_priced_answer_wins_over_the_quote():
    attempt = {"key": "k-now", "at": "2026-12-08T20:00:00+00:00", "trade": 283000, "retail": 320000,
               "list_price": 398400, "mm_code": "64027891"}
    kind, why, fields = fix.classify({**COPIED, "tu_values_attempt": attempt}, QUOTE)
    assert why == "latest TransUnion answer" and fields["tu_values_valued_key"] == "k-now"
    assert fields["tu_values_fetched_at"] == attempt["at"]


def test_a_stored_reply_is_never_given_a_later_no_price_answers_time():
    """The stored reply is the last priced lookup; the latest answer had no price. Its time is unknown, so none."""
    car = {**COPIED, "tu_values_raw": RAW, "tu_values_attempt": NO_PRICE, "tu_values_valued_key": "k-then",
           "tu_values_last_attempt_at": NO_PRICE["at"]}
    kind, why, fields = fix.classify(car, None)
    assert kind == "copy" and why.startswith("stored TransUnion reply")
    assert fields["tu_values_fetched_at"] is None and fields["tu_values_valued_key"] == "k-then"
    assert (fields["tu_values_trade"], fields["tu_values_list_price"]) == (280000.0, 398400.0)


def test_a_quote_and_a_different_stored_reply_are_listed_not_guessed():
    kind, why, fields = fix.classify({**COPIED, "tu_values_raw": RAW, "tu_values_attempt": NO_PRICE}, QUOTE)
    assert kind == "ambiguous" and fields is None


def test_an_exact_copy_is_a_copy_even_when_both_guides_agree_on_prices():
    """Re-review of #653: the copy is checked first. The guide's prices equal TransUnion's, but its date (and the
    missing key) are the guide's: it is restored, not certified."""
    agree = {**MV, "trade_price_zar": 285000.0, "retail_price_zar": 321600.0}
    car = {**COPIED, "market_values": agree, "tu_values_trade": 285000.0, "tu_values_retail": 321600.0}
    kind, why, fields = fix.classify(car, QUOTE)
    assert (kind, why) == ("copy", "submission quote")
    assert fields["tu_values_fetched_at"] == QUOTE["fetched_at"] and fields["tu_values_valued_key"] == fix.quote_key(QUOTE)


def test_the_same_prices_with_another_date_or_mm_code_are_uncertain_not_genuine():
    genuine = {**COPIED, "tu_values_trade": 285000.0, "tu_values_retail": 321600.0,
               "tu_values_fetched_at": QUOTE["fetched_at"]}
    assert fix.classify(genuine, QUOTE)[0] == "genuine"
    assert fix.classify({**genuine, "tu_values_fetched_at": "2026-12-01T00:00:00+00:00"}, QUOTE)[0] == "uncertain"
    assert fix.classify({**genuine, "tu_values_mm_code": "99999999"}, QUOTE)[0] == "uncertain"


def test_no_source_removes_the_copy_and_a_stale_input_key():
    kind, _why, fields = fix.classify({**COPIED, "tu_values_valued_key": "an-earlier-lookup"}, None)
    assert kind == "copy" and set(fields) == {*fix.FIELDS, "tu_values_valued_key"} and set(fields.values()) == {None}


def test_genuine_unexplained_and_copies_without_a_trade():
    assert fix.classify({**COPIED, "tu_values_trade": 285000.0, "tu_values_retail": 321600.0,
                         "tu_values_fetched_at": QUOTE["fetched_at"]}, QUOTE)[0] == "genuine"
    # a copy from an earlier fetch of the guide, since replaced: not provable, listed
    older = {**COPIED, "market_values": {**MV, "fetched_at": "2026-12-09T08:00:00+00:00", "trade_price_zar": 1.0}}
    assert fix.classify(older, QUOTE)[0] == "unexplained"
    # the guide had no trade figure: the copy wrote none, and is still found
    no_trade = {**COPIED, "market_values": {**MV, "trade_price_zar": None}, "tu_values_trade": None}
    assert fix.classify(no_trade, QUOTE)[:2] == ("copy", "submission quote")
    assert fix._price(float("nan")) is None and fix._price(-5) is None and fix._price("0") is None


@db_test
def test_apply_writes_copies_only_backs_them_up_and_yields_to_a_change_meanwhile(monkeypatch, tmp_path):
    backup = tmp_path / "backup.jsonl"

    async def scenario(api, tokens, db):
        await db.tu_lookup_log.insert_one(dict(QUOTE))
        await db.submissions.insert_many([
            {"id": "c-quote", "reference": "TA-1", **COPIED, "tu_quote_id": "q1"},
            {"id": "c-raced", "reference": "TA-2", **COPIED, "tu_quote_id": "q1", "tu_values_attempt": NO_PRICE},
            {"id": "c-genuine", "reference": "TA-3", **COPIED, "tu_values_trade": 285000.0,
             "tu_values_retail": 321600.0, "tu_values_fetched_at": QUOTE["fetched_at"], "tu_quote_id": "q1"},
            {"id": "c-ambiguous", "reference": "TA-4", **COPIED, "tu_quote_id": "q1", "tu_values_raw": RAW}])
        real = fix.classify

        def racing(sub, quote):  # a TransUnion answer lands on TA-2 between the read and the write
            if sub["id"] == "c-raced":
                racing.pending = True
            return real(sub, quote)
        racing.pending = False
        monkeypatch.setattr(fix, "classify", racing)
        real_update = type(db.submissions).update_one

        async def update_one(self, flt, update, *a, **k):
            if racing.pending and flt.get("id") == "c-raced":
                racing.pending = False
                await real_update(self, {"id": "c-raced"}, {"$set": {"tu_values_attempt.at": "2026-12-08T21:00:00+00:00"}})
            return await real_update(self, flt, update, *a, **k)
        monkeypatch.setattr(type(db.submissions), "update_one", update_one)
        dry = await fix.fix(db, apply=False, log=lambda *_: None)
        out = await fix.fix(db, apply=True, backup=str(backup), log=lambda *_: None)
        cars = {c["id"]: c for c in await db.submissions.find({"id": {"$in": MINE}}, {"_id": 0}).to_list(None)}
        return dry, out, cars

    dry, out, cars = run(monkeypatch, scenario)
    assert dry["written"] == 0 and dry["copies"] == 2
    assert out["written"] == 1 and out["changed_meanwhile"] == 1
    assert [r[:2] for r in out["review"]] == [("TA-4", "ambiguous")]
    assert cars["c-quote"]["tu_values_trade"] == 285000.0 and cars["c-quote"]["tu_values_valued_key"] == fix.quote_key(QUOTE)
    assert cars["c-raced"]["tu_values_trade"] == 292093.0     # left alone: TransUnion answered meanwhile
    assert cars["c-genuine"]["tu_values_trade"] == 285000.0   # untouched
    assert cars["c-ambiguous"]["tu_values_trade"] == 292093.0  # listed, not written
    assert len(cars) == 4 and all(c["market_values"] == MV for c in cars.values())  # the guide's data never changes
    lines = [json.loads(x) for x in backup.read_text().splitlines()]
    assert sorted(x["id"] for x in lines) == ["c-quote", "c-raced"]
    assert {x["before"]["tu_values_trade"] for x in lines} == {292093.0}
    if os.name == "posix":
        assert backup.stat().st_mode & 0o777 == 0o600  # sensitive: owner only
