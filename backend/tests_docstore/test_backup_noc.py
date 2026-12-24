"""The dashboard must never infer a successful restore from a snapshot or deployment."""
import asyncio
import io
import json
import os
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from unittest.mock import patch

import asyncpg
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from core import backup_aws as aws, backup_monitor as monitor, backup_providers as sources, backup_store as db
from core import ops_alerts, ops_lifecycle
from core.auth import require_admin
from routes import backup_noc as noc

NOW = 1800000000
RUN = "1799990000-" + "a"*32


def test_s3_storage_is_daily_never_zero_filled(monkeypatch):
    calls = []

    class Client:
        def get_metric_statistics(self, **kwargs):
            calls.append(kwargs)
            return {"Datapoints": ([{"Timestamp": datetime.fromtimestamp(NOW-86400, timezone.utc), "Average": 123}]
                                   if kwargs["MetricName"] == "BucketSizeBytes" else [])}

    monkeypatch.setenv("RECOVERY_BUCKET", "example-vault")
    monkeypatch.setattr(aws, "client", lambda service: Client())
    values, events = aws.metrics("storage", NOW)
    assert len(calls) == 2 and calls[0]["Period"] == 86400 and not events
    assert calls[0]["Dimensions"][1]["Value"] == "StandardStorage"
    assert calls[1]["Dimensions"][1]["Value"] == "AllStorageTypes"
    assert values == {"BucketSizeBytes": [[NOW-86400, 123]], "NumberOfObjects": []}
    monkeypatch.delenv("BACKUP_S3_FILTER_ID", raising=False)
    with pytest.raises(sources.Missing):
        aws.metrics("requests", NOW)
    assert len(calls) == 2


def test_events_are_projected_paginated_and_deduplicable(monkeypatch):
    calls = []

    class Logs:
        def filter_log_events(self, **kw):
            calls.append(kw)
            return {"events": [{"eventId": "e", "timestamp": NOW*1000,
                                "message": json.dumps(dict(backup_event=1, job="restore", attempt="a"*32,
                                                           outcome="failed", point=RUN, stage="restore_blocks",
                                                           duration=15, extra="secret path"))}],
                    **({} if "nextToken" in kw else {"nextToken": "next"})}

    monkeypatch.setenv("BACKUP_LOG_GROUP", "demo")
    monkeypatch.setattr(aws, "client", lambda service: Logs())
    summary, events = aws.tasks(NOW, NOW-300)
    assert summary["through"] == NOW and len(calls) == 2
    assert events[0]["identity_key"] == events[1]["identity_key"]
    assert events[0]["detail"]["stage"] == "restore_blocks" and "secret" not in json.dumps(events)


def test_logs_advance_past_bad_entries(monkeypatch):
    class Logs:
        def filter_log_events(self, **kw):
            good = {"timestamp": NOW*1000, "eventId": "ok", "message": json.dumps(
                dict(backup_event=1, job="copy", outcome="started", attempt="f"*32, duration=0))}
            return {"events": [{"message": "{"}, {"message": "null"}, {}, good]}
    monkeypatch.setenv("BACKUP_LOG_GROUP", "fixture")
    monkeypatch.setattr(aws, "client", lambda service: Logs())
    summary, events = aws.tasks(NOW, NOW-100)
    assert summary == {"through": NOW, "rejected": 3}
    assert len(events) == 1 and events[0]["kind"] == "copy"


def test_points_include_last_page(monkeypatch):
    class Inventory:
        def get_paginator(self, operation):
            return self

        def paginate(self, Prefix, **kwargs):
            for start in range(0, 400, 200):
                yield {"Contents": [{"Key": Prefix + str(NOW-400+i) + "-" + "b"*32, "Size": 1}
                                    for i in range(start, start+200)], "IsTruncated": not start}
    monkeypatch.setattr(aws.recovery, "client", Inventory)
    monkeypatch.setenv("RECOVERY_BUCKET", "fixture")
    summary, _ = aws.inventory(NOW)
    assert len(summary["points"]) == 90 and summary["points"][0]["at"] == NOW-1


def test_access_and_status_boundaries(monkeypatch):
    app = FastAPI()
    app.include_router(noc.router)
    client = TestClient(app)
    for path in ["overview", "logs", "pulse"]:
        assert client.get("/backups/"+path).status_code in (401, 403)
    app.dependency_overrides[require_admin] = lambda: {"id": "admin"}
    monkeypatch.delenv("BACKUP_NOC", raising=False)
    response = client.get("/backups/overview")
    assert response.json() == {"enabled": False} and "no-store" in response.headers["cache-control"]
    assert client.get("/backups/logs?cursor=bad").status_code == 422
    assert client.post("/backups/controls", json={"action": "verify", "reason": "exercise", "target": RUN}).status_code == 403
    assert noc.spreadsheet(" =2+2").startswith("'")
    with pytest.raises(HTTPException):
        noc.validate_limits({**monitor.DEFAULTS, "age": [8, 7]})


def test_unconfirmed_snapshots_stale_data_and_expired_acks():
    item = {"at": NOW, "code": "ok", "data": {"latest": NOW, "schedules": 0}}
    values = {"billing": item, "heartbeat": {"at": NOW}}
    alerts = monitor.issues(values, NOW)
    assert alerts["billing"]["problem"] == "No snapshot schedule"
    assert "vercel" not in alerts
    values["alerts"] = {"billing": {**alerts["billing"], "ack": {"actor": "u"}, "id": "old"}}
    status = monitor.status(values, NOW+3000)
    assert not next(i for i in status if i["source"] == "billing")["ack"]
    assert monitor.summary(values, NOW+3000)["status"] == "failed"
    assert "data" not in monitor.summary(values, NOW)
    assert not monitor.fresh("billing", {**item, "code": "denied"}, NOW)


def test_neon_filters_branch_and_expiry_and_railway_lists_schedules(monkeypatch):
    for key in ["BACKUP_NEON_DB_PROJECT", "BACKUP_NEON_DB_BRANCH", "BACKUP_NEON_TOKEN",
                "BACKUP_RAILWAY_TOKEN", "BACKUP_RAILWAY_REDIS_VOLUME"]:
        monkeypatch.setenv(key, "unit")

    async def request(method, url, token, **kwargs):
        if url.endswith("snapshots"):
            return {"snapshots": [{"id": "one", "source_branch_id": "unit", "created_at": NOW-50},
                                  {"id": "other", "source_branch_id": "x", "created_at": NOW},
                                  {"id": "expired", "source_branch_id": "unit", "created_at": NOW-30, "expires_at": NOW}]}
        if url.endswith("backup_schedule"):
            return {"schedule": []}
        if "railway" in url:
            assert kwargs["project_token"] and "mutation" not in kwargs["json"]["query"]
            return {"data": {"copies": [], "plans": []}}
        return {"project": {"history_retention_seconds": 21600}}

    monkeypatch.setattr(sources, "request", request)
    result, events = asyncio.run(sources.neon("db", NOW))
    assert result == {"count": 1, "latest": NOW-50, "schedules": 0, "history": 21600}
    assert events[0]["result"] == "captured"
    assert asyncio.run(sources.railway("redis", NOW))[0] == {"latest": None, "schedules": 0, "count": 0}


def test_retired_inventory_never_becomes_a_live_source_or_incident():
    history = {"vercel": {"data": {}, "at": NOW, "code": "denied"}}
    assert "vercel" not in monitor.INTERVAL
    assert "vercel" not in monitor.issues(history, NOW)
    assert all(row["id"] != "backup_vercel" for row in monitor.signals(history, NOW))
    assert monitor.INTERVAL["web"] == 900


@pytest.mark.skipif(not os.getenv("BACKUP_TEST_PORT"), reason="requires local disposable PostgreSQL and backup_schema.sql")
def test_journal_is_append_only_and_idempotent():
    async def check():
        conn = await asyncpg.connect(host="127.0.0.1", user="tradeapp_ops_app", database="tradeapp_ops", port=int(os.environ["BACKUP_TEST_PORT"]))
        try:
            async with conn.transaction():
                e = db.event("aws", "copy", "failed", run=RUN)
                await db.append(conn, [e, e, db.event("aws", "copy", "passed", run=RUN)])
                rows = await db.logs(conn, limit=1, run=RUN)
                assert rows["next"] and rows["events"][0]["result"] == "passed"
                old = await db.logs(conn, limit=2, run=RUN, before=tuple(map(int, rows["next"].split("."))))
                assert [x["result"] for x in old["events"]] == ["failed"]
                attempt = "b"*32
                await db.append(conn, [
                    db.event("aws", "copy", "started", run=attempt, attempt=attempt),
                    db.event("aws", "copy", "passed", run=RUN, attempt=attempt)])
                linked = await db.logs(conn, limit=10, run=RUN, result="started")
                assert [x["run"] for x in linked["events"]] == [attempt]
                linked = await db.logs(conn, limit=10, run=attempt)
                assert [x["run"] for x in linked["events"]] == [RUN, attempt]
                assert await db.verify(conn)
                assert not await conn.fetchval("SELECT has_table_privilege(current_user,'backup.journal','UPDATE,DELETE,TRUNCATE')")
                await monitor.reconcile(conn, NOW)
                values = await db.states(conn)
                alert = values["alerts"]["billing"]
                body = noc.Control(action="ack", reason="incident", target=alert["id"])
                await noc.record_control(conn, body, "operator", "test")
                with pytest.raises(HTTPException):
                    await noc.record_control(conn, body, "operator", "test")
                assert await db.verify(conn)
                await db.put(conn, "events", {"at": 1, "success": 1, "data": {"through": 1}})
                stamp = "SELECT updated_at FROM backup.state WHERE name='events'"
                first = await conn.fetchval(stamp)
                await db.put(conn, "events", {"at": 2, "success": 2, "data": {"through": 2}})
                assert await conn.fetchval(stamp) == first
                await db.put(conn, "events", {"at": 3, "data": {"rejected": 1}})
                assert await conn.fetchval(stamp) > first
                assert await db.claim(conn, "test", 60) and not await db.claim(conn, "test", 60)

                @asynccontextmanager
                async def connected():
                    yield conn
                with patch.object(noc, "session", connected), patch.object(monitor, "enabled", lambda: True):
                    before = await noc.pulse({})
                    await db.put(conn, "events", {"at": 9, "data": {"rejected": 1}})  # read again, nothing new
                    after = await noc.pulse({})
                assert before["checks"]["events"] == [3, None] and after["checks"]["events"] == [9, None]
                assert after["revision"] == before["revision"] and "alerts" not in after["checks"]
                raise Rollback()
        finally:
            await conn.close()

    class Rollback(Exception):
        pass

    with pytest.raises(Rollback):
        asyncio.run(check())


def test_optional_reads_and_actions_start_disabled(monkeypatch):
    for name in ("BACKUP_AWS_BILLING", "BACKUP_KIT_REPORT", "BACKUP_S3_FILTER_ID",
                 "BACKUP_RAILWAY_RETRY_TOKEN", "BACKUP_DRILL_FUNCTION", "BACKUP_DRILL_ACCESS_KEY_ID",
                 "BACKUP_DRILL_SECRET_ACCESS_KEY"):
        monkeypatch.delenv(name, raising=False)
    assert not any(noc.actions().values())
    for key in monitor.OPTIONAL:
        with pytest.raises(sources.Missing):
            asyncio.run(monitor.capture(key, NOW, {}))
    monkeypatch.setenv("BACKUP_RAILWAY_TOKEN", "test-read")
    assert not noc.actions()["retry"]
    with pytest.raises(ValueError):
        asyncio.run(sources.neon("unexpected", NOW))


def test_spend_limit_rejects_invalid_input(monkeypatch):
    for raw in ("0", "²", "9"*5000, "-1", "4.25", ""):
        monkeypatch.setenv("BACKUP_SPEND_LIMIT_USD", raw)
        assert monitor.spend_limit() is None
    monkeypatch.setenv("BACKUP_SPEND_LIMIT_USD", "10")
    assert monitor.spend_limit() == 10


def test_independent_deduplicated_alert_signals():
    row = {"at": NOW, "code": "ok", "data": {"latest": NOW, "schedules": 1}}
    data = {"redis": row, "billing": {**row, "data": {"latest": None}}, "heartbeat": {"at": NOW}}
    first = {p["id"]: p for p in monitor.signals(data, NOW)}
    assert first["backup_redis"]["status"] == "healthy"
    assert first["backup_billing"]["status"] == "failed"
    assert "backup_vercel" not in first
    again = {p["id"]: p for p in monitor.signals(data, NOW+60)}
    assert again["backup_billing"]["checked_at"] == first["backup_billing"]["checked_at"]
    data["billing"] = {"at": NOW+900, "code": "disabled"}
    assert not any(p["id"] == "backup_billing" for p in monitor.signals(data, NOW+900))


def test_launch_requires_fresh_inventory_and_confirmation(monkeypatch):
    async def fake_state(conn):
        return {"heartbeat": {"at": NOW}, "points": {"code": "ok", "at": NOW, "data": {"points": [{"run": RUN}]}}}

    class Conn:
        async def execute(self, query):
            assert "backup-controls" in query

    monkeypatch.setattr(noc, "actions", lambda: {"verify": True, "retry": False})
    monkeypatch.setattr(db, "states", fake_state)
    monkeypatch.setattr(noc.time, "time", lambda: NOW)
    for point, confirmed, code in [(RUN, False, 403), ("unlisted", True, 409)]:
        body = noc.Control(action="verify", target=point, reason="exercise", confirmed=confirmed)
        with pytest.raises(HTTPException) as err:
            asyncio.run(noc.record_control(Conn(), body, "op", "token"))
        assert err.value.status_code == code


def test_frontend_receipts_are_read_only_and_bound_to_release(monkeypatch):
    monkeypatch.setenv("BACKUP_WEB_BUCKET", "archive")
    monkeypatch.setenv("APP_STAGE", "development")
    reports = {}

    class S3:
        def list_objects_v2(self, **kwargs):
            assert kwargs == {"Bucket": "archive", "Prefix": "reports/", "MaxKeys": 10}
            return {"Contents": [{"Key": k} for k in reports]}

        def get_object(self, Bucket, Key):
            assert Bucket == "archive" and Key.startswith("reports/")
            doc = reports[Key]
            return {"Body": io.BytesIO(json.dumps(doc).encode()),
                    "LastModified": datetime.fromtimestamp(doc["at"], timezone.utc)}

    monkeypatch.setattr(aws, "client", lambda service: S3())

    def read():
        data, events = aws.collect("web", NOW, {})
        values = {"web": {"at": NOW, "code": "ok", "data": data}}
        return monitor.issues(values, NOW).get("web"), data, events

    assert read()[0]["severity"] == "critical"
    doc = dict(action="archive", status="passed", files=188, count=1, commit="a"*40,
               digest="b"*64, at=NOW-40, version=1, unexpected="ignore")
    reports["reports/archive.json"] = doc
    assert read()[0]["severity"] == "warning"
    verify = reports["reports/verify.json"] = dict(doc, action="verify", digest="c"*64)
    assert "awaits" in read()[0]["problem"]
    verify.update(digest=doc["digest"])
    issue, data, events = read()
    assert not issue and data["files"] == 188 and len(events) == 2
    assert "ignore" not in str((data, events)) and events == read()[2]
    verify.update(at=NOW-9*86400)
    assert "overdue" in read()[0]["problem"]
    reports["reports/deploy.json"] = dict(action="deploy", status="started", at=NOW-1300, version=1)
    assert "overdue" in read()[0]["problem"]
    verify.update(at=NOW)
    assert read()[0]["severity"] == "warning" and "drill" in read()[0]["problem"]
    reports["reports/deploy.json"]["status"] = "failed"
    assert read()[0]["severity"] == "warning" and "deploy failed" in read()[0]["problem"]
    del reports["reports/archive.json"]
    assert read()[0]["severity"] == "critical" and "No archived" in read()[0]["problem"]
    for change in ({"count": 31}, {"digest": "not a digest"}, {"at": NOW+120},
                   {"action": "deploy"}, {"unexpected": "x"*2049}):
        reports["reports/archive.json"] = dict(doc, **change)
        with pytest.raises(ValueError):
            read()


@pytest.mark.parametrize("tested", [True, False])
def test_frontend_incident_opens_and_clears_across_delayed_polls(tested):
    evidence = ops_alerts.Evidence()
    period = monitor.INTERVAL["web"] + 60
    failed = {"archive_status": "failed"}
    recovered = dict(archive_status="passed", verify_status="passed", verify_at=NOW,
                     archive_commit="c", verify_commit="c" if tested else "previous", archive_digest="d", verify_digest="d",
                     deploy_status="failed")

    def observe(elapsed, collected, data):
        values = {"web": {"at": NOW+collected, "code": "ok", "data": data}}
        probes = monitor.signals(values, NOW+elapsed)
        incidents, clear = ops_alerts.evaluate(db={}, api={}, jobs=[], flows=[], th={}, probes=probes)
        with patch.object(ops_alerts, "time") as clock:
            clock.monotonic.return_value = elapsed
            opened, closed = evidence.update(incidents, clear)
        return any(i["service"] == "backup_web" for i in opened), "backup_web" in closed

    assert observe(0, 0, failed) == (False, False)
    assert observe(60, 0, failed) == (False, False)  # same reading
    assert observe(period, period, failed) == (True, False)
    assert observe(2*period, 2*period, recovered) == (False, False)
    assert observe(2*period+60, 2*period, recovered) == (False, False)
    assert observe(3*period, 3*period, recovered) == (False, True)
    # A long collector gap must break the evidence chain.
    assert observe(4*period, 4*period, failed) == (False, False)
    assert observe(6*period, 6*period, failed) == (False, False)


def test_archive_and_verification_need_their_own_evidence():
    passed = dict(archive_status="passed", archive_commit="new", archive_digest="digest")

    def readings(data, code="ok", age=0):
        values = {"web": {"at": NOW-age, "code": code, "data": data}}
        return {p["id"]: p["status"] for p in monitor.signals(values, NOW) if p["id"].startswith("backup_web")}

    archive_only = {"backup_web": "healthy"}
    assert readings(passed) == archive_only
    assert readings(dict(passed, verify_status="started", verify_at=NOW)) == archive_only
    verified = dict(passed, verify_status="passed", verify_at=NOW, verify_commit="new", verify_digest="digest")
    assert readings(verified) == {**archive_only, "backup_web_verify": "healthy"}
    assert readings(dict(verified, verify_digest="previous")) == archive_only
    assert readings(dict(verified, verify_at=NOW-9*86400)) == archive_only
    for receipt in [dict(verify_status="failed"), dict(verify_status="started", verify_at=NOW-1201)]:
        assert readings({**passed, **receipt}) == {**archive_only, "backup_web_verify": "failed"}
        assert readings(dict(receipt, archive_status="failed")) == {
            "backup_web": "failed", "backup_web_verify": "failed"}
    assert readings(dict(verified, archive_status="started", archive_at=NOW)) == {}
    assert readings(dict(verified, archive_status="started", archive_at=NOW-1201)) == {"backup_web": "failed"}
    assert readings({}) == {"backup_web": "failed"}
    assert readings(verified, "disabled") == {}
    assert readings(verified, "denied") == {"backup_web": "failed"}
    assert readings(verified, age=2000) == {"backup_web": "failed"}


def test_pending_or_mismatched_test_breaks_verification_streak_but_not_archive_recovery():
    evidence = ops_alerts.Evidence()
    verified = dict(archive_status="passed", archive_commit="c", archive_digest="d",
                    verify_status="passed", verify_commit="c", verify_digest="d", verify_at=NOW)

    def observe(offset, **changes):
        values = {"web": {"at": NOW+offset, "code": "ok", "data": {**verified, **changes}}}
        probes = monitor.signals(values, NOW+offset)
        with patch.object(ops_alerts, "time") as clock:
            clock.monotonic.return_value = offset
            opened, closed = evidence.update(*ops_alerts.evaluate(db={}, api={}, jobs=[], flows=[], th={}, probes=probes))
        return {item["service"] for item in opened}, set(closed)

    assert observe(0, verify_status="failed") == (set(), set())
    assert observe(960, verify_status="failed") == ({"backup_web_verify"}, {"backup_web"})
    assert observe(1920) == (set(), {"backup_web"})
    assert observe(1980, verify_commit="other") == (set(), {"backup_web"})
    assert observe(2040) == (set(), {"backup_web"})
    assert observe(3000) == (set(), {"backup_web", "backup_web_verify"})


@pytest.mark.skipif(not os.getenv("BACKUP_TEST_PORT"), reason="requires disposable Operations PostgreSQL")
def test_handed_over_archive_recovers_while_latest_build_awaits_a_test():
    async def check():
        conn = await asyncpg.connect(host="127.0.0.1", user="tradeapp_ops_app", database="tradeapp_ops",
                                     port=int(os.environ["BACKUP_TEST_PORT"]))
        transaction = conn.transaction()
        await transaction.start()
        try:
            incident = await ops_lifecycle.raise_(conn, "old", {
                "service": "backup_web", "severity": "P2", "message": "Backup NOC · web · Frontend archive failed"})
            await ops_lifecycle.hand_over(conn, ["old"], "system", "release")
            evidence = ops_alerts.Evidence()
            data = dict(archive_status="passed", archive_commit="new", archive_digest="new",
                        verify_status="passed", verify_commit="previous", verify_digest="previous", verify_at=NOW)
            for index, offset in enumerate((0, 0, 960, 960)):
                now = NOW + offset
                values = {"web": {"at": now, "code": "ok", "data": data}}
                assert monitor.issues(values, now)["web"]["problem"] == "Latest build awaits a restore test"
                probes = monitor.signals(values, now)
                _, cleared = evidence.update(*ops_alerts.evaluate(db={}, api={}, jobs=[], flows=[], th={}, probes=probes))
                if "backup_web" in cleared:
                    await ops_lifecycle.clear(conn, "new", "backup_web")
                assert await conn.fetchval("SELECT resolved_at IS NOT NULL FROM ops.incidents WHERE id=$1",
                                           incident) == (index >= 2)
            assert await conn.fetchval("""SELECT count(*) FROM ops.alert_events
                WHERE incident_id=$1 AND kind='resolved'""", incident) == 1
        finally:
            await transaction.rollback()
            await conn.close()

    asyncio.run(check())


def test_pulse_reads_a_consistent_revision_in_one_query(monkeypatch):
    from unittest.mock import AsyncMock

    conn = AsyncMock()
    conn.fetchrow.return_value = {"rev": 17, "latest": NOW, "beat": json.dumps({"at": NOW + 10}),
                                  "checks": json.dumps({"vault": [NOW + 9, NOW + 9]})}

    @asynccontextmanager
    async def connected():
        yield conn

    monkeypatch.setattr(noc, "session", connected)
    monkeypatch.setattr(monitor, "enabled", lambda: True)
    assert asyncio.run(noc.pulse({})) == {"enabled": True, "revision": f"17-{NOW}", "at": NOW + 10,
                                          "checks": {"vault": [NOW + 9, NOW + 9]}}
    conn.fetchrow.assert_awaited_once()
    conn.fetchval.assert_not_awaited()
    conn.fetchrow.return_value = {"rev": 0, "latest": None, "beat": None, "checks": None}
    assert asyncio.run(noc.pulse({})) == {"enabled": True, "revision": "0-None", "at": None, "checks": {}}
