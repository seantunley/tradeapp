"""What raises an incident (core/ops_alerts.py), from the #97 functionality review: no page for one failed request in
a quiet minute or one failed check, provider "not found" answers aren't failures, and provider outages, a filling
pool or disk and an expiring certificate do raise incidents."""
from core import ops_alerts, ops_telemetry
from routes.operations_thresholds import merged

TH = merged(None)
DB = {"status": "healthy", "latency_ms": 4}


def run(**over):
    args = {"db": DB, "api": {"requests": 0, "errors": 0, "p95_ms": None}, "probes": [], "jobs": [], "flows": [],
            "th": TH, **over}
    return {i["service"]: i for i in ops_alerts.evaluate(**args)}


def test_one_failed_request_in_a_quiet_minute_is_not_an_incident():
    assert "api" not in run(api={"requests": 1, "errors": 1, "p95_ms": 30})
    assert "api" not in run(api={"requests": 19, "errors": 5, "p95_ms": 30})          # below the minimum count
    raised = run(api={"requests": 40, "errors": 4, "p95_ms": 30})                      # 10% of 40, critical 5%
    assert raised["api"]["severity"] == "P2" and "4 of 40 requests failed" in raised["api"]["message"]
    assert "api" in run(api={"requests": 6, "errors": 0, "p95_ms": 2000})              # slow counts from 5 requests


def test_database_down_is_p1_and_slow_is_p2():
    assert run(db={"status": "failed"})["database"]["severity"] == "P1"
    assert run(db={"status": "healthy", "latency_ms": 900})["database"]["severity"] == "P2"


def test_provider_outages_pool_disk_and_certificates_raise_incidents():
    flows = [{"key": "Kredo", "requests": 30, "failures": 6}, {"key": "TransUnion", "requests": 10, "failures": 0}]
    raised = run(flows=flows, pool_pct=95, disk_pct=93, certs=[{"host": "a.example", "days_left": 5},
                                                               {"host": "b.example", "days_left": 60}])
    assert "6 of 40 calls failed" in raised["vehicle_reports"]["message"] and "Kredo 6 of 30" in raised["vehicle_reports"]["message"]
    assert raised["database_pool"]["severity"] == "P2" and raised["disk"]["severity"] == "P2"
    assert "a.example in 5 days" in raised["certificates"]["message"] and "b.example" not in raised["certificates"]["message"]
    quiet = run(flows=[{"key": "Kredo", "requests": 5, "failures": 5}], pool_pct=50, disk_pct=40)
    assert not {"vehicle_reports", "database_pool", "disk"} & set(quiet)               # 5 calls is too few to judge


def test_a_provider_saying_not_found_is_an_answer_not_a_failure():
    meter = ops_telemetry.Meter(client_errors_fail=True)
    for status in [404] * 20 + [200] * 5:
        meter.add("OutVIN", status, 100)
    meter.add("OutVIN", 503, 100)
    meter.add("OutVIN", 429, 100)
    meter.add("OutVIN", 401, 100)
    row = meter.summary(1)[0]
    assert row["failures"] == 3 and row["requests"] == 28 and row["client_errors"] == 22


def test_a_condition_opens_only_when_seen_twice_in_a_row():
    confirm = ops_alerts.Confirmer()
    db_down = [{"severity": "P1", "service": "database", "message": "m"}]
    assert confirm.confirm(db_down) == []                       # one failed check: nobody is paged
    assert confirm.confirm([]) == []                            # it passed again: the count starts over
    assert confirm.confirm(db_down) == []
    assert confirm.confirm(db_down) == db_down                  # twice in a row: it opens


def test_certificates_are_graded_by_the_thresholds_in_force():
    from routes.operations_insights import _graded
    levels = {"warn": 30, "crit": 10}
    assert [_graded({"host": "h", "days_left": d}, levels)["status"] for d in (45, 30, 10, 3)] == ["ok", "warn", "fail", "fail"]


def test_the_watchdog_pages_after_two_failures_and_reports_recovery_only_after_a_page():
    from scripts.operations_watchdog import transition
    assert transition(True, 0, False) is None                   # starting up healthy: nothing to say
    assert transition(False, 0, False) is None                  # one failed check: not yet
    assert transition(False, 1, False)["severity"] == "P0"
    assert transition(False, 5, True) is None                   # already paged
    assert transition(True, 3, True)["severity"] == "P4"
