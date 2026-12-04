"""#263 / #264: the disc test set (fixtures/licence_discs.json), read by the server parser. Prints the hit rate per
field and fails on any miss. The app's parser reads the same file (mobile/__tests__/licenseDiskFixture.test.ts), so the
two can't drift apart unnoticed."""
import json
import re
from collections import Counter
from pathlib import Path

import pytest

from core.licence_disc_parser import standard_fields
from test_licence_disc import parse

FIXTURE = Path(__file__).parent / "fixtures" / "licence_discs.json"


def test_fixture_hit_rate_per_field():
    cases = json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]
    hits, totals, misses = Counter(), Counter(), []
    for case in cases:
        got = parse(case["raw"])
        for field, want in case["expected"].items():
            totals[field] += 1
            if got.get(field) == want:
                hits[field] += 1
            else:
                misses.append(f"{case['name']}: {field} = {got.get(field)!r}, expected {want!r}")
    print("\nserver parser, hit rate per field over %d discs:" % len(cases))
    for field in sorted(totals):
        print(f"  {field:15} {hits[field]:3}/{totals[field]:<3} {100 * hits[field] / totals[field]:5.1f}%")
    assert not misses, "\n".join(misses)


def _export():
    import importlib.util
    spec = importlib.util.spec_from_file_location("export_disc_fixture", Path(__file__).parents[1] / "scripts" / "export_disc_fixture.py")
    export = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(export)
    return export


def _cases():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]


BASE = next(c["raw"] for c in _cases() if c["name"] == "layout: the hand-written standard disc")


def test_export_is_disabled_without_privacy_approval():
    with pytest.raises(SystemExit, match="privacy review"):
        _export().main(["--limit", "1"])  # refused before any database is opened


def test_export_skips_anything_not_in_the_exact_layout():
    export = _export()
    for c in _cases():
        assert (export.mask(c["raw"]) is None) == (standard_fields(c["raw"]) is None), c["name"]
    for raw in (BASE.replace("%1234%", "%1234%EXTRA%"), BASE + "TAIL%", BASE.replace("%2025-08-31%", "%"), BASE[1:]):
        assert export.mask(raw) is None


def test_export_replaces_identifiers_by_shape_and_free_text_entirely():
    export = _export()
    shape = lambda v: re.sub(r"[A-Za-z]", "A", re.sub(r"\d", "9", v))  # noqa: E731
    for case in _cases():
        if standard_fields(case["raw"]) is None:
            continue
        before, after = parse(case["raw"]), parse(export.mask(case["raw"]))
        for k in ("vin", "engineNo", "licenseNumber", "registerNumber", "discNumber", "model"):
            if before.get(k):
                assert after.get(k) != before[k] and shape(after[k]) == shape(before[k]), (case["name"], k)
        assert after.get("expiryDate") == before.get("expiryDate")
        assert after.get("colour") == before.get("colour")  # every colour here is vocabulary
    # An identifier or a name inside free text, an identifier repeated in another field, a make on no list: all gone.
    raw = (BASE.replace("%LDV - single cab / LBV - enkelkajuit%", "%Sedan KTR552M / Sedan JOHN%")
           .replace("%NP200%", "%CA 482-913%").replace("%NISSAN%", "%ZORVEX%").replace("%White / Wit%", "%White / Smith%"))
    out = export.mask(raw).upper()
    for secret in ("KTR552M", "482", "913", "JOHN", "SMITH", "ZORVEX", "4021337KXRTW", "ADNCP2W14Z0123456", "HR16DE998877", "AB12CD34"):
        assert secret not in out, secret
    assert out.startswith("%MVL1CC") and out.endswith("%2025-08-31%") and out.count("%") == 15
    kept = export.mask(BASE).split("%")  # vocabulary stays: a known make, a colour, a body description
    assert (kept[8], kept[9], kept[11]) == ("LDV - single cab / LBV - enkelkajuit", "NISSAN", "White / Wit")


def test_make_on_no_list_is_read_by_position():
    d = parse("%MVL1CC01%1234%ABCD1234%1%1234567ABCDE%AB12CDGP%XYZ123A%Hatch back / Luikrug%ZORVEX%ZX5%Red / Rooi"
              "%LZZ12345678901234%ENG123456%2027-03-31%")
    assert (d["make"], d["model"], d["discNumber"], d["registration"]) == ("Zorvex", "ZX5", "1234567ABCDE", "XYZ123A")
    assert "dateOfTest" not in d  # not in the barcode
