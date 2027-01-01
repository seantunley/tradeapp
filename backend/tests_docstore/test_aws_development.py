"""Development deployment contracts. No provider access or credentials."""
import asyncio
import json
import time
import pytest
from core import aws_development as dev, aws_backup, noc_alerts, noc_status, operations_catalogue
from notifications.channels.base import Message, Refused
from notifications.channels.email import postmark, smtp
from notifications.channels.sms import bulksms


@pytest.fixture()
def site(monkeypatch, tmp_path):
    monkeypatch.setattr(dev, "ROOT", tmp_path)
    monkeypatch.setenv("APP_STAGE", "development")
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "aws-cpt-dev")
    monkeypatch.setenv("APP_PUBLIC_URL", dev.SITE)
    monkeypatch.setenv("BILLING_ENABLED", "true")
    monkeypatch.setenv("LAGO_API_URL", "https://billing.example.invalid")
    monkeypatch.setenv("LAGO_API_KEY", "fixture")
    (tmp_path / 'recipients.json').write_text(json.dumps({"email": "demo@example.invalid", "sms": "+27820000000"}))
    return tmp_path


def test_exact_scope_and_original_deployment(site, monkeypatch):
    assert dev.allowed("email", "DEMO@example.invalid")
    assert dev.allowed("sms", "+27820000000")
    for address in ("demo@example.invalid,extra@example.invalid", "demo@example.invalid\n", "", None):
        assert not dev.allowed("email", address)
    assert not dev.allowed("sms", "+27820000001")
    assert not dev.allowed("push", "device")
    assert dev.queued() == {"aws_development_notice": True}
    (site / "recipients.json").unlink()
    assert not dev.allowed("sms", "+27820000000")
    monkeypatch.setenv("APP_STAGE", "production")
    assert not dev.active() and not dev.allowed("email", "demo@example.invalid")
    monkeypatch.setattr(dev, "ROOT", site / "absent")
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "original")
    monkeypatch.setenv("APP_PUBLIC_URL", "https://original.example")
    assert not dev.selected() and not dev.queued() and dev.allowed("email", "other@example.invalid")


def test_provider_rejection_precedes_network(site):
    for send, value in [(postmark.send, "other@example.invalid"), (smtp.send, "other@example.invalid"),
                        (bulksms.send, "+27820000001")]:
        with pytest.raises(Refused):
            asyncio.run(send(None, Message("test", value, "test")))


def test_whatsapp_denied_even_with_provider_and_matching_number(site, monkeypatch):
    import httpx
    from core import saved_searches
    monkeypatch.setenv("WHATSAPP_TOKEN", "fixture")
    monkeypatch.setenv("WHATSAPP_PHONE_NUMBER_ID", "fixture")
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: pytest.fail("WhatsApp attempted network access"))
    (site / "recipients.json").write_text(json.dumps({"whatsapp": "27820000000"}))
    user = {"dealer_info": {"phone": "0820000000"}}
    assert saved_searches.whatsapp_off(user)
    assert asyncio.run(saved_searches._whatsapp(user, "Test", "Car"))


def test_stale_and_malformed(site):
    path = site / "health.json"
    for text in ("[]", "{}", "x"*4200, '{"at":true,"version":1}', '{"at":101,"version":1}'):
        path.write_text(text)
        assert dev.evidence(100) == {}
    path.write_text(json.dumps({"version": 1, "at": 100, "copy": 101, "lago": "true", "private": "hidden"}))
    assert dev.evidence(100) == {"at": 100}
    assert dev.evidence(281) == {}


def test_relay_warnings_reach_external_monitor(site):
    now = 1700000000
    path = site / "health.json"
    for flags, ok in [({}, True), ({"relay_client": True, "relay_server": True}, True),
                      ({"relay_client": True, "relay_server": False}, False),
                      ({"relay_client": False, "relay_server": True}, False),
                      ({"relay_client": True}, False), ({"relay_server": "yes"}, False)]:
        path.write_text(json.dumps(dict(_healthy(now), lago=True, **flags)))
        assert dev.monitor_ok(now) is ok


def _healthy(now):
    return dict.fromkeys(dev.HEALTH, True) | dict(version=1, at=now, copy=now-100, restore=now-86400,
        matched=True, last_failed=False, restore_failed=False, web_verified=True, db_backup=True, ops_backup=True,
        kit_verified=True, railway_verified=True)


def test_backup_proofs_and_weekly_drill(site):
    now = 1000000
    path = site / "health.json"
    path.write_text(json.dumps(_healthy(now)))
    readings = dict(cape=dev.evidence(now), heartbeat=dict(at=now), integrity=dict(valid=True))
    assert not aws_backup.issues(readings, now)  # yesterday's successful drill survives a new copy
    assert noc_status.backups(readings, [], now)["tone"] == "green"
    assert "vault" in aws_backup.issues(readings, now+181)
    for value in (None, now+1, now-dev.DRILL_MAX_AGE):
        path.write_text(json.dumps(dict(_healthy(now), restore=value, kit_verified="yes", railway_verified=1)))
        readings["cape"] = dev.evidence(now)
        report = aws_backup.issues(readings, now)
        assert set(report) == {"restore", "kit", "points"} and report["restore"]["severity"] == "critical"
    readings["cape"].update(restore=now-1, restore_failed=True)
    assert "failed" in aws_backup.issues(readings, now)["restore"]["problem"]


@pytest.mark.parametrize("panel,component", [
    ("operations", "api"), ("operations", "market"), ("operations", "gateway"),
    ("operations", "notifications"), ("security", "tunnel"), ("billing", "lago")])
def test_confirmed_failure_alerts_and_missing_data_does_not_clear(site, panel, component):
    base = noc_status.panel(panel, [])
    failed = noc_status.deployment(base, panel, {component: False})
    told, kind, fresh = noc_alerts.step({}, failed, 1)
    assert kind == "red" and fresh[0]["key"] == "cape_" + component
    assert failed["tone"] == "red" and failed["headline"] == fresh[0]["title"]
    waiting = noc_status.deployment(base, panel, {})
    told, kind, _ = noc_alerts.step(told, waiting, 2)
    assert kind is None and told["open"]
    assert noc_alerts.step(told, noc_status.deployment(base, panel, {component: True}), 3)[1] == "clear"


@pytest.mark.parametrize("lago", [False, None])
def test_planned_billing_pause_excludes_only_lago(site, monkeypatch, lago):
    now = 1000000
    path = site / "health.json"
    doc = dict(_healthy(now), lago=lago)
    path.write_text(json.dumps(doc))
    assert not dev.monitor_ok(now)
    monkeypatch.setenv("BILLING_ENABLED", "false")
    assert dev.monitor_ok(now)
    for base in (noc_status.billing({"enabled": False}), noc_status.panel("billing", [])):
        panel = noc_status.deployment(base, "billing", dev.evidence(now))
        assert panel["tone"] == base["tone"] and not panel["problems"]
        assert not panel["unsure"] and noc_alerts.step({}, panel, 1)[1] is None
    for failure in (dict(market=False), dict(last_failed=True), dict(at=now-181)):
        path.write_text(json.dumps(doc | failure))
        assert not dev.monitor_ok(now)
    monkeypatch.setenv("BILLING_ENABLED", "true")
    path.write_text(json.dumps(doc))
    assert not dev.monitor_ok(now)
    panel = noc_status.deployment(noc_status.panel("billing", []), "billing", dev.evidence(now))
    assert panel["tone"] == ("red" if lago is False else "amber")


def test_live_signal_is_aggregate_and_independent_of_api_liveness(site, monkeypatch):
    from fastapi import Response
    from routes.operations import live

    def signal():
        response = Response()
        assert asyncio.run(live(response)) == {"status": "alive"}
        assert response.headers["cache-control"] == "no-store"
        return response.headers.get("x-tradeapp-dev-check")

    now = int(time.time())
    path = site / "health.json"
    assert signal() == "attention"
    path.write_text(json.dumps(_healthy(now)))
    assert signal() == "ok"
    renewal = dict(_healthy(now), relay_server=True, relay_client=False)
    path.write_text(json.dumps(renewal))
    assert signal() == "renew"
    for fault in ({"last_failed": True}, {"market": False}, {"ops_backup": False}):
        path.write_text(json.dumps(renewal | fault))
        assert signal() == "attention"
    for change in ([{key: False} for key in (*dev.HEALTH, "db_backup", "ops_backup", "matched")] +
                   [dict(last_failed=True), dict(restore_failed=True), dict(at=now-181), dict(copy=now-26*3600),
                    dict(restore=now-dev.DRILL_MAX_AGE), dict(copy=None), dict(restore_failed="false")]):
        path.write_text(json.dumps(_healthy(now) | change))
        assert signal() == "attention", change
    monkeypatch.setenv("APP_STAGE", "production")
    assert signal() is None


def test_aws_surfaces(site):
    graph = operations_catalogue.topology({})
    assert {n["id"] for n in graph["nodes"]} >= {"market", "lago", "valkey", "operations_db"}
    for key in dev.NOTES:
        out = noc_status.deployment(noc_status.panel(key, []), key, {})
        assert out["note"] and out["tone"] == ("green" if key in ("costs", "backups") else "amber")
        missing = noc_status.deployment(noc_status.panel(key, [], tone="unknown"), key, {})
        assert missing["tone"] == "unknown"
