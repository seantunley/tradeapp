"""Development deployment contracts. No provider access or credentials."""
import asyncio
import json
import pytest
from core import aws_development as dev, aws_backup, noc_status, operations_catalogue
from notifications.channels.base import Message, Refused
from notifications.channels.email import postmark, smtp
from notifications.channels.sms import bulksms


@pytest.fixture()
def site(monkeypatch, tmp_path):
    monkeypatch.setattr(dev, "ROOT", tmp_path)
    monkeypatch.setenv("APP_STAGE", "development")
    monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", "aws-cpt-dev")
    monkeypatch.setenv("APP_PUBLIC_URL", dev.SITE)
    (tmp_path / 'recipients.json').write_text(json.dumps({"email": "demo@example.invalid", "sms": "+27820000000"}))
    return tmp_path


def test_exact_scope_and_original_deployment(site, monkeypatch):
    assert dev.allowed("email", "DEMO@example.invalid")
    assert dev.allowed("sms", "+27820000000")
    for address in ("demo@example.invalid,extra@example.invalid", "demo@example.invalid\n", "", None):
        assert not dev.allowed("email", address)
    assert not dev.allowed("sms", "+27820000001")
    assert not dev.allowed("push", "device")
    assert dev.queued()["aws_development_notice"] is True
    assert "push" not in dev.queued()["channel"]["$in"]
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


def test_stale_and_malformed(site):
    path = site / "health.json"
    for text in ("[]", "{}", "x"*4200, '{"at":true,"version":1}', '{"at":101,"version":1}'):
        path.write_text(text)
        assert dev.evidence(100) == {}
    path.write_text(json.dumps({"version": 1, "at": 100, "copy": 101, "lago": "true", "private": "hidden"}))
    assert dev.evidence(100) == {"at": 100}
    assert dev.evidence(281) == {}


def test_aws_surfaces_and_missing_drill(site):
    readings = dict(cape=dict(at=500, copy=400, restore=300, timer=True, matched=True),
                    heartbeat=dict(at=500), integrity=dict(valid=True))
    report = aws_backup.issues(readings, 500)
    assert "restore" in report and "vault" not in report and "kit" in report
    readings["cape"]["restore"] = 450
    assert "restore" not in aws_backup.issues(readings, 500)
    assert "vault" in aws_backup.issues(readings, 800)
    graph = operations_catalogue.topology({})
    assert {n["id"] for n in graph["nodes"]} >= {"market", "lago", "valkey", "operations_db"}
    for key in dev.NOTES:
        out = noc_status.deployment(noc_status.panel(key, []), key, {})
        assert out["note"] and out["tone"] == ("green" if key in ("costs", "backups") else "amber")
        missing = noc_status.deployment(noc_status.panel(key, [], tone="unknown"), key, {})
        assert missing["tone"] == "unknown"
