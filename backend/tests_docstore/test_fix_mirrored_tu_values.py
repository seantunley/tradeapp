"""#652: the clean-up finds only cars whose TransUnion fields are the second guide's copy, and puts back TransUnion's
newest priced answer the car still has (or removes the copy when there is none)."""
import importlib.util
import pathlib

_path = pathlib.Path(__file__).resolve().parents[1] / "scripts" / "fix_mirrored_tu_values.py"
_spec = importlib.util.spec_from_file_location("fix_mirrored_tu_values", _path)
fix = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fix)

MV = {"status": "ok", "trade_price_zar": 292093.0, "retail_price_zar": 339427.0, "fetched_at": "2026-12-08T19:08:00+00:00"}
COPIED = {"market_values": MV, "tu_values_trade": 292093.0, "tu_values_retail": 339427.0,
          "tu_values_fetched_at": MV["fetched_at"]}
PRICED = {"at": "2026-12-08T18:00:00+00:00", "trade": 285000.0, "retail": 321600.0, "list_price": 398400.0,
          "mm_code": "64027891"}


def test_only_the_copy_is_found():
    assert fix.mirrored(COPIED)
    # TransUnion written after the copy: its own time and figure
    assert not fix.mirrored({**COPIED, "tu_values_trade": 285000.0, "tu_values_fetched_at": "2026-12-08T20:00:00+00:00"})
    assert not fix.mirrored({**COPIED, "tu_values_fetched_at": "2026-12-08T20:00:00+00:00"})
    assert not fix.mirrored({**COPIED, "market_values": {**MV, "status": "error"}})


def test_the_newest_priced_transunion_answer_is_put_back():
    quote = {"trade": 280000, "retail": 318000, "list_price": 398400, "mm_code": "64027891",
             "fetched_at": "2026-12-07T09:00:00+00:00"}
    source, fields = fix.restored({**COPIED, "tu_values_attempt": PRICED}, quote)
    assert source == "latest TransUnion answer"
    assert fields == {"tu_values_trade": 285000.0, "tu_values_retail": 321600.0, "tu_values_list_price": 398400.0,
                      "tu_values_mm_code": "64027891", "tu_values_fetched_at": PRICED["at"]}
    # The latest answer had no price: the submission quote
    source, fields = fix.restored({**COPIED, "tu_values_attempt": {**PRICED, "trade": None, "retail": None,
                                                                   "list_price": None}}, quote)
    assert source == "submission quote" and fields["tu_values_trade"] == 280000.0


def test_the_stored_reply_then_nothing():
    raw = {"VehicleValueInfo": {"VehicleValue": {"TradePrice": "285000", "RetailPrice": "321600",
                                                 "NewListPrice": "0", "ListPrice": "398400", "VehicleCode": "64027891"}}}
    source, fields = fix.restored({**COPIED, "tu_values_raw": raw}, None)
    assert source == "stored TransUnion reply"
    assert (fields["tu_values_trade"], fields["tu_values_list_price"], fields["tu_values_mm_code"]) == \
        (285000.0, 398400.0, "64027891")
    source, fields = fix.restored(dict(COPIED), None)
    assert source.startswith("no TransUnion answer") and set(fields.values()) == {None}
