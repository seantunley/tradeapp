"""Factory options in the Trust Report: grouped by area, readable capitals, codes kept, the supplier's model wording
(owner, 8 December 2026)."""
import asyncio
import io
import os
import re

for _k, _v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
               ("DATABASE_URL", "postgresql://unused")):
    os.environ.setdefault(_k, _v)


def _text(sub) -> str:
    os.environ.pop("PDF_SEAL_P12_BASE64", None)
    import pdfplumber
    from pdf_valuation import build_valuation_pdf
    pdf = asyncio.run(build_valuation_pdf(sub, reports=[]))
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return re.sub(r"[ \t]+", " ", "\n".join(p.extract_text() or "" for p in doc.pages))


def test_options_are_grouped_by_area_with_their_codes():
    opts = [{"kind": "OPT", "code": c, "description": d} for c, d in (
        ("a4dab0", "HEATED SEATS - DRIVERS/PASSENGERS"), ("a1kab0", "WITH REAR MUDFLAPS"),
        ("a7aa10", "WITH ASSISTED CONVENTIONAL TAILGATE"), ("a3bb00", "LANE KEEPING AID"),
        ("a2eak0", "ACC MEDIA HUB 2XUSB+AU+SD SLOT"), ("a2xac0", "ID PLATE - UK"), ("a9zz00", "18IN ALLOY WHEELS"),
        ("000zh0", "000zh0"))] + ["not an option"]
    sub = {"reference": "TA-000002", "year": 2021, "make_name": "Ford", "model_name": "Ranger", "mileage": 1,
           "vin": "AFAPXXMJ2PMP06306", "photos": {},
           "outvin_spec": {"status": "ok", "make": "Ford", "model": "RANGER TKE RANGER 2011-",
                           "production_date": "2021-05-06", "drive_type": "rwd", "colour": "SEA GREY (METALLIC)",
                           "options": opts}}
    text = _text(sub)
    assert "FORD FACTORY OPTIONS" in text and "8 options fitted" in text
    assert "RANGER TKE RANGER 2011" in text          # the supplier's wording, not re-cased
    assert "Built 6 May 2021" in text and "Drive RWD" in text and "Colour Sea Grey (Metallic)" in text
    order = [text.index(h) for h in ("Safety and driver assistance (1)", "Technology and entertainment (1)",
                                     "Interior (1)", "Exterior (3)", "Other equipment (1)")]
    assert order == sorted(order)
    exterior = text[text.index("Exterior (3)"):text.index("Other equipment")]
    assert "With Assisted Conventional Tailgate a7aa10" in exterior  # "assisted" is not driver assistance
    assert "18in Alloy Wheels a9zz00" in exterior
    assert "Heated Seats - Drivers/Passengers a4dab0" in text
    assert "Acc Media Hub 2XUSB+AU+SD Slot a2eak0" in text and "ID Plate - UK a2xac0" in text
    assert "Fitted, no description from the manufacturer (1): 000zh0" in text
    assert not re.search(r"bOPTb", text) and "Kind" not in text  # no per-row kind column
