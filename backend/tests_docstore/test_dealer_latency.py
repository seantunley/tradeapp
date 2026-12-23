"""Release budgets for successful, warm dealer API journeys. Scheduled as a serial CI test.

No public host, external data, payment, provider or live user is involved. The separate
device timings still have to cover the gateway, transfers, image decoding and PDF paint.
"""
import base64
import io
import math
import os
import time

import pytest
from PIL import Image

from test_api_core import auth, run, URL
from test_cover_trust_report import active_cover
from test_market_snapshots import CAR, SITE, configure, observation

LIMIT_MS = {"market": 300, "give_cover": 300, "home": 250, "trust": 1000, "photo": 100, "session": 150, "login": 800}


class SlowSample(AssertionError):
    """Only a timing miss may take a second sample on a shared runner."""


def check_limits(measurements, summary=None):
    assert measurements.keys() == LIMIT_MS.keys()
    failures = []
    rows = ["### Warm dealer API timings (in-process, ms)", "",
            "| Request | Samples | p50 | p95 | Limit |", "|---|---:|---:|---:|---:|"]
    for name, limit in LIMIT_MS.items():
        values = sorted(measurements[name])
        assert len(values) >= 20 and all(math.isfinite(x) and x >= 0 for x in values), name
        p95 = values[math.ceil(len(values) * 0.95) - 1]
        rows.append(f"| {name} | {len(values)} | {values[(len(values)-1)//2]:.1f} | {p95:.1f} | {limit} |")
        if p95 >= limit:
            failures.append(f"{name} p95 {p95:.1f} ms exceeded the {limit} ms budget")
    print("\n".join(rows))
    if summary:
        with open(summary, "a", encoding="utf-8") as report:
            report.write("\n".join(rows) + "\n\n")
    if failures:
        raise SlowSample(failures)


def test_gate_rejects_regression_and_incomplete_data(tmp_path):
    samples = {name: [1] * 20 for name in LIMIT_MS}
    samples["market"][-2:] = [300, 450]
    with pytest.raises(SlowSample, match="market p95"):
        check_limits(samples, tmp_path / "timings.md")
    assert "| market | 20 | 1.0 | 300.0 | 300 |" in (tmp_path / "timings.md").read_text()
    samples["market"] = [1] * 19
    with pytest.raises(AssertionError):
        check_limits(samples)


@pytest.mark.skipif(not URL, reason="Requires disposable PostgreSQL")
def test_dealer_api_latency(monkeypatch):
    import asyncio
    from core import photo_store, scale_store
    from services import home_rollups, market_snapshots

    configure(monkeypatch)
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await active_cover(db)
        # The covered car moves to Given. Keep a separate eligible car in Waiting for its latency budget.
        from test_api_core import RECENT
        await db.submissions.insert_one({"id": "sub-waiting", "reference": "TA-10", "dealership_id": "DB",
                                         "dealer_id": "ub", "status": "pending", "year": 2020,
                                         "make_name": "VW", "model_name": "Polo", "created_at": RECENT})
        buf = io.BytesIO()
        Image.new("RGB", (1024, 768), "silver").save(buf, "JPEG")
        jpeg = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
        media = await photo_store.prepare({"photos": {"front": jpeg}})
        await photo_store.put("sub-b", media)
        digest = media["set"]["photos"]["slots"]["front"]["display"]["key"].split("/")[-1]
        # The tile reads the car's own year first (#1483): the search it keeps.
        advert = observation(time.time())
        advert["listings"][0]["variant"] = "Corolla 1.8 Prestige"  # an exact match, so one read answers the tile
        await market_snapshots.save(SITE, "Toyota", "Corolla", CAR._replace(year_from=2020, year_to=2020), advert)
        agent = auth(tokens["a"])
        owner = auth(tokens["b"])
        paths = {
            "market": ("/api/live-listings?source=autotrader&make=Toyota&model=Corolla&year=2019&year_to=2021"
                       "&fuel=Petrol&transmission=Manual&derivative=1.8%20Prestige&card=1&card_year=2020", agent),
            "give_cover": ("/api/cover/submissions?worklist=1&personal=1&window=40", agent),
            "home": ("/api/dealer/home-analytics", owner),
            "trust": ("/api/cover/submissions/sub-b/trust-report.pdf", agent),
            "photo": (f"/api/submissions/sub-b/photos/{digest}", owner),
            "session": ("/api/auth/me?startup=1", owner),
        }
        async def measure():
            samples = {name: [] for name in LIMIT_MS}
            for i in range(21):
                for name, (path, headers) in paths.items():
                    start = time.perf_counter()
                    response = await api.get(path, headers=headers)
                    elapsed = (time.perf_counter() - start) * 1000
                    assert response.status_code == 200 and response.content, (name, response.status_code)
                    if name == "market":
                        assert response.json().get("local_observation") and response.json()["status"] == "ok"
                    elif name == "trust":
                        assert response.content.startswith(b"%PDF")
                    elif name == "give_cover":
                        assert [card["id"] for card in response.json()["submissions"]] == ["sub-waiting"]
                    elif name == "photo":
                        assert response.headers["content-type"].startswith("image/")
                    if i:
                        samples[name].append(elapsed)
            # Login runs last. Its session lifecycle must not affect the grants above.
            for _ in range(20):
                start = time.perf_counter()
                response = await api.post("/api/auth/login", json={"email": "a@example.com", "password": "Correct-Horse-1"})
                samples["login"].append((time.perf_counter() - start) * 1000)
                assert response.status_code == 200 and response.json().get("token")
                await asyncio.sleep(0)
            check_limits(samples, os.getenv("GITHUB_STEP_SUMMARY"))

        try:
            try:
                await measure()
            except SlowSample:
                # Keep both readings in the summary. Never retry a broken response or missing series.
                await measure()
        finally:
            await home_rollups.close()
            await scale_store.close()

    run(monkeypatch, scenario)
