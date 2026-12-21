"""Golden test for the valuation PDF (ARCH-5 safety net): refactoring _build_valuation_pdf must not change a word
of what the dealer sees. Text is extracted page by page and compared with tests_docstore/golden/*.txt.
Regenerate deliberately after an intended change: UPDATE_GOLDEN=1 pytest tests_docstore/test_valuation_pdf_golden.py"""
import io
import os
import re
from pathlib import Path

import pytest

from test_api_core import URL, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
GOLDEN = Path(__file__).parent / "golden"

BASE = {"id": "g1", "reference": "TA-000123", "dealership_id": "DA", "dealer_id": "ua", "status": "priced",
        "year": 2019, "year_registered": 2019, "make_name": "Toyota", "model_name": "Corolla",
        "derivative_name": "1.8 Prestige CVT", "mileage": 84500, "colour": "White", "vin": "AHTBB3HE300012345",
        "engine_number": "2ZR1234567", "transmission": "Automatic", "fuel_type": "Petrol",
        "price": 185000, "price_notes": "Subject to inspection. Tyres at 50%.", "priced_at": "2026-11-20T10:00:00+00:00",
        "created_at": "2026-11-19T08:30:00+00:00", "submitted_by_name": "Ann A", "dealer_name": "Ann A",
        "company_name": "A Motors", "mechanical_condition": 8, "cosmetic_condition": 7, "interior_condition": 9,
        "history_condition": 8, "service_history": "Full Service History with Agents", "last_service_date": "2026-06-01",
        "last_service_mileage": 80000, "windscreen_condition": "Perfect", "accident_damage": False,
        "reconditioning_items": [{"category": "Tyres", "description": "Two front tyres", "amount_zar": 4200},
                                 {"category": "Paint", "description": "Rear bumper scuff <&>", "amount_zar": 1800}],
        "total_reconditioning_zar": 6000, "factory_warranty_status": "expired", "service_plan_status": "active",
        "photos": {}, "rim_size": 16}

CASES = {
    "dealer_priced": (BASE, [], False, None),
    "unseen_expired": ({**BASE, "id": "g2", "reference": "TA-000124", "unseen": True, "reconditioning_items": [],
                        "service_history": None}, [], True, None),
    "with_reports_and_covers": (
        {**BASE, "id": "g3", "reference": "TA-000125", "seeking_cover": True,
         "tu_values": {"trade": 170000, "retail": 205000, "market": 190000}},
        [{"type": "outvin_spec", "name": "Factory spec", "status": "delivered", "delivered_at": "2026-11-20T09:00:00+00:00",
          "result": {"options": ["Sunroof", "Leather"]}}],
        False,
        [{"id": "c1", "price_zar": 180000, "note": "Can collect Friday", "created_at": "2026-11-20T11:00:00+00:00",
          "agent_label": "Bob · B Motors"}]),
    "public_lead": ({"reference": "FB-P-000007", "year": 2018, "make_name": "VW", "model_name": "Polo", "derivative_name": None,
                     "mileage": 99000, "vin": None, "colour": "Blue", "price": 120000, "price_notes": None,
                     "priced_at": "2026-11-21T12:00:00+00:00", "status": "priced", "photos": {},
                     "submitted_by_name": "Thandi M", "dealer_name": "Thandi M", "company_name": "Private Seller"}, [], False, None),
}


def _text(pdf: bytes) -> str:
    import pdfplumber
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        pages = [p.extract_text() or "" for p in doc.pages]
    text = "\n\f\n".join(pages)
    # The render time and "N months ago" depend on today: the only things allowed to differ between runs.
    text = re.sub(r"Issued \d{1,2} [A-Z][a-z]{2} 20\d\d at \d\d:\d\d SAST", "Issued <now>", text)
    return re.sub(r"\b\d+ (day|week|month|year)s? ago\b", "<ago>", text)


@pytest.mark.parametrize("case", sorted(CASES))
def test_valuation_pdf_matches_golden(monkeypatch, case):
    sub, reports, expired, covers = CASES[case]

    async def scenario(api, tokens, db):
        import server
        return await server._build_valuation_pdf(dict(sub), reports=list(reports), expired=expired, cover_offers=covers)

    pdf = run(monkeypatch, scenario)
    assert pdf[:5] == b"%PDF-"
    got = _text(pdf)
    path = GOLDEN / f"valuation_{case}.txt"
    if os.environ.get("UPDATE_GOLDEN") or not path.exists():
        GOLDEN.mkdir(exist_ok=True)
        path.write_text(got, encoding="utf-8", newline="\n")
        if not os.environ.get("UPDATE_GOLDEN"):
            pytest.fail(f"golden file created: {path.name}; review it and re-run")
    assert got == path.read_text(encoding="utf-8")


def test_shared_header_keeps_full_colour_and_alpha_across_documents(tmp_path):
    from PIL import Image
    import pypdfium2 as pdfium
    from reportlab.pdfgen import canvas
    from pdf_valuation.render import _draw_logo, _encoded_logo

    # Use generated artwork so this also exercises the image path in backend-only CI.
    path = tmp_path / "logo.png"
    artwork = Image.new("RGBA", (60, 20), (20, 240, 100, 100))
    artwork.paste((240, 30, 10, 255), (10, 2, 17, 19))
    artwork.save(path)

    def raster(cached):
        buf = io.BytesIO()
        doc = canvas.Canvas(buf, pagesize=(100, 60))
        for x in (5, 15):
            doc.setFillColorRGB(0.2, 0.3, 0.4)
            doc.rect(0, 0, 100, 60, fill=1)
            if cached:
                stat = path.stat()
                image = _encoded_logo(str(path), stat.st_mtime_ns, stat.st_size)
                _draw_logo(doc, image, x, 10, 20)
            else:
                doc.drawImage(str(path), x, 10, width=60, height=20, mask="auto")
            doc.showPage()
        doc.save()
        with pdfium.PdfDocument(buf.getvalue()) as pdf:
            return [page.render(scale=2).to_pil().tobytes() for page in pdf]

    original = raster(False)
    assert original[0] != original[1]
    assert raster(True) == original
    assert raster(True) == original
