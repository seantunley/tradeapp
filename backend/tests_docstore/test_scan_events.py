"""#261: scan events. Signed-in users only, a closed set of checked fields (nothing else is stored), capped per user;
admins read the success rate for the last 7 and 30 days."""
from datetime import datetime, timedelta, timezone

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
GOOD = {"result": "live", "ms_to_result": 1800, "platform": "android", "browser": "Chrome 131", "stream": "1920x1080"}


def test_record_validate_and_cap(monkeypatch):
    import routes.scan_events as scan_events
    monkeypatch.setattr(scan_events, "PER_HOUR", 3)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        anon = (await api.post("/api/scan-events", json=GOOD)).status_code
        ok = [(await api.post("/api/scan-events", headers=a, json=body)).status_code
              for body in (GOOD, {"result": "manual", "ms_to_result": None, "platform": "web", "browser": None, "stream": None})]
        bad = [(await api.post("/api/scan-events", headers=a, json={**GOOD, **change})).status_code for change in (
            {"vin": "AHTKB3CD702614573"}, {"result": "great"}, {"platform": "windows"}, {"browser": "x" * 61},
            {"browser": "<script>"}, {"stream": "big"}, {"ms_to_result": "1800"}, {"ms_to_result": True}, {"ms_to_result": -1})]
        third = (await api.post("/api/scan-events", headers=a, json=GOOD)).status_code
        capped = (await api.post("/api/scan-events", headers=a, json=GOOD)).status_code
        other = (await api.post("/api/scan-events", headers=auth(tokens["b"]), json=GOOD)).status_code
        rows = await db.scan_events.find({"user_id": "ua"}, {"_id": 0}).to_list(None)
        return anon, ok, bad, third, capped, other, rows

    anon, ok, bad, third, capped, other, rows = run(monkeypatch, scenario)
    assert anon == 401 and ok == [204, 204] and third == 204
    assert bad == [422] * 9
    assert capped == 429 and other == 204  # the cap is per user
    assert len(rows) == 3
    assert set(rows[0]) == {"id", "user_id", "dealership_id", "at", "result", "ms_to_result", "platform", "browser", "stream"}
    assert rows[0]["dealership_id"] == "DA"


def test_metrics_for_admins_by_window_and_platform(monkeypatch):
    now = datetime.now(timezone.utc)

    def ev(result, platform, ms, days_ago):
        return {"id": f"e{result}{platform}{ms}{days_ago}", "user_id": "ua", "dealership_id": "DA", "result": result,
                "ms_to_result": ms, "platform": platform, "browser": None, "stream": None,
                "at": (now - timedelta(days=days_ago)).isoformat()}

    async def scenario(api, tokens, db):
        await db.scan_events.insert_many([
            ev("live", "web", 1000, 1), ev("photo", "web", 3000, 2), ev("manual", "web", None, 3), ev("live", "ios", 2000, 1),
            ev("cancelled", "android", 500, 10), ev("ocr", "android", 9000, 20), ev("live", "web", 1, 40)])
        dealer = (await api.get("/api/operations/scan-metrics", headers=auth(tokens["a"]))).status_code
        got = (await api.get("/api/operations/scan-metrics", headers=auth(tokens["admin"]))).json()
        return dealer, got

    dealer, got = run(monkeypatch, scenario)
    assert dealer == 403
    week, month = got["windows"]
    assert (week["days"], week["total"], week["success_rate"], week["median_ms"]) == (7, 4, 0.75, 2000)
    assert week["by_result"] == {"live": 2, "photo": 1, "upload": 0, "ocr": 0, "manual": 1, "cancelled": 0}
    assert week["by_platform"]["web"] == {"total": 3, "success_rate": 0.6667, "median_ms": 2000}
    assert week["by_platform"]["android"] == {"total": 0, "success_rate": None, "median_ms": None}
    assert (month["total"], month["success_rate"], month["median_ms"]) == (6, 0.6667, 2500)  # the 40-day-old one is out
