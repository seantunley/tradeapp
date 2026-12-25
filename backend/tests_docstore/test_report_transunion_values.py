"""#652: the Trust Report's Market Values are the car's TransUnion values, the same as the app shows, never the
supplier's second price guide; and, like the app (#571), no current value when TransUnion's latest answer had none."""
import asyncio
import io
import os
import re

for _k, _v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
               ("DATABASE_URL", "postgresql://unused")):
    os.environ.setdefault(_k, _v)

CAR = {"reference": "TA-000004", "year": 2021, "make_name": "Volkswagen", "model_name": "Polo", "mileage": 40000,
       "vin": "AAVZZZAWZMU000001", "photos": {},
       # the second guide, as fetched on first open: never printed
       "market_values": {"status": "ok", "trade_price_zar": 292093, "retail_price_zar": 339427,
                         "new_list_price_zar": 398400, "mm_code": "64027891", "fetched_at": "2026-12-08T19:08:00+00:00"},
       # TransUnion, as the app shows it
       "tu_values_trade": 285000, "tu_values_retail": 321600, "tu_values_list_price": 398400,
       "tu_values_mm_code": "64027891", "tu_values_fetched_at": "2026-12-08T18:00:00+00:00",
       "tu_values_valued_key": "k1"}


def text(sub) -> str:
    os.environ.pop("PDF_SEAL_P12_BASE64", None)
    import pdfplumber
    from pdf_valuation import build_valuation_pdf
    pdf = asyncio.run(build_valuation_pdf(sub, reports=[]))
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return re.sub(r"[ \t]+", " ", "\n".join(p.extract_text() or "" for p in doc.pages))


def test_the_report_prints_transunions_values_not_the_second_guides():
    out = text(dict(CAR))
    assert out.count("R 285 000") == 2 and out.count("R 321 600") == 2  # the front page's facts, and the value line
    assert "WHERE THE VALUE SITS" in out
    assert "New list price R398,400.00" in out and "M&M code 64027891" in out
    assert "292,093" not in out and "339,427" not in out


def test_no_transunion_values_no_section():
    car = {k: v for k, v in CAR.items() if not k.startswith("tu_values")}
    out = text(car)
    assert "MARKET VALUES" not in out and "WHERE THE VALUE SITS" not in out and "292,093" not in out


def test_a_newer_answer_without_a_price_shows_no_current_value_and_labels_the_older_one():
    """As the app (#571): the same details priced before and not now."""
    car = {**CAR, "tu_values_attempt": {"key": "k1", "at": "2026-12-08T20:00:00+00:00", "trade": None, "retail": None,
                                        "list_price": None, "mm_code": "64027891", "result_code": "MSG040"}}
    out = text(car)
    assert "TransUnion trade No current value" in out
    assert "WHERE THE VALUE SITS" not in out and "R 285 000" not in out  # never on the front page as today's value
    assert "Earlier TransUnion value R285,000.00 trade · R321,600.00 retail" in out
    assert "TransUnion recognises these details but hasn't published trade or retail values yet." in out


def test_no_earlier_price_is_worded_as_these_details_as_the_app_does():
    car = {k: v for k, v in CAR.items() if k not in ("tu_values_trade", "tu_values_retail")}
    car["tu_values_attempt"] = {"key": "k2", "at": "2026-12-08T20:00:00+00:00", "trade": None, "retail": None,
                                "list_price": None, "mm_code": "[]", "result_code": "MSG039"}
    out = text(car)
    # MSG039 is "no vehicle code linked to the input": a VIN and registration TransUnion couldn't match (#702)
    assert "TransUnion couldn't match this VIN and registration to a vehicle. Check both against the licence disc." in out
    assert "Previous details" not in out and "aren't in TransUnion's catalogue" not in out


def test_corrected_details_that_transunion_cant_match():
    car = {**CAR, "tu_values_attempt": {"key": "k2", "at": "2026-12-08T20:00:00+00:00", "trade": None,
                                        "retail": None, "list_price": None, "mm_code": "[]", "result_code": "MSG039"}}
    out = text(car)
    assert "Previous details R285,000.00 trade" in out
    assert "TransUnion couldn't match the corrected VIN and registration to a vehicle." in out
