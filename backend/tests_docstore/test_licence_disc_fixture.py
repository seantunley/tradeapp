"""#263 / #264: the disc test set (fixtures/licence_discs.json), read by the server parser. Prints the hit rate per
field and fails on any miss. The app's parser reads the same file (mobile/__tests__/licenseDiskFixture.test.ts), so the
two can't drift apart unnoticed."""
import json
import re
from collections import Counter
from pathlib import Path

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


def test_export_masks_identifiers_and_keeps_their_shape():
    import importlib.util
    spec = importlib.util.spec_from_file_location("export_disc_fixture", Path(__file__).parents[1] / "scripts" / "export_disc_fixture.py")
    export = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(export)
    shape = lambda v: re.sub(r"[A-Za-z]", "A", re.sub(r"\d", "9", v))  # noqa: E731
    for case in json.loads(FIXTURE.read_text(encoding="utf-8"))["cases"]:
        before, after = parse(case["raw"]), parse(export.mask(case["raw"]))
        for k in ("vin", "engineNo", "licenseNumber", "registerNumber", "discNumber"):
            if before.get(k):
                assert after.get(k) != before[k] and shape(after[k]) == shape(before[k]), (case["name"], k)
        for k in ("make", "model", "colour", "description", "expiryDate"):
            assert after.get(k) == before.get(k), (case["name"], k)


def test_make_on_no_list_is_read_by_position():
    d = parse("%MVL1CC01%1234%ABCD1234%1%1234567ABCDE%AB12CDGP%XYZ123A%Hatch back / Luikrug%ZORVEX%ZX5%Red / Rooi"
              "%LZZ12345678901234%ENG123456%2027-03-31%")
    assert (d["make"], d["model"], d["discNumber"], d["registration"]) == ("Zorvex", "ZX5", "1234567ABCDE", "XYZ123A")
    assert "dateOfTest" not in d  # not in the barcode
