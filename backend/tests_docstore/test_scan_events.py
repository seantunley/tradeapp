"""#261: scan events. Signed-in users only, a closed set of checked fields (nothing else is stored), capped per user
even under concurrent requests, purged on a schedule; admins read the figures for the last 7 and 30 days."""
import asyncio
import itertools
from datetime import datetime, timedelta, timezone

import pytest

from test_api_core import URL, auth, run

pytestmark = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
GOOD = {"result": "live", "ms_to_result": 1800, "platform": "android", "browser": "chrome", "stream": "1920x1080"}


def test_record_and_validate(monkeypatch):
    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        anon = (await api.post("/api/scan-events", json=GOOD)).status_code
        ok = [(await api.post("/api/scan-events", headers=a, json=body)).status_code
              for body in (GOOD, {"result": "manual", "platform": "web"}, {**GOOD, "browser": "other", "stream": "1x8192"})]
        bad = [(await api.post("/api/scan-events", headers=a, json={**GOOD, **change})).status_code for change in (
            {"vin": "AHTKB3CD702614573"}, {"result": "great"}, {"platform": "windows"}, {"browser": "Chrome 131"},
            {"browser": "AHTKB3CD702614573"}, {"stream": "big"}, {"stream": "0x720"}, {"stream": "8193x10"},
            {"stream": "12345x1"}, {"ms_to_result": "1800"}, {"ms_to_result": True}, {"ms_to_result": -1})]
        rows = await db.scan_events.find({"user_id": "ua"}, {"_id": 0}).to_list(None)
        return anon, ok, bad, rows

    anon, ok, bad, rows = run(monkeypatch, scenario)
    assert anon == 401 and ok == [204, 204, 204]
    assert bad == [422] * 12
    assert len(rows) == 3
    assert set(rows[0]) == {"id", "user_id", "dealership_id", "at", "result", "ms_to_result", "platform", "browser", "stream"}
    assert rows[0]["dealership_id"] == "DA"


def test_cap_holds_under_concurrent_requests_per_user(monkeypatch):
    import routes.scan_events as scan_events
    monkeypatch.setattr(scan_events, "PER_HOUR", 3)

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        codes = [r.status_code for r in await asyncio.gather(*[api.post("/api/scan-events", headers=a, json=GOOD) for _ in range(8)])]
        other = (await api.post("/api/scan-events", headers=auth(tokens["b"]), json=GOOD)).status_code
        return codes, other, await db.scan_events.count_documents({"user_id": "ua"})

    codes, other, stored = run(monkeypatch, scenario)
    assert sorted(codes) == [204] * 3 + [429] * 5 and stored == 3
    assert other == 204  # the cap is per user


def test_purge_runs_without_new_events(monkeypatch):
    import routes.scan_events as scan_events
    now = datetime.now(timezone.utc)

    async def scenario(api, tokens, db):
        await db.scan_events.insert_many([
            {"id": "old", "user_id": "ua", "result": "live", "platform": "web", "at": (now - timedelta(days=40)).isoformat()},
            {"id": "new", "user_id": "ua", "result": "live", "platform": "web", "at": (now - timedelta(days=1)).isoformat()},
            {"id": "old-server", "origin": "server", "result": "barcode", "pass": "middle", "decode_ms": 900,
             "at": (now - timedelta(days=40)).isoformat()}])  # the server's own rows go with the rest
        await db.scan_event_quota.insert_many([{"id": "ua:old", "hour": (now - timedelta(hours=2)).strftime("%Y-%m-%dT%H"), "count": 9},
                                               {"id": "ua:now", "hour": now.strftime("%Y-%m-%dT%H"), "count": 1}])
        gone = await scan_events.purge(now)
        left = [r["id"] for r in await db.scan_events.find({}, {"_id": 0, "id": 1}).to_list(None)]
        quota = [r["id"] for r in await db.scan_event_quota.find({}, {"_id": 0, "id": 1}).to_list(None)]
        return gone, left, quota

    assert run(monkeypatch, scenario) == (2, ["new"], ["ua:now"])


def test_metrics_for_admins_by_window_and_platform(monkeypatch):
    import routes.scan_events as scan_events
    monkeypatch.setattr(scan_events, "dropped", 7)  # server rows this process couldn't write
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
            # The server's photo decodes: never in the app's figures above (no platform), only in "server".
            decoded("barcode", "turned-0", 400, 1), decoded("barcode", "middle", 1200, 2), decoded("barcode", "turned-0", 600, 3),
            decoded("ocr", None, 5000, 4), decoded("busy", None, 3, 4), decoded("no_read", None, 6100, 12)])
        dealer = (await api.get("/api/operations/scan-metrics", headers=auth(tokens["a"]))).status_code
        got = (await api.get("/api/operations/scan-metrics", headers=auth(tokens["admin"]))).json()
        return dealer, got

    dealer, got = run(monkeypatch, scenario)
    assert dealer == 403
    week, month = got["windows"]
    assert (week["days"], week["total"], week["success_rate"], week["median_ms"]) == (7, 4, 0.75, 2000)
    assert week["by_result"] == {"live": 2, "photo": 1, "upload": 0, "ocr": 0, "manual": 1, "cancelled": 0}
    assert (week["median_sample"], week["median_capped"]) == (3, False)
    assert week["by_platform"]["web"] == {"total": 3, "success_rate": 0.6667, "median_ms": 2000}
    assert week["by_platform"]["android"] == {"total": 0, "success_rate": None, "median_ms": None}
    assert (month["total"], month["success_rate"], month["median_ms"]) == (6, 0.6667, 2500)  # the 40-day-old one is out
    assert month["by_platform"]["android"] == {"total": 2, "success_rate": 0.5, "median_ms": 9000}  # cancelled's time not a read
    from routes.licence_disc import PASSES
    none = dict.fromkeys(("no_read", "invalid_image", "too_large", "busy", "timeout", "ai_unavailable", "error"), 0)
    assert week["server"] == {"total": 5, "by_result": {"barcode": 3, "ocr": 1, **none, "busy": 1},
                              # every pass, in the order tried, 0 where none: a pass that stays at 0 can go
                              "by_pass": {**dict.fromkeys(PASSES, 0), "turned-0": 2, "middle": 1},
                              "median_decode_ms": 900, "median_sample": 4, "median_capped": False,  # "busy" took no decoding
                              "dropped_since_start": 7}
    assert list(week["server"]["by_pass"]) == list(PASSES)
    assert (month["server"]["total"], month["server"]["by_result"]["no_read"]) == (6, 1)
    assert got["median_sample_limit"] == scan_events.MEDIAN_SAMPLE


def test_grouped_counts_equal_the_per_name_counts_in_a_few_queries(monkeypatch):
    """#612: every figure the admin screen shows equals the old count_documents per name (zeros included: a pass, a
    result or a platform with no events), from one grouped count for both windows plus the two median samples per
    window, however many passes the decoder has."""
    import asyncpg
    from fastapi import Response

    import routes.scan_events as scan_events
    from routes.licence_disc import PASSES
    now = datetime.now(timezone.utc)
    rows = []
    for i, (platform, result, days) in enumerate([("web", "live", 1), ("web", "live", 6), ("web", "manual", 8),
                                                   ("ios", "photo", 2), ("ios", "cancelled", 29), ("android", "ocr", 8),
                                                   ("android", "live", 31), ("web", "upload", 40)]):
        rows.append({"id": f"a{i}", "user_id": "ua", "result": result, "ms_to_result": 100 * i, "platform": platform,
                     "at": (now - timedelta(days=days)).isoformat()})
    for i, (result, pass_, days) in enumerate([("barcode", PASSES[0], 1), ("barcode", PASSES[0], 8),
                                               ("barcode", PASSES[5], 3), ("barcode", PASSES[-1], 20),
                                               ("barcode", "retired-pass", 2), ("ocr", None, 1), ("no_read", None, 9),
                                               ("busy", None, 33), ("barcode", PASSES[5], 45)]):
        rows.append({"id": f"s{i}", "origin": "server", "result": result, "pass": pass_, "decode_ms": 10 * i,
                     "megapixels": 1.4, "at": (now - timedelta(days=days)).isoformat()})

    async def per_name(db, days):  # the figures as they were counted before #612, one query per name
        since = {"at": {"$gte": (now - timedelta(days=days)).isoformat()}}
        mine = {**since, "origin": "server"}
        count = db.scan_events.count_documents
        return ({p: {r: await count({**since, "platform": p, "result": r}) for r in scan_events.RESULTS}
                 for p in scan_events.PLATFORMS},
                {r: await count({**mine, "result": r}) for r in scan_events.SERVER_RESULTS},
                {p: await count({**mine, "result": "barcode", "pass": p}) for p in PASSES})

    async def scenario(api, tokens, db):
        await db.scan_events.insert_many(rows)
        expected = [await per_name(db, days) for days in scan_events.WINDOWS]
        sql = []
        for name in ("execute", "executemany", "fetch", "fetchval", "fetchrow"):
            def spy(self, query, *args, _real=getattr(asyncpg.connection.Connection, name), **kw):
                sql.append(query)
                return _real(self, query, *args, **kw)
            monkeypatch.setattr(asyncpg.connection.Connection, name, spy)
        got = await scan_events.scan_metrics(Response(), {})
        return expected, got, list(sql)  # not the clean-up's

    expected, got, sql = run(monkeypatch, scenario)
    for (app, results, passes), window in zip(expected, got["windows"]):
        assert window["by_result"] == {r: sum(app[p][r] for p in app) for r in scan_events.RESULTS}
        assert {p: window["by_platform"][p]["total"] for p in app} == {p: sum(app[p].values()) for p in app}
        assert window["server"]["by_result"] == results and window["server"]["by_pass"] == passes
        assert list(window["server"]["by_pass"]) == list(PASSES)  # "retired-pass" is no pass the decoder has
    week, month = got["windows"]
    assert week["server"]["by_pass"][PASSES[0]] == 1 and month["server"]["by_pass"][PASSES[0]] == 2
    assert month["server"]["by_pass"][PASSES[-1]] == 1 and week["server"]["by_pass"][PASSES[1]] == 0  # zeros too
    assert (week["total"], month["total"], week["by_platform"]["android"]["total"]) == (3, 6, 0)
    # One grouped count for both windows, whatever len(PASSES) (before: one per name, 300+); then the median samples,
    # 2 per window, each a short read-only transaction (BEGIN, a type check, the read, COMMIT) as before.
    assert len([q for q in sql if "count(*) FILTER" in q]) == 1
    assert len([q for q in sql if not q.startswith("SELECT pg_advisory_unlock_all")]) <= 1 + 4 * 4, sql


def test_pass_names_are_the_decoders_views(monkeypatch):
    """The metrics count passes by PASSES: the names the decoder reports, view by view, must be exactly those."""
    from PIL import Image

    from test_licence_disc import decoder, jpeg
    ld = decoder()
    # Small (under 1600 px): every view is tried, the enlarged ones too; 400x300 keeps 130 decodes of up to 130 views
    # quick (#544 review: 1200x900 took about 70 s).
    photo = jpeg(Image.new("RGB", (400, 300), (200, 200, 200)))
    reported = []
    for n in range(1, len(ld.PASSES) + 1):  # the n-th view reads it
        count = itertools.count(1)  # as many views as the decoder has (a fixed range ran out at 99)
        monkeypatch.setattr(ld, "_read_disc", lambda view, n=n: "x" if next(count) == n else None)
        info = {}
        assert ld._decode_barcode(photo, 60, info) == "x"
        reported.append(info["pass"])
    assert reported == list(ld.PASSES)


def _photos():
    import base64

    import zxingcpp
    from PIL import Image

    from test_licence_disc import DISC, code_photo, jpeg, png_header
    b64 = lambda b: base64.b64encode(b).decode()  # noqa: E731
    return {"disc": "data:image/jpeg;base64," + b64(code_photo(DISC, zxingcpp.BarcodeFormat.PDF417)),
            "blank": b64(jpeg(Image.new("RGB", (2000, 1500), (200, 200, 200)))),
            "huge": b64(png_header(9000, 6000)), "junk": b64(b"%PDF-1.4 not a photo")}, DISC


def test_each_photo_decode_records_how_it_ended_its_pass_time_and_size(monkeypatch):
    import routes.licence_disc as ld
    import routes.scan_events as scan_events
    photos, disc_raw = _photos()

    async def no_text(*_a, **_k):
        return "{}"  # the text reader found neither a VIN nor an engine number

    async def slow_text(*_a, **_k):
        await asyncio.sleep(5)

    async def provider_fails(*_a, **_k):
        raise ConnectionError("the AI provider reset the connection")

    async def scenario(api, tokens, db):
        scan_events.start_writer()
        try:
            a = auth(tokens["a"])

            async def send(body):
                return (await api.post("/api/vehicles/license-disk/decode", headers=a, json=body)).status_code
            codes = [await send({"image_base64": photos[k]}) for k in ("disc", "huge", "junk")]
            codes.append(await send({"image_base64": "%%%"}))  # not base64 (decodes leniently to nothing)
            monkeypatch.setattr(ld, "GEMINI_ENABLED", False)
            codes.append(await send({"image_base64": photos["blank"]}))  # no barcode, no text reader
            monkeypatch.setattr(ld, "GEMINI_ENABLED", True)
            monkeypatch.setattr(ld, "_read_text", no_text)
            codes.append(await send({"image_base64": photos["blank"]}))  # tried both ways: genuinely not read
            monkeypatch.setattr(ld, "_read_text", provider_fails)
            codes.append(await send({"image_base64": photos["blank"]}))  # the provider failed: not "not read"
            monkeypatch.setattr(ld, "_read_text", slow_text)
            monkeypatch.setattr(ld, "OCR_TIMEOUT_S", 0.05)
            codes.append(await send({"image_base64": photos["blank"]}))
            monkeypatch.setattr(ld, "_waiting", ld.DECODE_QUEUE)  # the decoder's queue is full
            codes.append(await send({"image_base64": photos["blank"]}))
            monkeypatch.setattr(ld, "_waiting", 0)
            codes.append(await send({"raw": disc_raw}))  # a barcode string: nothing to measure
            await asyncio.wait_for(scan_events._decodes.join(), 5)
            rows = await db.scan_events.find({}, {"_id": 0}, sort=[("at", 1)]).to_list(None)
            return codes, rows, await db.scan_event_quota.count_documents({})
        finally:
            await scan_events.stop_writer()

    codes, rows, quota = run(monkeypatch, scenario)
    assert codes == [200, 413, 422, 422, 422, 422, 422, 503, 503, 200]
    assert [r["result"] for r in rows] == ["barcode", "too_large", "invalid_image", "invalid_image", "ai_unavailable",
                                          "no_read", "error", "timeout", "busy"]
    assert quota == 0  # no user's quota
    read = rows[0]
    assert set(read) == {"id", "origin", "at", "result", "pass", "decode_ms", "megapixels"}  # no user, VIN, plate or photo
    assert (read["origin"], read["pass"], read["megapixels"]) == ("server", "turned-0", 1.1)
    assert isinstance(read["decode_ms"], int) and read["decode_ms"] >= 0
    assert all(r["pass"] is None for r in rows[1:])


def test_a_stalled_database_never_holds_a_decode_and_the_backlog_is_bounded(monkeypatch):
    import types

    import routes.scan_events as scan_events
    photos, _ = _photos()
    monkeypatch.setattr(scan_events, "SERVER_QUEUE", 3)
    monkeypatch.setattr(scan_events, "WRITE_TIMEOUT_S", 30)
    stalled = []

    async def stall(_event):
        stalled.append(1)
        await asyncio.Event().wait()  # the database never answers

    async def down(_event):
        raise RuntimeError("database unavailable")

    async def scenario(api, tokens, db):
        a = auth(tokens["a"])
        before = scan_events.dropped
        monkeypatch.setattr(scan_events, "db", types.SimpleNamespace(scan_events=types.SimpleNamespace(insert_one=stall)))
        scan_events.start_writer()
        started = asyncio.get_running_loop().time()
        codes = [(await api.post("/api/vehicles/license-disk/decode", headers=a, json={"image_base64": photos["junk"]})).status_code
                 for _ in range(8)]
        took = asyncio.get_running_loop().time() - started
        waiting, dropped = scan_events._decodes.qsize(), scan_events.dropped - before
        await scan_events.stop_writer(grace_s=0.05)  # shutdown: what's still queued, and the row mid-write, are counted
        at_stop = scan_events.dropped - before
        # A failing database: every decode still answers; each row is counted, and warned about once, not per row.
        monkeypatch.setattr(scan_events, "db", types.SimpleNamespace(scan_events=types.SimpleNamespace(insert_one=down)))
        monkeypatch.setattr(scan_events, "_warned_at", float("-inf"))
        monkeypatch.setattr(scan_events.logger, "warning", lambda msg, *args, **_k: warned.append(msg % args))
        scan_events.start_writer()
        ok = [(await api.post("/api/vehicles/license-disk/decode", headers=a, json={"image_base64": photos["disc"]})).status_code
              for _ in range(3)]
        await asyncio.wait_for(scan_events._decodes.join(), 5)
        monkeypatch.setattr(scan_events, "_warned_at", scan_events._warned_at - scan_events.WARN_EVERY_S)  # a minute on
        await api.post("/api/vehicles/license-disk/decode", headers=a, json={"image_base64": photos["junk"]})
        await asyncio.wait_for(scan_events._decodes.join(), 5)
        failed = scan_events.dropped - before - at_stop
        await scan_events.stop_writer()
        return codes, took, waiting, dropped, at_stop, ok, failed

    warned = []
    codes, took, waiting, dropped, at_stop, ok, failed = run(monkeypatch, scenario)
    assert codes == [422] * 8 and took < 5  # every decode answered at once
    assert stalled == [1] and waiting == 3 and dropped == 4  # one being written, three queued, the rest dropped
    assert at_stop == 8  # + the three queued + the one the writer was stopped in the middle of
    assert ok == [200] * 3 and failed == 4
    assert [w.split(" ")[0] for w in warned] == ["1", "3"]  # the first at once; the next two with the one after a minute
