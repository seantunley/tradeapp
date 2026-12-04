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

    def decoded(result, pass_, ms, days_ago):
        return {"id": f"s{result}{pass_}{ms}{days_ago}", "origin": "server", "result": result, "pass": pass_,
                "decode_ms": ms, "megapixels": 4.7, "at": (now - timedelta(days=days_ago)).isoformat()}

    async def scenario(api, tokens, db):
        await db.scan_events.insert_many([
            ev("live", "web", 1000, 1), ev("photo", "web", 3000, 2), ev("manual", "web", None, 3), ev("live", "ios", 2000, 1),
            ev("cancelled", "android", 500, 10), ev("ocr", "android", 9000, 20), ev("live", "web", 1, 40),
            decoded("barcode", "turned-0", 400, 1), decoded("barcode", "middle", 1200, 2), decoded("barcode", "turned-0", 600, 3),
            decoded("ocr", None, 5000, 4), decoded("none", None, 6100, 12)])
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
    # The server's photo decodes: apart from the scans, by result and by the pass that read the barcode.
    assert week["server"] == {"total": 4, "by_result": {"barcode": 3, "ocr": 1, "none": 0},
                              "by_pass": {"turned-0": 2, "middle": 1}, "median_decode_ms": 900}
    assert (month["server"]["total"], month["server"]["by_result"]["none"]) == (5, 1)


def test_a_photo_decode_records_its_pass_time_and_size_and_never_fails_on_it(monkeypatch):
    import asyncio
    import base64
    import types

    import zxingcpp
    from PIL import Image

    import routes.licence_disc as ld
    from test_licence_disc import DISC, code_photo, jpeg
    monkeypatch.setattr(ld, "GEMINI_ENABLED", False)  # no text reader: a photo without a barcode reads nothing
    disc = "data:image/jpeg;base64," + base64.b64encode(code_photo(DISC, zxingcpp.BarcodeFormat.PDF417)).decode()
    blank = base64.b64encode(jpeg(Image.new("RGB", (2000, 1500), (200, 200, 200)))).decode()

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        codes = [(await api.post("/api/vehicles/license-disk/decode", headers=a, json=body)).status_code
                 for body in ({"image_base64": disc}, {"image_base64": blank}, {"raw": DISC})]
        await asyncio.gather(*ld._recording)
        rows = await db.scan_events.find({}, {"_id": 0}).to_list(None)

        async def down(_event):
            raise RuntimeError("database unavailable")

        monkeypatch.setattr(ld, "db", types.SimpleNamespace(scan_events=types.SimpleNamespace(insert_one=down)))
        still = await api.post("/api/vehicles/license-disk/decode", headers=a, json={"image_base64": disc})
        await asyncio.gather(*ld._recording)
        return codes, rows, still

    codes, rows, still = run(monkeypatch, scenario)
    assert codes == [200, 422, 200]
    assert len(rows) == 2  # the two photos; a barcode string has nothing to measure
    read, missed = sorted(rows, key=lambda r: r["result"])
    assert set(read) == {"id", "origin", "at", "result", "pass", "decode_ms", "megapixels"}  # no user, VIN, plate or photo
    assert (read["origin"], read["result"], read["pass"], read["megapixels"]) == ("server", "barcode", "turned-0", 1.1)
    assert isinstance(read["decode_ms"], int) and read["decode_ms"] >= 0
    assert (missed["result"], missed["pass"], missed["megapixels"]) == ("none", None, 3.0)
    assert still.status_code == 200 and still.json()["parsed"]["vin"]  # a failed write is only logged
