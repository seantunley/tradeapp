"""The wall is a separate read model. Enforce its privacy boundary on the real database response."""
import asyncio
import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest

import test_api_core
from test_threat import as_dealer, strong, with_governance

pytestmark = test_api_core.pytestmark
PATH = "/api/operations/security/wall"


def test_audit_windows_use_the_existing_time_index(monkeypatch):
    """A row limit alone cannot prevent scanning the entire audit history (#1053)."""
    from core import security_wall
    from query_indexes import ensure_query_indexes

    def nodes(plan):
        yield plan
        for child in plan.get("Plans", []):
            yield from nodes(child)

    async def scenario(api, tokens, db):
        end = datetime(2026, 1, 1, tzinfo=timezone.utc)
        pool = await db.audit_events._conn_pool()
        # One event every ten minutes, including one exactly at the excluded upper bound.
        async with pool.acquire() as conn:
            await conn.execute(f"""
                INSERT INTO {db.audit_events._tbl} (_id, raw, doc)
                SELECT 's:sample-' || i, item::text, item FROM (
                    SELECT i, jsonb_build_object('id', 'sample-' || i, 'event', 'auth.login_failed',
                        'at', to_char($1::timestamp - i * interval '10 minutes',
                                      'YYYY-MM-DD"T"HH24:MI:SS"+00:00"')) item
                    FROM generate_series(0, 11999) i
                ) fixture""", end.replace(tzinfo=None))
        await ensure_query_indexes(db, only={"audit_events"})
        async with pool.acquire() as conn:
            sql = security_wall._query(db, "audit")
            for duration, limit, expected in [(900, 401, 1), (86400, 2001, 144)]:
                start = end - timedelta(seconds=duration)
                plan = json.loads(await conn.fetchval(
                    "EXPLAIN (ANALYZE, FORMAT JSON, TIMING OFF) " + sql,
                    start.isoformat(), end.isoformat(), limit, list(security_wall._KINDS)))[0]["Plan"]
                assert plan["Actual Rows"] == expected
                scans = [node for node in nodes(plan) if node.get("Index Name") == "audit_events__s_at"]
                assert scans, [node["Node Type"] for node in nodes(plan)]
                # Both bounds must constrain the index, even when the planner chooses a bitmap scan.
                cond = scans[0].get("Index Cond", "")
                assert ">=" in cond and "<" in cond

    with_governance(monkeypatch, scenario)


def test_threat_windows_use_their_time_index(monkeypatch):
    """Ninety days of threat events were read in full for every 15-minute refresh (#1465)."""
    from core import security_wall, threat
    from query_indexes import ensure_query_indexes

    async def scenario(api, tokens, db):
        end = datetime(2026, 1, 1, tzinfo=timezone.utc)
        pool = await db[threat.EVENTS]._conn_pool()
        async with pool.acquire() as conn:
            # One event every ten minutes. Every third one has no milliseconds; one row's date is missing.
            await conn.execute(f"""
                INSERT INTO {db[threat.EVENTS]._tbl} (_id, raw, doc)
                SELECT 's:sample-' || i, item::text, item FROM (
                    SELECT i, jsonb_build_object('id', 'sample-' || i, 'signal', 'automation', 'at',
                        CASE WHEN i = 7 THEN NULL ELSE jsonb_build_object('$date', to_char($1::timestamp - i * interval '10 minutes',
                            CASE WHEN i % 3 = 0 THEN 'YYYY-MM-DD"T"HH24:MI:SS"Z"' ELSE 'YYYY-MM-DD"T"HH24:MI:SS".120Z"' END)) END) item
                    FROM generate_series(0, 11999) i
                ) fixture""", end.replace(tzinfo=None))
            sql = security_wall._query(db, "threats")
            windows = [(900, 101), (86400, 601)]
            before = [await conn.fetch(sql, (end - timedelta(seconds=s)).isoformat(), end.isoformat(), n) for s, n in windows]
        await ensure_query_indexes(db, only={"security_events"})
        async with pool.acquire() as conn:
            for (seconds, limit), rows, expected in zip(windows, before, (1, 143)):
                args = (end - timedelta(seconds=seconds)).isoformat(), end.isoformat(), limit
                assert len(rows) == expected and await conn.fetch(sql, *args) == rows
                plan = await conn.fetchval("EXPLAIN (FORMAT JSON) " + sql, *args)
                assert "security_events__at_second" in plan, plan

    with_governance(monkeypatch, scenario)


def test_investigation_evidence_is_bounded_and_does_not_rewrite_replay(monkeypatch):
    from core import security_wall, log_scans, config, ops_jobs

    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        first = (now - timedelta(minutes=9)).isoformat()
        later = (now - timedelta(minutes=4)).isoformat()
        monkeypatch.setattr(config, "MFA_TEST_OFF", True)
        monkeypatch.setattr(config, "MFA_TEST_OFF_EMAILS", {"never@example.com"})
        monkeypatch.setattr(ops_jobs, "_readings", {"log_scan": {"next_run": now.isoformat()}})
        monkeypatch.setattr(log_scans, "COUNTS", dict(log_scans.COUNTS, raised_last_pass=2, coverage={
            "failed": ["failed_signins", "private-metadata"], "behind": ["privilege_changes"], "complete": False,
            "notices_owed": 1, "notices_pending_delivery": 3, "server": "private-server"}))
        for n, seen in enumerate([first, later]):
            await db[log_scans.FINDINGS].insert_one({
                "id": str(n) * 24, "rule": "admin_outside_hours", "category": "security", "severity": "low",
                "status": "open", "first_seen": first, "last_seen": seen,
                "evidence": {"actor_id": "private-actor", "changes": 3, "renewals": 1, "first_at": first, "last_at": seen,
                             "paths": ["/api/admin/dealers/private-id", "/private-path"],
                             "methods": ["POST", "private-method"], "work_start": 6, "work_end": 20,
                             "work_zone": "Africa/Johannesburg"}})
        live = await security_wall.snapshot(db, False, False)
        current = live["current"]
        assert current["mfa_scope"] == 1 and current["scan"]["failed"] == ["failed_signins"]
        assert current["scan"]["next_at"] == now.isoformat() and current["scan"]["notices_owed"] == 1
        assert "private-" not in json.dumps(live) and "never@" not in json.dumps(live)
        rows = [r for r in live["records"] if r["kind"] == "admin_outside_hours"]
        assert len(rows) == 2 and rows[0]["account"] == rows[1]["account"]
        assert all(r["areas"] == ["Dealerships", "Other"] and r["methods"] == ["POST"]
                   and r["hours"] == "06:00–20:00 SAST" and r["affected"] == 3 and r["renewals"] == 1 for r in rows)
        day = await security_wall.snapshot(db, True, False)
        repeated = next(r["case"] for r in rows if "updated_at" in r)
        assert all("affected" not in r and "account" not in r for r in day["records"] if r.get("case") == repeated)
    with_governance(monkeypatch, scenario)


def test_bad_optional_times_keep_alerts_but_do_not_expose_unverified_revisions(monkeypatch):
    from core import log_scans, security_wall

    async def scenario(api, tokens, db):
        opened = datetime.now(timezone.utc) - timedelta(minutes=5)
        first = opened.isoformat()
        naive = opened.replace(tzinfo=None).isoformat()
        for n, seen in enumerate([first, "unknown", naive]):
            await db[log_scans.FINDINGS].insert_one({
                "id": str(n) * 24, "rule": "admin_outside_hours", "category": "security", "severity": "low",
                "status": "open", "first_seen": first, "last_seen": seen,
                "evidence": {"actor_id": "private-user", "actions": [{"summary": "private-summary"}],
                             "methods": ["POST"], "changes": 2, "first_at": naive, "last_at": "unknown"}})
        for replay in (False, True):
            data = await security_wall.snapshot(db, replay, True)
            assert data["sources"]["findings"] == "available" and "private-" not in json.dumps(data)
            rows = [r for r in data["records"] if r["kind"] == "admin_outside_hours"]
            assert len(rows) == 3
            assert all("first_at" not in r and "last_at" not in r for r in rows)
            checked = [r for r in rows if "account" in r]
            assert len(checked) == 1 and checked[0]["daily"] and checked[0]["affected"] == 2
            assert checked[0]["methods"] == ["POST"]
            assert all("affected" not in r and "finding_id" not in r for r in rows if "account" not in r)
    with_governance(monkeypatch, scenario)


def test_response_context_is_allowlisted_and_counts_omissions(monkeypatch):
    from core import security_wall, threat, log_scans

    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        at = now - timedelta(minutes=4)
        iso = at.isoformat()
        for signal in ("budget", "dropped", "rate"):
            await db[threat.EVENTS].insert_one({
                "id": signal, "signal": signal, "at": at, "severity": "high", "dropped_total": 27,
                "path": "/api/admin/dealers/private-name?token=private", "action": "refused with 429",
                "kind": "photos" if signal == "budget" else "private", "budget": 4200, "method": "private-method",
            })
        await db.audit_events.insert_one({"id": "denied", "event": "api.request", "at": iso,
            "path": "/api/stock/private-id", "method": "PATCH", "details": {"status": 403}})
        for rule in ("trail_events_lost", "signin_spray", "staff_new_address"):
            await db[log_scans.FINDINGS].insert_one({
                "id": rule, "rule": rule, "first_seen": iso, "category": "security", "severity": "high",
                "evidence": {"count": 7, "window_end": (at - timedelta(seconds=9)).isoformat(),
                             "at": now.isoformat(), "ip": "private-address"},
            })
        for replay in (False, True):
            data = await security_wall.snapshot(db, replay, False)
            rows = {r["kind"]: r for r in data["records"]}
            assert "private" not in json.dumps(data)
            assert rows["denied"]["response"] == 403 and rows["denied"]["areas"] == ["Stock"]
            assert rows["denied"]["methods"] == ["PATCH"]
            assert rows["budget"]["resource"] == "photos" and rows["budget"]["budget"] == 4200
            assert rows["budget"]["areas"] == ["Dealerships"] and "methods" not in rows["budget"]
            assert "budget" not in rows["rate"] and "resource" not in rows["rate"]
            assert rows["dropped"]["affected"] == 27 and rows["trail_events_lost"]["affected"] == 7
            assert rows["signin_spray"]["window_end"] == (at - timedelta(seconds=9)).timestamp()
            assert "event_at" not in rows["staff_new_address"]
    with_governance(monkeypatch, scenario)


def test_scopes_privacy_masks_and_replay(monkeypatch):
    from core import audit_integrity, audit_r2, log_scans, ops_jobs, threat
    import governance
    monkeypatch.delenv("OPS_CF_SECURITY_TOKEN", raising=False)

    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        assert (await api.get(PATH, headers=as_dealer(tokens))).status_code == 403
        assert (await api.get(PATH)).status_code in (401, 403)
        for n, event in enumerate(["auth.login_failed", "auth.login_failed", "auth.login", "auth.locked"]):
            await db[governance.AUDIT_COLLECTION].insert_one({
                "id": "record-" + str(n), "collection": "users", "entity_id": "sensitive-user",
                "at": (now - timedelta(minutes=6 - n)).isoformat(), "event": event,
                "ip": "203.0.113.224", "details": {"email": "private@example.test"}})
        for n in [2, 26]:
            await db[threat.EVENTS].insert_one({
                "id": "old-" + str(n), "at": now - timedelta(hours=n), "signal": "automation",
                "action": "observed only (enforce mode would have: locked)", "severity": "low",
                "user_id": "sensitive-user", "path": "/private-route", "user_agent": "private-browser",
                "closed_at": (now - timedelta(minutes=8)).isoformat()})
        await db[log_scans.FINDINGS].insert_one({
            "id": "a" * 24, "rule": "signin_spray", "category": "security", "status": "open",
            "first_seen": (now - timedelta(minutes=1)).isoformat(), "severity": "high", "title": "private-title"})
        monkeypatch.setattr(audit_r2, "configured", lambda: True)
        monkeypatch.setattr(audit_r2.R2History, "read_retained", lambda self: pytest.fail("wall accessed R2"))
        monkeypatch.setattr(ops_jobs, "_readings", {"audit_verify": {"next_run": now.isoformat(),
                                                                   "last_error": "private-job-error"}})
        monkeypatch.setattr(audit_integrity, "STATE", {
            "last_verify": {"status": "failed", "checked": 6, "head": {"anchor": "private-digest"},
                            "problems": ["private-problem"]},
            "external_anchor_at": now.isoformat(), "confirmed_uploads": [{"seal": 4, "at": now.isoformat()}],
        })
        live = await api.get(PATH, headers=strong())
        assert live.status_code == 200 and "no-store" in live.headers["cache-control"]
        body = live.json()
        audit = body["current"]["audit"]
        assert audit["configured"] and audit["job_failed"] and audit["checked"] == 6
        assert audit["next_at"] == now.isoformat() and audit["uploads"][0]["seal"] == 4
        assert all(s not in live.text for s in ("private-problem", "private-digest", "private-job-error"))
        assert set(body["sources"].values()) == {"available"}, body["sources"]
        assert body["end"] - body["start"] == 900
        assert body["edge"]["status"] == "not_configured"
        assert "token" in body["current"]["missing_edge"]
        assert any(e.get("finding_id") == "a" * 24 for e in body["records"])
        assert not any(e["kind"] == "automation" for e in body["records"])
        replay = await api.get(PATH + "?replay=true", headers=strong())
        day = replay.json()
        assert day["end"] - day["start"] == 86400 and day["replay"]
        assert "current" not in day and "finding_id" not in replay.text
        case = [e for e in day["records"] if e["kind"] in {"automation", "closed"}]
        assert len(case) == 2 and case[0]["case"] == case[1]["case"]
        assert case[0]["action"] == "observed" and "closed_at" not in case[0]
        failures = [e for e in day["records"] if e["kind"] == "failure"]
        assert len(failures) == 2 and failures[0]["account"] == case[0]["account"]
        assert failures[0]["source"] == failures[1]["source"]
        for value in ["private", "sensitive-user", "203.0.113.224", "old-2", "record-0"]:
            assert value not in live.text and value not in replay.text
        await db.users.update_one({"id": "adm"}, {"$set": {"security_operator": False}})
        assert "finding_id" not in (await api.get(PATH, headers=strong())).text
    with_governance(monkeypatch, scenario)


def test_live_wall_parts_have_independent_costs_and_require_admin(monkeypatch):
    from core import security_wall
    calls = []

    async def local(*args):
        calls.append("local")
        return {"audit": "available"}, []

    async def edge(*args):
        calls.append("edge")
        return {"status": "not_configured"}

    async def worker(*args):
        calls.append("worker")
        return {"start": 1, "end": 901}

    monkeypatch.setattr(security_wall, "_local", local)
    monkeypatch.setattr(security_wall, "_edge", edge)
    monkeypatch.setattr(security_wall, "_worker", worker)

    async def scenario(api, tokens, db):
        for part in ("local", "analytics"):
            url = PATH + "?part=" + part
            assert (await api.get(url)).status_code in (401, 403)
            assert (await api.get(url, headers=as_dealer(tokens))).status_code == 403
            assert (await api.get(url + "&replay=true", headers=strong())).status_code == 422
        assert not calls
        first = await api.get(PATH + "?part=local", headers=strong())
        assert calls == ["local"] and first.json()["edge"] == {"status": "loading"}
        assert "current" in first.json() and "no-store" in first.headers["cache-control"]
        second = await api.get(PATH + "?part=analytics", headers=strong())
        assert sorted(calls) == ["edge", "local", "worker"]
        assert set(second.json()) == {"edge", "worker"} and "no-store" in second.headers["cache-control"]

    with_governance(monkeypatch, scenario)


def test_worker_only_in_development_and_live_admin_view(monkeypatch):
    from core import config, security_worker as worker
    calls = []
    for key in ("SECURITY_TOKEN", "SECURITY_HOST", "ZONE_ID"):
        monkeypatch.delenv("OPS_CF_" + key, raising=False)
    monkeypatch.setenv("OPS_CF_ACCOUNT_ID", "a" * 32)
    monkeypatch.setenv("OPS_CF_WORKER", "tradeapp-test")
    monkeypatch.setenv("OPS_CF_ANALYTICS_TOKEN", "fixture-only")
    monkeypatch.setattr(worker, "_cache", None)
    monkeypatch.setattr(config, "APP_STAGE", "development")

    async def read(client, path, decode, end, **kwargs):
        calls.append(path)
        await asyncio.sleep(0)
        if path == "graphql":
            args = kwargs["json"]["variables"]
            assert args["name"] == "tradeapp-test" and args["middle"] == worker._iso(end - 900)
            return decode({"data": {"viewer": {"accounts": [{
                "window": [{"sum": {"requests": 4, "errors": 0, "subrequests": 3}, "quantiles": {"cpuTimeP99": 1840}}],
                "workersInvocationsAdaptive": [{"dimensions": {"datetimeMinute": worker._iso(end - 60)},
                                               "sum": {"requests": 4, "errors": 0}, "extra": "private-note"}]
            }]}}}, end)
        assert "tradeapp_test_decisions_v1" in kwargs["content"]
        assert "LIMIT 121 FORMAT JSON" in kwargs["content"]
        return decode({"rows": 1, "data": [{"minute_key": end - 60, "decision": "auth", "total": "4",
                                              "weight": 2, "ignored": "private-note"}]}, end)

    monkeypatch.setattr(worker, "_read", read)

    async def scenario(api, tokens, db):
        assert (await api.get(PATH, headers=as_dealer(tokens))).status_code == 403
        assert (await api.get(PATH)).status_code in (401, 403)
        assert "worker" not in (await api.get(PATH + "?replay=true", headers=strong())).json()
        assert not calls
        live = await api.get(PATH, headers=strong())
        assert live.status_code == 200 and "no-store" in live.headers["cache-control"]
        assert all(value not in live.text for value in ("fixture-only", "private-note", "a" * 32))
        data = live.json()
        assert data["edge"]["status"] == "not_configured"
        result = data["worker"]
        assert result["traffic"]["cpu_p99_ms"] == 1.84
        assert result["decisions"]["sampled"]
        assert result["decisions"]["points"] == [[result["end"] - 60, "auth", 4]]
        await asyncio.gather(worker.for_wall(False, data["end"]), worker.for_wall(False, data["end"]))
        assert len(calls) == 2
        monkeypatch.setattr(config, "APP_STAGE", "production")
        assert "worker" not in (await api.get(PATH, headers=strong())).json()
        monkeypatch.setattr(config, "APP_STAGE", "development")
        for key in ("OPS_CF_SECURITY_HOST", "OPS_CF_SECURITY_TOKEN", "OPS_CF_ZONE_ID"):
            monkeypatch.setenv(key, "partial")
            assert await worker.for_wall(False, data["end"]) is None
            monkeypatch.delenv(key)
        monkeypatch.setattr(worker.security_edge, "_settings", lambda: ("", "", "", "new-input"))
        assert await worker.for_wall(False, data["end"]) is None
        monkeypatch.setattr(worker.security_edge, "_settings", lambda: ("", "", "", ""))
        assert await worker.for_wall(False, data["end"]) == result
        monkeypatch.setenv("OPS_CF_WORKER", "other")
        assert await worker.for_wall(False, data["end"]) is None
        assert len(calls) == 2

    with_governance(monkeypatch, scenario)


def test_worker_failure_isolation_and_unknown_readings(monkeypatch):
    import httpx
    from core import security_worker as worker
    hi = 3600
    row = {"minute_key": hi - 60, "decision": "api", "total": "3", "weight": 1}
    assert worker._decisions({"data": [], "rows": 0}, hi)["status"] == "no_data"
    full = [{**row, "minute_key": minute, "decision": kind}
            for minute in range(hi - 900, hi, 60) for kind in worker._KINDS]
    assert len(worker._decisions({"data": full, "rows": len(full)}, hi)["points"]) == 120
    with pytest.raises(ValueError, match="Invalid decision window"):
        worker._decisions({"data": full + [row], "rows": 121}, hi)
    for bad in ({"decision": "untrusted"}, {"minute_key": hi}, {"minute_key": hi - 901},
                {"total": "nan"}, {"weight": 0}, {"total": -1}, {"minute_key": hi - 2}):
        with pytest.raises(ValueError):
            worker._decisions({"data": [{**row, **bad}], "rows": 1}, hi)
    with pytest.raises(ValueError):
        worker._decisions({"data": [row, row], "rows": 2}, hi)
    with pytest.raises(ValueError):
        worker._traffic({"errors": [{"message": "private"}]}, hi)
    monkeypatch.setattr(worker.config, "APP_STAGE", "development")
    monkeypatch.setattr(worker.security_edge, "zone_unconfigured", lambda: True)
    monkeypatch.setenv("OPS_CF_ACCOUNT_ID", "a" * 32)
    monkeypatch.setenv("OPS_CF_WORKER", "tradeapp-test")
    monkeypatch.setattr(worker, "_cache", None)
    monkeypatch.delenv("OPS_CF_ANALYTICS_TOKEN", raising=False)
    assert asyncio.run(worker.for_wall(False, hi))["traffic"]["status"] == "not_configured"
    monkeypatch.setenv("OPS_CF_ANALYTICS_TOKEN", "fixture-only")

    async def post(self, url, **kwargs):
        if url.endswith("graphql"):
            raise httpx.TimeoutException("private")
        return httpx.Response(200, request=httpx.Request("POST", url), json={"data": [row], "rows": 1})

    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    reading = asyncio.run(worker.for_wall(False, hi))
    assert reading["traffic"] == {"status": "unavailable"}
    assert reading["decisions"]["points"] == [[hi - 60, "api", 3]]


def test_serious_findings_stay_on_the_wall_until_someone_acknowledges_them(monkeypatch, caplog):
    from core import log_scans, security_wall
    monkeypatch.delenv("OPS_CF_SECURITY_TOKEN", raising=False)

    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        oldest = (now - timedelta(days=9)).isoformat()
        old = "2020-01-01T00:00:00+00:00"

        async def add(*rows):
            for severity, status, category, at in rows:
                await db[log_scans.FINDINGS].insert_one({
                    "id": uuid.uuid4().hex[:24], "rule": "signin_spray", "category": category, "status": status,
                    "severity": severity, "first_seen": at})
        await add(("medium", "open", "security", old), ("critical", "acknowledged", "security", old),
                  ("critical", "open", "operations", old))
        quiet = (await api.get(PATH, headers=strong())).json()["current"]["still_open"]
        assert quiet == {"critical": 0, "high": 0, "oldest": None}
        await add(("critical", "open", "security", oldest), ("critical", "open", "security", now.isoformat()),
                  ("high", "open", "security", now.isoformat()))
        for part in ("", "?part=local"):
            live = (await api.get(PATH + part, headers=strong())).json()
            assert live["current"]["still_open"] == {"critical": 2, "high": 1, "oldest": oldest}
            assert not any(r["at"] < live["start"] for r in live["records"])  # the 15-minute list is unchanged

        async def broken(*_args):
            raise TimeoutError("private-detail")
        monkeypatch.setattr(security_wall, "_still_open", broken)
        body = (await api.get(PATH, headers=strong())).json()
        assert body["current"]["still_open"] is None and body["sources"]["findings"] == "available"
        assert "private-detail" not in caplog.text
    with_governance(monkeypatch, scenario)


def test_missing_and_limited_feeds_do_not_hide_other_readings(monkeypatch, caplog):
    from core import security_wall
    monkeypatch.delenv("OPS_CF_SECURITY_TOKEN", raising=False)

    async def scenario(api, tokens, db):
        original = security_wall._source

        async def fail_one(conn, handle, name, *args):
            if name == "threats":
                raise TimeoutError("private-provider-payload")
            return await original(conn, handle, name, *args)
        monkeypatch.setattr(security_wall, "_source", fail_one)
        now = datetime.now(timezone.utc) - timedelta(seconds=10)
        await db.audit_events.insert_many([{"id": str(i), "event": "auth.login_failed", "at": now.isoformat()}
                                          for i in range(401)])
        data = (await api.get(PATH, headers=strong())).json()
        assert data["sources"]["threats"] == "unavailable"
        assert "Security wall source unavailable: threats" in caplog.text
        assert "private-provider-payload" not in caplog.text
        assert data["sources"]["audit"] == "limited"
        assert len([r for r in data["records"] if r["feed"] == "audit"]) == 400
    with_governance(monkeypatch, scenario)


def test_firewall_samples_are_distinct_from_crawler_responses():
    from core.security_edge import _decode
    dt = "2026-12-13T17:52:00Z"
    at = int(datetime.fromisoformat(dt.replace("Z", "+00:00")).timestamp())

    def decode(kind, rows):
        return _decode(kind, {"data": {"viewer": {"zones": [{"rows": rows}]}}}, at, at + 60)
    row = {"action": "block", "source": "l7ddos", "datetime": dt}
    assert decode("firewall", [row])["points"] == [[at, "ddos", 1], [at, "edge_block", 1]]
    assert decode("firewall", [row] * 1000)["status"] == "limited"
    assert decode("traffic", [])["status"] == "empty"
    cr = {"count": 3, "dimensions": {"datetimeMinute": dt, "edgeResponseStatus": 403}}
    assert decode("crawlers", [cr])["points"] == [[at, "crawler_denied", 3]]
    with pytest.raises(ValueError):
        decode("traffic", [{**cr, "count": -1}])
    with pytest.raises(ValueError):
        decode("firewall", [{**row, "datetime": "2026-12-13T17:53:00Z"}])


def test_missing_zone_does_not_call_provider(monkeypatch):
    from core import security_edge
    monkeypatch.delenv("OPS_CF_ZONE_ID", raising=False)
    monkeypatch.setattr(security_edge.httpx, "AsyncClient", lambda **kw: pytest.fail("unexpected client"))
    assert asyncio.run(security_edge.read_edge(False, 100)) == {"status": "not_configured"}


def test_zone_queries_are_host_scoped_bounded_and_cached_independently(monkeypatch):
    from core import security_edge as edge
    import httpx

    requests = []
    monkeypatch.setattr(edge, "_cache", {})
    monkeypatch.setenv("OPS_CF_ZONE_ID", "1" * 32)
    monkeypatch.setenv("OPS_CF_SECURITY_HOST", "DEV.EXAMPLE.TEST")
    monkeypatch.setenv("OPS_CF_SECURITY_TOKEN", "fixture-only")

    async def post(client, url, *, json, extensions):
        requests.append(json)
        assert url == edge._ENDPOINT and extensions["ops_analytics"]
        assert client.headers.get("Authorization") == "Bearer fixture-only"
        assert "clientRequestHTTPHost: $host" in json["query"]
        assert json["variables"]["host"] == "dev.example.test"
        if "userAgent_like" in json["query"]:
            response = {"errors": [{"message": "provider message must stay private"}]}
        else:
            response = {"data": {"viewer": {"zones": [{"rows": []}]}}}
        return httpx.Response(200, json=response, request=httpx.Request("POST", url))

    monkeypatch.setattr(edge.httpx.AsyncClient, "post", post)

    async def run():
        at = 1800000005
        live = await edge.read_edge(False, at)
        assert len(requests) == 3 and live["end"] == at - 5 and live["start"] == live["end"] - 900
        assert live["crawlers"]["status"] == "unavailable" and live["firewall"]["status"] == "empty"
        assert "private" not in str(live) and "fixture-only" not in str(live)
        assert live == await edge.read_edge(False, at + 10)
        assert len(requests) == 3
        daily = await edge.read_edge(True, at)
        assert len(requests) == 6 and daily["start"] == daily["end"] - 86400
        monkeypatch.setenv("OPS_CF_SECURITY_HOST", "https://dev.example.test/")
        assert (await edge.read_edge(False, at))["status"] == "invalid_configuration"
        assert len(requests) == 6
    asyncio.run(run())
