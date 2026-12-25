"""#1037: the Trust Report's condition block is the dealer's word, the four areas and the recorded facts, never a score."""
import asyncio
import io
import os
import re

import pytest

for _k, _v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
               ("DATABASE_URL", "postgresql://unused")):
    os.environ.setdefault(_k, _v)

CAR = {"reference": "TA-000005", "year": 2019, "make_name": "Volkswagen", "model_name": "Polo", "mileage": 180000,
       "vin": "AAVZZZAWZKU000001", "photos": {}, "overall_condition": "Very good", "mechanical_condition": 9,
       "cosmetic_condition": 6, "interior_condition": 3, "history_condition": 9}
MARKS = [{"panel": "front_bumper", "state": "Scratches", "recon_zar": 1800},
         {"panel": "left_front_rim", "state": "Kerb rash"},
         {"panel": "roof", "microns": 110},                      # a paint reading, not a fault
         {"panel": "engine", "state": "No issues found"},        # an all-clear
         {"panel": "detail_valet", "state": "Required"}]         # a service, not a fault


def text(sub) -> str:
    os.environ.pop("PDF_SEAL_P12_BASE64", None)
    import pdfplumber
    from pdf_valuation import build_valuation_pdf
    pdf = asyncio.run(build_valuation_pdf(dict(sub), reports=[]))
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return re.sub(r"[ \t]+", " ", "\n".join(p.extract_text() or "" for p in doc.pages[1:]))


def test_the_dealers_word_the_areas_and_no_score():
    out = text(CAR)
    assert "Very good" in out and "As rated by the dealer" in out
    for row in ("Mechanical Good", "Cosmetic Fair", "Interior Poor", "General Good", "Faults marked None marked",
                "Reconditioning None listed"):
        assert row in out, row
    assert "/ 10" not in out and "%)" not in out


def test_faults_and_the_recon_total_are_in_the_block():
    out = text({**CAR, "marked_panels": MARKS, "reconditioning_items": [{"category": "Tyres", "amount_zar": 1800},
                                                                        {"category": "Valet", "amount_zar": 950}]})
    assert "Faults marked 2, listed above" in out
    assert "Reconditioning R2,750.00" in out


def test_a_car_without_a_word_gets_no_made_up_headline():
    out = text({k: v for k, v in CAR.items() if k != "overall_condition"})
    assert "Overall condition" not in out and "As rated by the dealer" not in out and "Cosmetic Fair" in out


def test_a_car_nobody_rated_is_not_said_to_have_no_faults():
    out = text({k: v for k, v in CAR.items() if not k.endswith("_condition")})
    assert "Accident damage None" in out
    assert "Faults marked" not in out and "Reconditioning" not in out


def test_an_unseen_car_has_no_condition_block():
    assert "CONDITION ASSESSMENT" not in text({**CAR, "unseen": True})


def test_invalid_stored_marks_are_not_counted_as_none():
    """The panel sections are left out for invalid marks, so the block doesn't say the car has none."""
    assert "Faults marked" not in text({**CAR, "marked_panels": [{"panel": "spoiler", "state": "Dents"}]})


@pytest.mark.parametrize("score, word", [(1, "Poor"), (3, "Poor"), (4, "Fair"), (6, "Fair"), (7, "Good"), (10, "Good")])
def test_the_area_words_use_the_apps_cut_offs(score, word):
    from models.submission import area_word
    assert area_word(score) == word
