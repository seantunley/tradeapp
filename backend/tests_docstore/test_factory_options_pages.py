"""#566 (review of #534): factory options over several pages, for each supplier: the count is what is listed, an area
heading repeats on the page its list runs onto, and a long code stays on one line."""
import asyncio
import io
import os
import re

import pytest

for _k, _v in (("JWT_SECRET", "test-only"), ("ADMIN_PASSWORD", "test-only"), ("DB_NAME", "unused"),
               ("DATABASE_URL", "postgresql://unused")):
    os.environ.setdefault(_k, _v)

LONG_CODE = "S5ACA-ZX9-2024"  # longer than the code column's usual width
WORDS = ["SEAT", "LEATHER TRIM", "ALLOY WHEEL", "HEADLAMP", "AIRBAG", "NAVIGATION SCREEN", "MIRROR", "ROOF RAIL"]


def options(n: int, kind: str) -> list:
    opts = [{"kind": kind, "code": f"C{i:03d}", "description": f"{WORDS[i % len(WORDS)]} OPTION {i:03d}"}
            for i in range(n)]
    opts[0]["code"] = LONG_CODE
    return opts + [
        dict(opts[5]),                                  # the same record twice: listed and counted once
        {"kind": kind, "code": "", "description": ""},  # an empty record: not listed, not counted
        {"kind": kind, "code": "U001", "description": "U001"},  # a code with no description
        {"kind": kind, "code": "C007", "description": ""},      # a code already listed with its description
    ]


def pages(sub) -> list:
    os.environ.pop("PDF_SEAL_P12_BASE64", None)
    import pdfplumber
    from pdf_valuation import build_valuation_pdf
    pdf = asyncio.run(build_valuation_pdf(sub, reports=[]))
    with pdfplumber.open(io.BytesIO(pdf)) as doc:
        return [re.sub(r"[ \t]+", " ", p.extract_text() or "") for p in doc.pages]


@pytest.mark.parametrize("field, kind", [("bimmer_spec", "SA"), ("mb_spec", "SA"), ("outvin_spec", "OPT")])
def test_many_options_over_several_pages(field, kind):
    n = 170
    sub = {"reference": "TA-000003", "year": 2021, "make_name": "Ford", "model_name": "Ranger", "mileage": 1,
           "vin": "AFAPXXMJ2PMP06306", "photos": {}, field: {"status": "ok", "make": "Ford", "options": options(n, kind)}}
    text = pages(sub)
    joined = "\n".join(text)
    assert f"{n + 1} options fitted" in joined  # 170 named + 1 unnamed; the repeat, the empty one and C007 not again
    assert "Fitted, no description from the manufacturer (1): U001" in joined
    assert "Grouped by TradeAPP from the option names" in joined
    assert joined.count("Option 005 C005") == 1
    # The long code is on one line, beside its description.
    assert re.search(rf"Seat Option 000 {re.escape(LONG_CODE)}", joined), "long code split"
    # Every area whose list crosses a page break is headed again on the next page.
    option_pages = [i for i, t in enumerate(text) if re.search(r"Option \d{3}", t)]
    assert len(option_pages) >= 2
    for i in option_pages[1:]:
        first = next(ln for ln in text[i].splitlines() if re.search(r"Option \d{3}|^[A-Z][a-z].*\(\d+\)$", ln))
        assert re.search(r"\(\d+\)$", first), f"page {i + 1} starts mid-list without its area heading: {first!r}"
