"""Bounded dealer list image reuse. Run directly from backend with PYTHONPATH=. for synthetic timings."""
import base64
import gzip
import json
import random
from statistics import median
from time import perf_counter

from core.list_thumbnails import reuse_thumbnails


PREFIX = "application/json; thumbs=v1"
IMAGE = "data:image/jpeg;base64,"


def test_only_exact_user_row_and_content_match():
    original = {"id": "one", "front_photo": IMAGE + "YQ=="}
    cold = original.copy()
    reuse_thumbnails([cold], "front_photo", PREFIX, "user")
    accept = PREFIX + "." + cold["thumbnail_key"]
    for user, change in (("other", {}), ("user", {"id": "two"}), ("user", {"front_photo": IMAGE + "Yg=="})):
        row = {**original, **change}
        reuse_thumbnails([row], "front_photo", accept, user)
        assert row["front_photo"] and row["thumbnail_key"] != cold["thumbnail_key"]
    for header in (None, "*/*", PREFIX + ".bad", accept + ".", PREFIX + (".f" + "0" * 31) * 97):
        row = original.copy()
        reuse_thumbnails([row], "front_photo", header, "user")
        assert row == original
    for image in (None, "", "https://example.com/test", IMAGE + "a" * (256 * 1024)):
        row = {**original, "front_photo": image}
        reuse_thumbnails([row], "front_photo", accept, "user")
        assert "thumbnail_key" not in row and row["front_photo"] == image


def test_image_window_bounds():
    for length, limit in [(100, 96), (256 * 1024, 16)]:
        rows = [{"id": str(i), "thumbnail": IMAGE.ljust(length, "a")} for i in range(100)]
        reuse_thumbnails(rows, "thumbnail", PREFIX, "user")
        assert all(row["thumbnail"] for row in rows)
        assert [i for i, row in enumerate(rows) if row.get("thumbnail_key")] == list(range(limit))


def test_synthetic_repeat_payload(repetitions=1):
    # Random bytes model compressed media. Only the list packing, JSON and gzip stages are timed.
    rng = random.Random(586)
    source = [{"id": str(i), "reference": f"TEST-{i}", "cover_count": i, "status": "pending",
               "front_photo": IMAGE + base64.b64encode(rng.randbytes(24 * 1024)).decode()} for i in range(24)]
    tagged = [row.copy() for row in source]
    reuse_thumbnails(tagged, "front_photo", PREFIX, "user")
    warm = ".".join([PREFIX, *(row["thumbnail_key"] for row in tagged)])
    headers = [("original", "*/*"), ("first", PREFIX), ("repeat", warm)]
    sizes = {}
    for name, header in headers:
        times = []
        for _ in range(repetitions):
            rows = [row.copy() for row in source]
            start = perf_counter()
            if name != "original":
                reuse_thumbnails(rows, "front_photo", header, "user")
            raw = json.dumps({"submissions": rows, "truncated": False}, separators=(",", ":")).encode()
            wire = gzip.compress(raw, compresslevel=5) if len(raw) >= 1024 else raw
            times.append((perf_counter() - start) * 1000)
        if name == "first":
            assert all(row["front_photo"] for row in rows)
        elif name == "repeat":
            assert all(row["front_photo"] is None for row in rows)
            assert [row["cover_count"] for row in rows] == list(range(24))
        sizes[name] = len(wire) + len(header)
        print(f"{name} | JSON {len(raw)} | gzip {len(wire)} | Accept {len(header)} | median {median(times):.2f} ms")
    assert sizes["repeat"] < sizes["original"] * 0.05
    assert sizes["first"] < sizes["original"] * 1.01


if __name__ == "__main__":
    test_only_exact_user_row_and_content_match()
    test_image_window_bounds()
    test_synthetic_repeat_payload(15)
