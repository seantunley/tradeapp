import pytest
from pydantic import ValidationError
from core import client_performance as perf


def test_dealer_telemetry_ingestion_is_opt_in_and_authenticated(monkeypatch):
    from test_api_core import URL, auth, run
    if not URL:
        pytest.skip("requires local test Postgres")

    async def scenario(api, tokens, db):
        path = "/api/operations/client-performance"
        batch = {"events": [event()]}
        monkeypatch.setenv("CLIENT_PERF_ENABLED", "false")
        assert (await api.post(path, json=batch, headers=auth(tokens["a"]))).status_code == 404
        monkeypatch.setenv("CLIENT_PERF_ENABLED", "true")
        assert (await api.post(path, json=batch)).status_code == 401
        assert (await api.post(path, json=batch, headers=auth(tokens["a"]))).status_code == 202

    run(monkeypatch, scenario)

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


def test_navigation_frame_and_phase_dimensions(monkeypatch):
    from core.ops_telemetry import Meter
    monkeypatch.setattr(perf, "meter", Meter())
    for kind, cohort in (("navigation", "warm"), ("paint_approx", "first"), ("phase", "optional")):
        perf.record(perf.Batch(events=[{**event(), "kind": kind, "cohort": cohort}]))
    keys = {row["key"] for row in perf.meter.summary(15)}
    assert keys == {"web/navigation/home/warm/ok", "web/paint_approx/home/first/ok", "web/phase/home/optional/ok"}
    for kind, cohort in (("navigation", "network"), ("paint_approx", "optional"), ("phase", "warm")):
        with pytest.raises(ValidationError):
            perf.Event(**{**event(), "kind": kind, "cohort": cohort})


def test_repeated_senders_leave_room_for_new_accounts(monkeypatch):
    from collections import OrderedDict
    monkeypatch.setattr(perf, "_users", OrderedDict())
    monkeypatch.setattr(perf, "_server", [1, 0])
    assert perf.admit("regular", now=60)
    perf._server[1] = perf.MAX_BATCHES_PER_MINUTE - perf.FIRST_BATCH_RESERVE
    assert not perf.admit("regular", now=60)
    for user in range(perf.FIRST_BATCH_RESERVE):
        assert perf.admit(str(user), now=60)
    assert not perf.admit("over-limit", now=60)


def test_market_and_trading_desk_targets_allow_only_fixed_names():
    for name in ("desk_access", "desk_receiving", "desk_giving", "market_search"):
        row = {**event(), "kind": "api", "cohort": "network", "target": name}
        assert perf.Event(**row).target == name
        with pytest.raises(ValidationError):
            perf.Event(**{**row, "target": name + "?id=private"})
