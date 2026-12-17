"""No outbound calls. Test the worker and the actual embedded dispatcher with a fake ECS client."""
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


@pytest.mark.parametrize("exit_code", [0, 1])
def test_bridge_has_fixed_tasks_and_waits_for_copy(monkeypatch, exit_code):
    source = Path(__file__).with_name("stack.yaml").read_text().split("  ManualCopy:\n")[1]
    code = textwrap.dedent(source.split("ZipFile: |\n")[1].split("  ManualCopyDelivery:")[0])
    ecs = Mock()
    ecs.run_task.return_value = {"tasks": [{"taskArn": "copy-id"}]}
    ecs.describe_tasks.return_value = {"tasks": [{"lastStatus": "STOPPED", "containers": [
        {"name": "recovery", "exitCode": exit_code}]}]}
    monkeypatch.setitem(sys.modules, "boto3", SimpleNamespace(client=lambda name: ecs))
    monkeypatch.setattr(run.time, "sleep", lambda seconds: None)
    for setting in ("CLUSTER", "SUBNET", "GROUP", "COPY", "VERIFY"):
        monkeypatch.setenv(setting, setting)
    scope = {}
    exec(compile(code, "ManualCopy", "exec"), scope)
    context = SimpleNamespace(get_remaining_time_in_millis=lambda: 850000)
    event = {"request": "a" * 32}
    with pytest.raises(ValueError):
        scope["handler"]({**event, "command": "other"}, context)
    ecs.run_task.assert_not_called()
    if exit_code:
        with pytest.raises(RuntimeError, match="Capture failed"):
            scope["handler"](event, context)
    else:
        scope["handler"](event, context)
    launches = ecs.run_task.call_args_list
    assert [call.kwargs["taskDefinition"] for call in launches] == (["COPY"] if exit_code else ["COPY", "VERIFY"])
    for call in launches:
        assert call.kwargs["overrides"]["containerOverrides"] == [{"name": "recovery", "environment": [
            {"name": "BACKUP_COPY_REQUEST", "value": event["request"]}]}]
