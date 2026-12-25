"""#1546: the Trust Report opens on a photo page with the car's key facts and the seal, then where the value sits."""
import asyncio
import base64
import io
import os
from concurrent.futures import ThreadPoolExecutor

import pytest

for _k, _v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
               ("DATABASE_URL", "postgresql://unused")):
    os.environ.setdefault(_k, _v)

CAR = {"reference": "TA-000777", "year": 2021, "make_name": "Volkswagen", "model_name": "Polo", "derivative_name": "1.0 TSI Life",
       "mileage": 40000, "colour": "Blue", "vin": "AAVZZZAWZMU000001", "photos": {}, "overall_condition": "Good",
       "service_history": "Partial Service History", "dealer_name": "Ann A", "company_name": "A Motors",
       "dealer_phone": "0820107654", "dealer_email": "private@example.com",
       "marked_panels": [{"panel": "bonnet", "state": "Dents", "recon_zar": 2500}],
       "reconditioning_items": [{"category": "Bodywork", "amount_zar": 2500}],
       "tu_values_trade": 285000, "tu_values_retail": 321600}


def _photo() -> str:
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (640, 480), (30, 90, 200)).save(buf, "JPEG")
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def pages(sub: dict, **more) -> list:
    import pdfplumber
    from pdf_valuation import build_valuation_pdf
    os.environ.pop("PDF_SEAL_P12_BASE64", None)
    pdf = asyncio.run(build_valuation_pdf(dict(sub), reports=[], **more))
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return [p.extract_text() or "" for p in doc.pages]


def test_the_front_page_carries_the_car_and_its_key_facts():
    front, inside, *_ = pages({**CAR, "photos": {"front": _photo()}})
    for text in ("TradeApp Trust Report", "2021 VOLKSWAGEN POLO", "1.0 TSI Life · 40 000 km · Blue", "TA-000777", "R 285 000",
                 "R 321 600", "Good", "Partial Service History", "R 2 500", "Requested by Ann A, A Motors", "Page 1 of"):
        assert text in front, text
    assert "WHERE THE VALUE SITS" in inside and "BODY PANELS" in inside and "PHOTOS" in inside
    assert "Digitally sealed" not in front  # no certificate here, so nothing says it is sealed
    assert "private@example.com" not in front and "0820107654" not in front


def test_the_front_page_never_prints_a_cover_or_the_offer():
    covers = [{"dealership": "Bidder Motors", "person": "Bob", "placed_at": "2026-12-01T00:00:00+00:00", "status": "Active",
               "price_zar": 654321}]
    front, *_ = pages(CAR, cover_offers=covers, dealer_file=True, offer_zar=249123)
    assert "654" not in front and "Bidder" not in front and "249" not in front
    assert "CONFIDENTIAL — DEALER USE ONLY" in front


def test_an_estimate_is_never_called_transunions():
    car = {k: v for k, v in CAR.items() if not k.startswith("tu_values")}
    front, inside, *_ = pages({**car, "value_estimate": {"trade": 250000, "retail": 290000}}, cover_agent=True)
    assert "Estimated trade" in front and "R 250 000" in front and "TransUnion" not in front
    assert "WHERE THE VALUE SITS" not in inside


def test_banners_take_their_room_from_the_photo():
    front, *_ = pages({**CAR, "unseen": True, "photos": {"front": _photo()}}, expired=True)
    order = [front.index(text) for text in ("2021 VOLKSWAGEN POLO", "VALUATION EXPIRED", "VEHICLE UNSEEN", "Requested by")]
    assert order == sorted(order)
    assert "Overall condition" not in front and "Faults marked" not in front


@pytest.mark.parametrize("trade, retail", [(285000, 285000), (285000, 286000), (300000, 280000), (1, 5000000)])
def test_the_value_line_takes_any_pair(trade, retail):
    _, inside, *_ = pages({**CAR, "tu_values_trade": trade, "tu_values_retail": retail})
    assert "TransUnion trade" in inside and "TransUnion retail" in inside


def test_reports_built_at_once_keep_their_own_words():
    """The heading face is shared by every build; its letters are kept per document."""
    names = ["Polo", "Quantum XR", "Jimny GLX", "Fortuner"]
    with ThreadPoolExecutor(4) as pool:
        built = list(pool.map(lambda name: pages({**CAR, "model_name": name})[0], names))
    for name, front in zip(names, built):
        assert f"2021 VOLKSWAGEN {name.upper()}" in front
