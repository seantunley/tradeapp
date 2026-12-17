"""No outbound calls. Test the worker and the actual embedded dispatcher with a fake ECS client."""
import json
import sys
import textwrap
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import pytest

import run


def test_counter_churn_discards_partial_dump_and_stops(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(run.time, "sleep", calls.append)
    monkeypatch.setattr(run, "POINT", None)

    def changing(params, folder):
        (folder / "database.dump").mkdir()
        raise ValueError("Counters changed, retry")

    monkeypatch.setattr(run.database, "dump", changing)
    with pytest.raises(ValueError, match="Counters"):
        run.snapshot({}, tmp_path)
    assert calls == [2, 4]
    fail = Mock(side_effect=ValueError("Writer login refused"))
    monkeypatch.setattr(run.database, "dump", fail)
    with pytest.raises(ValueError, match="Writer"):
        run.snapshot({}, tmp_path)
    fail.assert_called_once()


def test_superseded_request_never_verifies_another_point(monkeypatch, tmp_path):
    monkeypatch.setenv("BACKUP_COPY_REQUEST", "a" * 32)
    monkeypatch.setattr(run, "latest", lambda *args: "1800000000-" + "b" * 32)
    monkeypatch.setattr(run, "POINT", None)
    monkeypatch.setattr(run, "STAGE", "configuration")
    with pytest.raises(ValueError, match="Superseded"):
        run.restore(tmp_path, tmp_path, None, None, "bucket", "key", [])


def embedded(name):
    source = Path(__file__).with_name("stack.yaml").read_text().split("  " + name + ":\n")[1]
    code = textwrap.dedent(source.split("ZipFile: |\n")[1].split("  " + name + "Delivery:")[0])
    scope = {}
    exec(compile(code, name, "exec"), scope)
    return scope["handler"]


@pytest.mark.parametrize("exit_code", [0, 1, None])
def test_bridge_waits_for_correct_stop_event(monkeypatch, capsys, exit_code):
    ecs = Mock()
    ecs.run_task.return_value = {"tasks": [{"taskArn": "task-id"}]}
    monkeypatch.setitem(sys.modules, "boto3", SimpleNamespace(client=lambda name: ecs))
    for setting in ("CLUSTER", "SUBNET", "GROUP"):
        monkeypatch.setenv(setting, setting)
    monkeypatch.setenv("TASK", "COPY")
    launch = embedded("ManualCopy")
    token = "a" * 32
    with pytest.raises(ValueError):
        launch({"request": token, "command": "other"}, None)
    ecs.run_task.assert_not_called()
    launch({"request": token}, None)
    ecs.describe_tasks.assert_not_called()
    assert json.loads(capsys.readouterr().out)["outcome"] == "submitted"
    first = ecs.run_task.call_args.kwargs
    assert first["taskDefinition"] == "COPY" and first["group"] == "noc-copy-" + token
    monkeypatch.setenv("TASK", "VERIFY")
    monkeypatch.setenv("SOURCE_TASK", "COPY")
    verify = embedded("ManualVerify")
    detail = {"group": first["group"], "lastStatus": "STOPPED", "taskDefinitionArn": "COPY",
              "clusterArn": "CLUSTER", "containers": [{"name": "recovery", "exitCode": exit_code}]}
    event = {"source": "aws.ecs", "detail-type": "ECS Task State Change", "detail": detail}
    for wrong in ({"group": "family:scheduled"}, {"taskDefinitionArn": "VERIFY"},
                  {"lastStatus": "RUNNING"}, {"clusterArn": "other"}):
        verify({**event, "detail": {**detail, **wrong}}, None)
    assert ecs.run_task.call_count == 1
    # A stop event arrives independently of the original Lambda lifetime.
    verify(event, None)
    outcome = json.loads(capsys.readouterr().out)
    assert outcome["stage"] == "restore_dispatch" and outcome["attempt"] == token
    if exit_code != 0:
        assert outcome["outcome"] == "blocked" and ecs.run_task.call_count == 1
        return
    assert outcome["outcome"] == "submitted"
    second = ecs.run_task.call_args.kwargs
    assert second["taskDefinition"] == "VERIFY" and second["clientToken"] == "VERIFY" + token
    assert first["overrides"] == second["overrides"] == {"containerOverrides": [{"name": "recovery", "environment": [
        {"name": "BACKUP_COPY_REQUEST", "value": token}]}]}
    verify(event, None)
    assert ecs.run_task.call_args.kwargs == second  # identical ECS idempotency key on redelivery
    capsys.readouterr()
    ecs.run_task.return_value = {"failures": [{"reason": "private"}]}
    with pytest.raises(RuntimeError, match="unconfirmed"):
        verify(event, None)
    logs = capsys.readouterr().out
    assert json.loads(logs)["outcome"] == "failed" and "private" not in logs
