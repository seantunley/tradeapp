"""What raises an incident, and what confirms it cleared (core/ops_alerts.py), from the #97 reviews: no page for one
failed request in a quiet minute or one failed check, but 19 of 19 failing is an outage; unknown is never recovery;
a repeated reading counts once; each provider on its own; certificates checked without anyone looking."""
import asyncio

from core import ops_alerts, ops_telemetry
from routes.operations_thresholds import merged

TH = merged(None)
DB = {"status": "healthy", "latency_ms": 4, "observed_at": 1.0}


def run(**over):
    args = {"db": DB, "api": {"requests": 0, "errors": 0, "p95_ms": None, "minute": "m1"}, "probes": [], "jobs": [],
            "flows": [], "th": TH, **over}
    incidents, clear = ops_alerts.evaluate(**args)
    return {i["service"]: i for i in incidents}, clear


def test_quiet_minute_shows_outliers_without_opening_or_clearing_an_incident(monkeypatch):
    from routes import operations
    meter = ops_telemetry.Meter()
    monkeypatch.setattr(ops_telemetry, "endpoints", meter)
    meter.since = 1

    def minute():
        return operations.request_metrics(180, limit_ms=TH["api_p95_ms"]["crit"])

    for _ in range(14):
        meter.add("GET /api/x", 200, 150, now=125)
    for n in (1, 2):
        meter.add("POST /api/auth/login", 200, 1500, now=125)
        api = minute()
        assert api["isolated_slow"] and api["over_limit"] == n and api["p95_ms"] > 1400
        assert api["slowest_route"]["key"] == "POST /api/auth/login"
        raised, clear = run(api=api)
        assert "api" not in raised and "api" not in clear
        assert "api" in run(api={**api, "errors": 8})[0]
    meter.add("POST /api/auth/login", 200, 1500, now=125)
    assert not minute()["isolated_slow"] and "api" in run(api=minute())[0]
    for _ in range(4):
        meter.add("GET /api/x", 200, 150, now=125)
    assert "api" in run(api=minute())[0]


def test_error_rates_need_enough_requests_or_enough_failures():
    assert "api" not in run(api={"requests": 1, "errors": 1, "p95_ms": 30, "minute": "m"})[0]   # one in a quiet minute
    assert "api" in run(api={"requests": 19, "errors": 19, "p95_ms": 30, "minute": "m"})[0]     # 19 of 19 is an outage
    raised, _ = run(api={"requests": 40, "errors": 4, "p95_ms": 30, "minute": "m"})
    assert raised["api"]["severity"] == "P2" and "4 of 40 requests failed" in raised["api"]["message"]


def test_no_traffic_or_no_reading_is_unknown_never_recovery():
    _, clear = run(api={"requests": 0, "errors": 0, "p95_ms": None, "minute": "m"}, db={"status": "unknown"})
    assert "api" not in clear and "database" not in clear
    _, clear = run(api={"requests": 30, "errors": 0, "p95_ms": 40, "minute": "m"})
    assert clear["api"] == "m" and clear["database"] == "1.0"
    raised, clear = run(api={"requests": 9, "errors": 4, "p95_ms": 40, "minute": "m"})   # 44%: too few to alert,
    assert "api" not in raised and "api" not in clear                                    # and far from fine


def test_each_provider_alone_and_failure_classes():
    flows = [{"key": "Kredo", "requests": 200, "failures": 0}, {"key": "TransUnion", "requests": 6, "failures": 6}]
    raised, clear = run(flows=flows)
    assert "provider:TransUnion" in raised and "provider:Kredo" not in raised      # a busy healthy one hides nothing
    assert "provider:Kredo" in clear
    meter = ops_telemetry.Meter(client_errors_fail=True)
    for status in [404] * 20 + [200] * 5 + [503, 429, 401, 403]:
        meter.add("OutVIN", status, 100)
    assert meter.summary(1)[0]["failures"] == 4                                    # 404 "no data" is an answer


def test_pool_disk_and_certificates_raise_and_clear():
    import time
    now = time.time()
    raised, _ = run(pool_pct=95, disk_pct=93, certs=[{"host": "a.example", "days_left": 5, "read_at": now},
                                                     {"host": "b.example", "days_left": 60, "read_at": now}])
    assert {"database_pool", "disk"} <= set(raised) and "a.example in 5 days" in raised["certificates"]["message"]
    invalid, _ = run(certs=[{"host": "c.example", "status": "fail", "detail": "SSLCertVerificationError", "read_at": now}])
    assert invalid["certificates"]["severity"] == "P1"
    good = [{"host": "b.example", "days_left": 60, "read_at": now}]
    _, clear = run(pool_pct=40, disk_pct=40, certs=good, cert_hosts=["b.example"])
    assert {"database_pool", "disk", "certificates"} <= set(clear)
    _, missing = run(certs=good, cert_hosts=["b.example", "api.example"])
    assert "certificates" not in missing                                           # one host never read: unknown
    _, stale = run(certs=[{"host": "b.example", "days_left": 60, "read_at": now - 3 * 3600}], cert_hosts=["b.example"])
    assert "certificates" not in stale                                             # an old reading proves nothing


def test_evidence_needs_two_distinct_readings_to_open_and_to_close():
    ev = ops_alerts.Evidence()
    down = lambda obs: [{"severity": "P1", "service": "database", "message": "m", "observation": obs}]  # noqa: E731
    assert ev.update(down("a"), {}) == ([], [])
    assert ev.update(down("a"), {}) == ([], [])          # the same reading again: still one
    assert ev.update(down("b"), {})[0] == down("b")      # a second, different reading: it opens
    assert ev.update([], {"database": "c"})[1] == []     # one good reading isn't recovery
    assert ev.update([], {})[1] == []                    # no reading: no change
    assert ev.update([], {"database": "d"})[1] == ["database"]
    old = ops_alerts.Evidence()
    old._see("disk", "failing", "r1", now=0)
    assert old._see("disk", "failing", "r2", now=ops_alerts.EVIDENCE_FRESH + 1) == 1   # too long ago: starts again
    cached = ops_alerts.Evidence()
    cached._see("disk", "failing", "r1", now=0)
    assert cached._see("disk", "failing", "r1", now=ops_alerts.EVIDENCE_FRESH + 1) == 0  # an old repeat: nothing,
    assert cached._see("disk", "failing", "r2", now=ops_alerts.EVIDENCE_FRESH + 2) == 1  # and it didn't refresh r1


def test_a_quiet_supplier_clears_after_five_good_calls_however_long_they_take():
    """M40 of #1499: with 0 to 4 calls in five minutes a supplier's incident never closed, so its next outage was not
    told either."""
    ev = ops_alerts.Evidence()

    def block(n, calls, failures=0):
        flows = [{"key": "Kredo", "requests": calls, "failures": failures}] if calls else []
        incidents, clear = ops_alerts.evaluate(db={"status": "unknown"}, api={}, probes=[], jobs=[], flows=flows, th=TH,
                                               minute=str(n))
        return ev.update(incidents, clear, ops_alerts.good_calls(flows, str(n)))
    assert not block(1, 6, 6)[0] and [i["service"] for i in block(2, 6, 6)[0]] == ["provider:Kredo"]
    assert block(3, 4)[1] == []  # four good calls in one block: not enough, and only one block
    assert block(3, 4)[1] == []  # the same block read again counts once
    assert block(4, 2, 1)[1] == []  # one failed: the count starts again
    assert [block(n, 2 if n % 100 == 0 else 0)[1] for n in (100, 101, 200, 250)] == [[]] * 4
    assert block(300, 2)[1] == ["provider:Kredo"]  # six good calls since, hours apart
    assert block(301, 0)[1] == []  # no calls: nothing to say, as before


def test_certificates_read_hourly_still_confirm_recovery():
    """#109: healthy certificates are re-read hourly, so two good readings are an hour apart; the evidence for them
    must outlast that, or a certificate incident never closes on its own. Each host's re-read is a new reading."""
    import time
    now = time.time()
    hosts = ["a.example", "b.example"]
    first = [{"host": h, "days_left": 60, "read_at": now, "checked_at": "t0"} for h in hosts]
    later = [first[0], {**first[1], "checked_at": "t1"}]                              # only b was re-read
    _, clear1 = run(certs=first, cert_hosts=hosts)
    _, clear2 = run(certs=later, cert_hosts=hosts)
    assert clear1["certificates"] != clear2["certificates"]                         # a new reading
    ev = ops_alerts.Evidence()
    assert ev._see("certificates", "clear", clear1["certificates"], now=0) == 1
    assert ev._see("certificates", "clear", clear2["certificates"], now=3600) == 2    # an hour later: recovered


def test_a_valid_certificate_is_cached_and_graded_without_error(monkeypatch):
    """Regression: a valid certificate came back without a status and the cache step raised KeyError."""
    from routes import operations_insights as ins
    monkeypatch.setattr(ins, "_read_certificate", lambda host: {"host": host, "detail": "Valid", "days_left": 40})
    ins._cert_cache.clear()
    got = asyncio.run(ins._certificates(["ok.example"]))
    assert got[0]["days_left"] == 40 and "read_at" in got[0] and ins._cert_cache["ok.example"][2] == ins.CERT_EVERY
    assert ins._graded(got[0], {"warn": 30, "crit": 10})["status"] == "ok"
    ins._cert_cache.clear()


def test_the_watchdog_pages_after_two_failures_reports_recovery_after_a_page_and_keeps_state(tmp_path):
    from scripts.operations_watchdog import load, save, transition
    assert transition(True, 0, False) is None and transition(False, 0, False) is None
    assert transition(False, 1, False)["severity"] == "P0" and transition(True, 3, True)["severity"] == "P4"
    path = tmp_path / "state.json"
    save(path, True, [{"id": "e1"}])
    assert load(path) == {"alerted": True, "pending": [{"id": "e1"}]}                # survives a restart
    assert load(tmp_path / "missing.json") == {"alerted": False, "pending": []}
