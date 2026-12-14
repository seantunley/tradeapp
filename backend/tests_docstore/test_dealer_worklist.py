"""Facet correctness and a synthetic first-page benchmark. Run from backend with PYTHONPATH=."""
import base64
import gzip
import json
import random
from statistics import median
from time import perf_counter

from core.dealer_worklist import worklist_page
from core.list_thumbnails import reuse_thumbnails


def test_page_counts_cover_the_window_before_status_filter():
    cars = [{"id": str(i), "status": "declined", "deal": {"done": None}} for i in range(41)]
    cars.extend([{"id": "sold", "deal": {"done": True}}, {"id": "lost", "deal": {"done": False}},
                 {"id": "withdrawn", "retracted": True}, {"id": "outside"}])
    first, metadata = worklist_page(cars, 44, "check", 0)
    second, last = worklist_page(cars, 44, "check", 40)
    assert first + second == [str(i) for i in range(41)]
    assert metadata["facets"] == {"all": 43, "progress": 41, "done": 1, "nodeal": 1, "check": 41}
    assert metadata["next_offset"] == 40 and metadata["total"] == 41 and metadata["truncated"]
    assert last["next_offset"] is None and not last["has_more"]
    assert worklist_page(cars, 44, "nodeal", 0)[0] == ["lost"]
    assert worklist_page(cars, 44, "done", 0)[0] == ["sold"]


def test_synthetic_first_page(repeats=1):
    rng = random.Random(586)
    source = [{"id": str(i), "reference": f"CAR-{i}", "status": "pending",
               "front_photo": "data:image/jpeg;base64," + base64.b64encode(rng.randbytes(8192)).decode()}
              for i in range(240)]
    sizes = {}
    for mode in ("original", "dealer", "admin queue", "admin home"):
        times = []
        for _ in range(repeats):
            start = perf_counter()
            fields = {}
            if mode == "dealer":
                ids, fields = worklist_page(source, 1000, "all", 0)
                selected = [source[int(sid)].copy() for sid in ids]
                reuse_thumbnails(selected, "front_photo", "application/json; thumbs=v1", "reader")
            else:
                selected = source[:{"original": 240, "admin queue": 40, "admin home": 4}[mode]]
            raw = json.dumps({"submissions": selected, **fields}, separators=(",", ":")).encode()
            wire = gzip.compress(raw, compresslevel=5)
            times.append((perf_counter() - start) * 1000)
        sizes[mode] = len(wire)
        print(f"{mode} | JSON {len(raw)} | gzip {len(wire)} | median {median(times):.2f} ms")
    assert sizes["dealer"] < sizes["original"] / 5
    assert sizes["admin queue"] < sizes["original"] / 5
    assert sizes["admin home"] < sizes["original"] / 50


if __name__ == "__main__":
    test_page_counts_cover_the_window_before_status_filter()
    test_synthetic_first_page(7)
