import pytest
from pydantic import ValidationError
from core import client_performance as perf

def event(**extra):
    return dict(platform="web", kind="screen", target="home", cohort="first", outcome="ok", ms=125.0, **extra)

def test_client_performance_disallows_raw_dimensions_and_large_batches():
    with pytest.raises(ValidationError):
        perf.Batch(events=[event(url="/api/private?token=secret")])
    with pytest.raises(ValidationError):
        perf.Batch(events=[event()] * 17)
    with pytest.raises(ValidationError):
        perf.Event(**{**event(), "target": "vehicle-1234"})
    with pytest.raises(ValidationError):
        perf.Event(**{**event(), "ms": float("inf")})

def test_client_performance_histogram_and_limits(monkeypatch):
    from collections import OrderedDict
    from core.ops_telemetry import Meter
    monkeypatch.setattr(perf, "_users", OrderedDict())
    monkeypatch.setattr(perf, "_server", [0, 0])
    monkeypatch.setattr(perf, "meter", Meter())
    assert all(perf.admit("test", now=60) for _ in range(6))
    assert not perf.admit("test", now=60)
    assert perf.admit("test", now=120)
    perf.record(perf.Batch(events=[event()] * 3))
    row = perf.meter.summary(15)[0]
    assert row["key"] == "web/screen/home/first/ok"
    assert row["requests"] == 3
    assert 122 <= row["p95_ms"] <= 128


def test_normalized_api_status_and_screen_cohort_are_bounded(monkeypatch):
    from core.ops_telemetry import Meter
    monkeypatch.setattr(perf, "meter", Meter())
    valid = {**event(), "kind": "api", "cohort": "network", "target": "cover_preview", "status_family": "4xx", "outcome": "refused"}
    perf.record(perf.Batch(events=[valid]))
    assert perf.meter.summary(15)[0]["key"] == "web/api/cover_preview/network/refused/4xx"
    for invalid in ({"status_family": "403"}, {"cohort": "warm"}, {"target": "private-id"}):
        with pytest.raises(ValidationError):
            perf.Event(**{**valid, **invalid})
    with pytest.raises(ValidationError):
        perf.Event(**event(status_family="2xx"))
    with pytest.raises(ValidationError):
        perf.Event(**{**event(), "cohort": "network"})
