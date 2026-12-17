"""Exercise the diagnostic gates without cloud calls or owner credentials."""
import asyncio
import json
import time
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from core import backup_aws, backup_monitor, backup_preflight as reader, noc_diagnostics as noc, recovery_status
from routes import backup_noc
from scripts import backup_repair


def test_reader_plan_is_select_only_and_bound_to_objects(monkeypatch):
    monkeypatch.setattr(reader.runtime, "COLLECTIONS", {"accounts"})
    monkeypatch.setattr(reader.runtime, "AUDIT", set())
    row = dict(ns="tradeapp", name="accounts", collection="accounts", seq=False, readable=False, writable=False, oid=1)
    sequence = dict(row, name="accounts_seq_seq", seq=True, oid=2)
    plan = reader.classify([row, sequence])
    assert plan["status"] == "missing" and plan["sequences"] == [0, 1]
    assert reader.classify([row, dict(sequence, oid=3)])["revision"] != plan["revision"]
    assert reader.classify([dict(row, writable=True)])["status"] == "unsafe"
    unknown = reader.classify([row, dict(sequence, collection="untrusted")])
    assert unknown["status"] == "review" and "untrusted" not in str(reader.report(unknown))
    assert reader.classify([dict(row, readable=True)])["status"] == "ok"


def test_report_does_not_forward_collector_fields_or_ordinary_admin_plans(monkeypatch):
    monkeypatch.setattr(reader.runtime, "COLLECTIONS", {"accounts"})
    monkeypatch.setattr(reader.runtime, "AUDIT", set())
    data = {"status": "missing", "at": 123, "tables": [0, 1], "revision": "a"*64,
            "detail": "private", "missing": [{"table": "accounts", "kind": "table", "raw": "private"}]}
    report = reader.report(data)
    assert set(report) == {"at", "status", "checks"} and report["checks"][1]["value"] == "0 of 1"
    allowed = reader.report(data, allow_plan=True)
    assert allowed["missing"] == [{"table": "accounts", "kind": "table"}]
    assert "private" not in str(allowed) and allowed["revision"] == data["revision"]
    data["missing"][0]["table"] = "unregistered"
    assert reader.report(data, allow_plan=True) == report


@pytest.mark.parametrize("operator,recent", [(False, True), (True, False), (True, True)])
def test_only_recent_operators_receive_the_plan(monkeypatch, operator, recent):
    from contextlib import asynccontextmanager
    from unittest.mock import MagicMock

    @asynccontextmanager
    async def session():
        yield MagicMock()

    monkeypatch.setattr(backup_monitor, "enabled", lambda: True)
    monkeypatch.setattr(backup_noc, "session", session)
    monkeypatch.setattr(backup_noc.ops_operator, "claims_of", lambda _: {})
    monkeypatch.setattr(backup_noc.ops_operator, "strong", lambda _: recent)
    monkeypatch.setattr(reader.runtime, "COLLECTIONS", {"accounts"})
    state = {"status": "missing", "at": int(time.time()), "revision": "c"*64,
             "missing": [{"table": "accounts", "kind": "table"}]}
    monkeypatch.setattr(backup_noc.db, "states", AsyncMock(return_value={"preflight": state}))
    monkeypatch.setattr(backup_noc.db, "timeline", AsyncMock(return_value=[]))
    monkeypatch.setattr(backup_noc.db, "logs", AsyncMock(return_value={"events": []}))
    result = asyncio.run(backup_noc.overview({"security_operator": operator}, None))
    assert ("missing" in result["diagnostic"]) == ("revision" in result["diagnostic"]) == (operator and recent)


def test_quiet_transfers_are_not_a_failed_request_feed():
    now = 1_800_000_000
    data = {"AllRequests": [[now-300, 5]], "BytesUploaded": [[now-4500, 100]], "4xxErrors": []}
    values = {"requests": {"code": "ok", "at": now, "data": data}}
    assert "requests" not in backup_monitor.issues(values, now)
    data["AllRequests"] = []
    assert backup_monitor.issues(values, now)["requests"]["severity"] == "warning"
    values["requests"]["code"] = "denied"
    assert "denied" in backup_monitor.issues(values, now)["requests"]["problem"]
    assert not any(item["id"] == "backup_requests" for item in backup_monitor.signals(values, now))


def test_missing_storage_metrics_are_separate_from_a_failed_copy():
    now = 1_800_000_000
    data = {"NumberOfObjects": [[now-86400, 1]]}
    values = {"storage": {"code": "ok", "at": now, "data": data},
              "vault": {"code": "ok", "at": now, "data": {"status": "failed", "source": "Copy failed",
                                                            "recovery": {"action": "Inspect capture"}}}}
    issues = backup_monitor.issues(values, now)
    assert issues["storage"]["severity"] == "warning" and issues["vault"]["severity"] == "critical"
    data["BucketSizeBytes"] = [[now-72*3600, 0]]
    assert "storage" not in backup_monitor.issues(values, now)
    assert "storage" in backup_monitor.issues(values, now+1)


def test_source_recheck_is_admin_only_bounded_and_does_not_run_recovery(monkeypatch):
    from contextlib import asynccontextmanager
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    @asynccontextmanager
    async def session():
        yield None

    app = FastAPI()
    app.include_router(backup_noc.router)
    client = TestClient(app)
    poll, probe, claim = AsyncMock(), AsyncMock(), AsyncMock(return_value=True)
    monkeypatch.setattr(backup_noc, "session", session)
    monkeypatch.setattr(backup_noc.db, "claim", claim)
    monkeypatch.setattr(backup_monitor, "poll", poll)
    monkeypatch.setattr(reader, "probe", probe)
    path = "/backups/check?source="
    assert client.post(path + "web").status_code in (401, 403)
    app.dependency_overrides[backup_noc.require_admin] = lambda: {"id": "admin"}
    for source in ("repair", "copy", "deploy", "verify", "https://example.invalid"):
        assert client.post(path + source).status_code == 422
    poll.assert_not_awaited()
    for source in ("web", "storage", "requests", "db", "ops", "billing", "redis", "kit"):
        result = client.post(path + source)
        assert result.json() == {"source": source} and "no-store" in result.headers["cache-control"]
        claim.assert_awaited_with(None, "diagnose-" + source, 60)
        assert poll.await_args.args[0] == source and poll.await_args.kwargs == {"manual": True}
    claim.return_value = False
    assert client.post(path + "storage").status_code == 429
    assert poll.await_count == 8
    probe.assert_not_awaited()


def test_missing_grant_raises_alert_before_copy():
    now = int(time.time())
    source = {"code": "ok", "at": now, "data": {"status": "healthy", "recovery": {"point": now}}}
    values = {"vault": source, "preflight": {"at": now, "status": "missing"}}
    assert "SELECT" in backup_monitor.issues(values, now)["preflight"]["problem"]
    values["preflight"]["status"] = "ok"
    assert "preflight" not in backup_monitor.issues(values, now)


def test_preflight_claim_before_next_copy(monkeypatch):
    now = 86400 * 20000 + 81900
    conn = AsyncMock()
    conn.__aenter__.return_value = conn
    monkeypatch.setattr(reader.store, "connection", lambda: conn)
    monkeypatch.setattr(reader.store, "state", AsyncMock(return_value={"status": "ok", "at": now - 60}))
    claim = AsyncMock(side_effect=[True, False])
    monkeypatch.setattr(reader.store, "claim", claim)
    probe = AsyncMock()
    monkeypatch.setattr(reader, "probe", probe)
    for offset in [-30, 0, 60]:
        asyncio.run(reader.scheduled(now + offset))
    probe.assert_awaited_once()
    claim.assert_awaited_with(conn, "preflight-daily", 1800)


@pytest.mark.parametrize("action", ["repair", "copy"])
def test_actions_require_fresh_review_and_single_claim(monkeypatch, action):
    now = int(time.time())
    check = {"at": now, "revision": "a"*64, "status": "missing" if action == "repair" else "ok"}
    values = {"heartbeat": {"at": now}, "preflight": check, "integrity": {"valid": True}}
    conn = AsyncMock()
    monkeypatch.setattr(backup_noc.db, "states", AsyncMock(return_value=values))
    monkeypatch.setattr(backup_noc, "actions", lambda: {action: True})
    claim = AsyncMock(side_effect=[True, False])
    monkeypatch.setattr(backup_noc.db, "claim", claim)
    receipt = AsyncMock()
    monkeypatch.setattr(backup_noc.db, "append", receipt)
    body = backup_noc.Control(action=action, target="old", confirmed=True, reason="incident")

    def record():
        asyncio.run(backup_noc.record_control(conn, body, "operator", "a"*32))
    with pytest.raises(HTTPException):
        record()
    body.target = check["revision"] if action == "repair" else str(now)
    body.confirmed = False
    with pytest.raises(HTTPException):
        record()
    body.confirmed = True
    check["at"] -= 180
    with pytest.raises(HTTPException):
        record()
    check["at"] = now
    claim.assert_not_awaited()
    record()
    with pytest.raises(HTTPException):
        record()
    receipt.assert_awaited_once()
    assert receipt.await_args.args[1][0]["result"] == "requested"


def test_owner_refuses_changed_plan(monkeypatch):
    conn = Mock(transaction=Mock(return_value=AsyncMock()), fetchval=AsyncMock(return_value=True), execute=AsyncMock())
    monkeypatch.setattr(reader, "inspect", AsyncMock(return_value={"status": "missing", "revision": "different"}))
    with pytest.raises(ValueError):
        asyncio.run(backup_repair.apply(conn, "a"*64))
    assert "GRANT" not in str(conn.execute.await_args_list)


def test_unavailable_never_echoes_provider_error_and_shares_reads(monkeypatch):
    fn = AsyncMock(side_effect=ValueError("sensitive"))
    monkeypatch.setattr(noc, "billing", fn)
    monkeypatch.setattr(noc, "_cache", {})
    monkeypatch.setattr(noc, "_inflight", {})

    async def run():
        return await asyncio.gather(noc.diagnose("billing"), noc.diagnose("billing"))
    first, second = asyncio.run(run())
    assert first == second and first["checks"][0]["state"] == "unknown"
    assert "sensitive" not in str(first)
    fn.assert_awaited_once()


def test_bad_receipt_is_bounded(monkeypatch):
    doc = dict(kind="copy", version=1, at=100, ok=False, stage="database_snapshot", reason="private")
    monkeypatch.setattr(recovery_status, "read", lambda *args: (json.dumps(doc).encode(), None))
    assert recovery_status.record("copy", 100)["reason"] is None
    doc["reason"] = "permission"
    assert recovery_status.record("copy", 100)["reason"] == "permission"


def test_copy_dispatch_fixed_function_and_request_only(monkeypatch):
    cloud = Mock()
    cloud.invoke.return_value = {"StatusCode": 202}
    monkeypatch.setenv("BACKUP_COPY_FUNCTION", "development-copy")
    monkeypatch.setattr(backup_aws, "client", lambda service: cloud)
    monkeypatch.setenv("APP_STAGE", "production")
    with pytest.raises(ValueError):
        backup_aws.start_copy("a"*32)
    cloud.invoke.assert_not_called()
    monkeypatch.setenv("APP_STAGE", "development")
    backup_aws.start_copy("a"*32)
    assert json.loads(cloud.invoke.call_args.kwargs["Payload"]) == {"request": "a"*32}


def test_operations_no_coverage_never_green(monkeypatch):
    from core import ops_readiness
    from routes import operations
    monkeypatch.setattr(ops_readiness, "check", AsyncMock(return_value={
        "ready": False, "checks": {"database": "read_only", "schema": "present"}}))
    monkeypatch.setattr(operations, "job_health", lambda: [
        {"enabled": True, "health": "unknown", "status": "running"}])
    monkeypatch.setattr(operations, "request_metrics", lambda: {"errors": None})
    assert [row["state"] for row in asyncio.run(noc.operations())] == ["bad", "bad", "ok", "unknown", "unknown"]


def test_security_never_exposes_trigger_or_rule_text(monkeypatch):
    from core import audit_integrity, security_wall
    monkeypatch.setattr(audit_integrity, "check_guard", AsyncMock(return_value=["private-trigger"]))
    monkeypatch.setattr(security_wall, "_scan_reading", lambda: {
        "error": False, "failed": ["private-rule"], "complete": False, "notices_failed": 1,
        "notices_nobody_to_send_to": True})
    rows = asyncio.run(noc.security())
    assert all(row["state"] == "bad" for row in rows)
    assert "private" not in str(rows)


def test_billing_off_and_exhausted_retries(monkeypatch):
    from core import billing_wall
    snapshot = AsyncMock(return_value={"enabled": False})
    monkeypatch.setattr(billing_wall, "snapshot", snapshot)
    assert asyncio.run(noc.billing())[0]["state"] == "unknown"
    snapshot.return_value = {"enabled": True, "anomalies": 0, "mail": {"failed": 1},
                             "jobs": {"sync": {"health": "failed"}, "checks": {"health": "healthy"},
                                      "seller_ready": True, "webhook_ready": True, "circuit_open": True},
                             "backlog": {"rejected": 2, "exhausted": 1}}
    bad = [row["label"] for row in asyncio.run(noc.billing()) if row["state"] == "bad"]
    assert bad == ["Billing sync", "Sync circuit", "Rejected charges", "Retries exhausted", "Failed mail"]


def test_diagnostic_route_is_fixed_admin_only_and_uncached(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from routes import operations_insights as api
    app = FastAPI()
    app.include_router(api.router)
    client = TestClient(app)
    monkeypatch.setattr(noc, "diagnose", AsyncMock(return_value={"at": 12, "checks": []}))
    path = "/operations/diagnostics/"
    assert client.post(path + "operations").status_code in (401, 403)
    noc.diagnose.assert_not_called()
    app.dependency_overrides[api.require_admin] = lambda: {"id": "admin"}
    assert client.post(path + "other").status_code == 422
    for area in ("operations", "billing", "security"):
        result = client.post(path + area)
        assert result.status_code == 200 and "no-store" in result.headers["cache-control"]
        noc.diagnose.assert_awaited_with(area)


def test_daily_failure_gets_one_distinct_confirmation(monkeypatch):
    now = 86400 * 20000 + 81900
    conn = AsyncMock()
    monkeypatch.setattr(reader.store, "connection", lambda: conn)
    monkeypatch.setattr(reader.store, "state", AsyncMock(return_value={"status": "missing", "at": now}))
    claim = AsyncMock(side_effect=[True, False])
    monkeypatch.setattr(reader.store, "claim", claim)
    probe = AsyncMock()
    monkeypatch.setattr(reader, "probe", probe)
    asyncio.run(reader.scheduled(now + 300))
    asyncio.run(reader.scheduled(now + 360))
    probe.assert_awaited_once()
    assert claim.await_args.args[1:] == ("preflight-confirm", 1800)


def test_owner_job_triggers_early_probe(monkeypatch):
    now = 86400 * 20000 + 10000
    conn = AsyncMock()
    monkeypatch.setattr(reader.store, "connection", lambda: conn)
    monkeypatch.setattr(reader.store, "state", AsyncMock(return_value={"status": "ok", "at": now - 301}))
    claim = AsyncMock(return_value=True)
    monkeypatch.setattr(reader.store, "claim", claim)
    marker = AsyncMock(side_effect=[False, True])
    monkeypatch.setattr(reader, "migration_due", marker)
    probe = AsyncMock()
    monkeypatch.setattr(reader, "probe", probe)
    asyncio.run(reader.scheduled(now))
    probe.assert_not_awaited()
    marker.assert_not_awaited()
    claim.assert_not_awaited()
    asyncio.run(reader.scheduled(now + 3300))
    assert claim.await_args.args[1:] == ("preflight-marker", 3600)
    probe.assert_not_awaited()
    asyncio.run(reader.scheduled(now + 6901))
    probe.assert_awaited_once()


def test_matching_vault_and_worker_failures_share_one_incident():
    now = int(time.time())
    stage = "database_snapshot"
    data = {"status": "failed", "source": "Capture", "recovery": {
        "job": "copy", "attempted": now, "stage": stage, "action": "Check now"}}
    values = {"vault": {"at": now, "code": "ok", "data": data},
              "durations": {"copy": {"at": now, "stage": stage, "result": "failed"}}}
    issues = backup_monitor.issues(values, now)
    assert "vault" in issues and "copy" not in issues
    values["durations"]["copy"]["at"] -= 600
    assert "copy" in backup_monitor.issues(values, now)


@pytest.mark.parametrize("status", ["missing", "unavailable", "unsafe", "review", "ok"])
@pytest.mark.parametrize("vault_status", ["failed", "degraded", "healthy"])
def test_reader_problem_never_hides_vault_or_age(status, vault_status):
    now = 1800000000
    stage = "database_snapshot"
    data = {"status": vault_status, "source": "Copy failed", "recovery": {
        "point": now-27*3600, "job": "copy", "attempted": now, "stage": stage, "action": "Check now"}}
    values = {"vault": {"at": now, "code": "ok", "data": data},
              "preflight": {"at": now-22000 if status == "ok" else now, "status": status},
              "durations": {"copy": {"at": now, "stage": stage, "result": "failed"}}}
    issues = backup_monitor.issues(values, now)
    assert issues["preflight"]["severity"] == "critical"
    assert issues["vault"]["problem"] == ("Recovery point is ageing" if vault_status == "healthy" else "Copy failed")
    assert ("copy" in issues) == (vault_status != "failed")
    values["vault"]["code"] = "denied"
    assert {"vault", "copy", "preflight"} <= backup_monitor.issues(values, now).keys()


def test_vault_and_preflight_have_distinct_evidence():
    now = 1800000000
    values = {"vault": {"at": now-60, "code": "ok", "data": {
        "status": "healthy", "recovery": {"point": now-100}}},
        "preflight": {"at": now, "status": "unavailable"}}
    rows = {row["id"]: row for row in backup_monitor.signals(values, now)}
    assert rows["backup_vault"]["status"] == "healthy"
    assert rows["backup_vault"]["checked_at"] == now-60
    assert rows["backup_preflight"]["status"] == "failed"
    assert rows["backup_preflight"]["checked_at"] == now


def test_dispatch_logs_are_bounded_and_distinct_from_worker_success():
    token = "a"*32
    event = {"job": "dispatch", "stage": "restore_dispatch", "attempt": token, "backup_event": 1,
             "outcome": "submitted", "reason": "sensitive"}
    def parse():
        return backup_aws.job({"message": json.dumps(event), "timestamp": 1800000000000, "eventId": "id"}, 1800000000)
    row = parse()
    assert row["kind"] == "dispatch" and row["run"] == token and row["result"] == "submitted"
    assert "sensitive" not in str(row)
    event["outcome"] = "passed"
    with pytest.raises(ValueError):
        parse()
