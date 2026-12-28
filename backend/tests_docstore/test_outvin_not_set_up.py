"""#368: a server without an OutVIN account says so in each place: at start-up, when a report is ordered (nothing is
ordered or charged, nothing is logged as a failure), and on the operations cockpit's vehicle data card."""
import asyncio

import httpx
import pytest

from test_api_core import URL, auth, run


@pytest.fixture(autouse=True)
def nothing_held():
    from services import outvin_client
    outvin_client._held.clear()


@pytest.fixture
def no_outvin(monkeypatch):
    from services import outvin_client
    monkeypatch.setattr(outvin_client, "OUTVIN_USERNAME", "")
    monkeypatch.setattr(outvin_client, "OUTVIN_PASSWORD", "")
    monkeypatch.delenv("OUTVIN_USERNAME", raising=False)
    monkeypatch.delenv("OUTVIN_PASSWORD", raising=False)


def test_client_answers_not_set_up_without_calling_or_logging(no_outvin, monkeypatch, caplog):
    from services import outvin_client

    async def never(_vin):
        raise AssertionError("OutVIN was called without an account")
    monkeypatch.setattr(outvin_client, "_fetch_raw", never)
    got = asyncio.run(outvin_client.fetch_outvin_spec("WBA12345678901234"))
    assert got == {"status": "error", "not_set_up": True, "error": outvin_client.NOT_SET_UP}
    assert "aren't available" in got["error"] and "Nothing was ordered or charged" in got["error"]
    assert "outvin" not in got["error"].lower()  # dealers never learn the data source (owner, 5 December 2026)
    assert not [r for r in caplog.records if r.levelname in ("ERROR", "CRITICAL")]



@pytest.mark.parametrize("failure, reason", [
    (RuntimeError("outvin: quota exhausted"), "outvin: quota exhausted"),
    (httpx.RemoteProtocolError("GET https://user:secret@host/ broke"), "RemoteProtocolError"),  # its type, not its text
])
def test_a_failed_lookup_says_why_and_is_one_error_for_every_vin(monkeypatch, caplog, failure, reason):
    """#1575: the alert shows only the message, and a VIN's letters made one failure look new for each make."""
    from core.log_scans import signature
    from services import outvin_client
    monkeypatch.setattr(outvin_client, "OUTVIN_USERNAME", "u")
    monkeypatch.setattr(outvin_client, "OUTVIN_PASSWORD", "p")

    async def fails(_vin):
        raise failure
    monkeypatch.setattr(outvin_client, "_fetch_raw", fails)
    for vin in ("WVWZZZ1KZAM123456", "WBA8E9C50GK654321"):
        assert asyncio.run(outvin_client.fetch_outvin_spec(vin)) == {"status": "error", "error": outvin_client.UNAVAILABLE}
    said = [r.getMessage() for r in caplog.records if r.levelname == "ERROR"]
    assert said == [f"outvin: raw fetch failed for VIN {vin}: {reason}" for vin in ("WVWZZZ1KZAM123456", "WBA8E9C50GK654321")]
    assert {signature("outvin", line) for line in said} == {f"outvin: outvin: raw fetch failed for VIN #: {reason}"}


@pytest.mark.parametrize("status, headers, body, said", [
    (429, {"Retry-After": "60"}, "Too Many Attempts. SECRET", "refused with 429, too many requests in a short time; retry after 60 s"),
    (429, {"Retry-After": "SECRET"}, '{"error": "Monthly quota reached", "api_key": "SECRET"}',
     "refused with 429, quota or credits used up; retry after not given"),
    (429, {}, "SECRET", "refused with 429, no known reason given; retry after not given"),
    (200, {}, "<html>SECRET</html>", "answered 200 with a body that isn't JSON"),
    (418, {}, "SECRET", "unexpected status 418"),
])
def test_the_log_gives_the_reason_and_never_the_vendors_text(monkeypatch, caplog, status, headers, body, said):
    """#1575: 25 December's 429 was logged as "top up", which may not have been the cause. The reason is one of our own
    phrases: the vendor's text could hold anything, and the log line becomes the alert (review of #1574)."""
    import logging

    from core.log_scans import signature
    from services import outvin_client
    monkeypatch.setattr(outvin_client, "OUTVIN_USERNAME", "u")
    monkeypatch.setattr(outvin_client, "OUTVIN_PASSWORD", "p")

    async def answers(_client, _url, **_kw):
        return httpx.Response(status, headers=headers, text=body)
    monkeypatch.setattr(httpx.AsyncClient, "get", answers)
    got = asyncio.run(outvin_client.fetch_outvin_spec("WVWZZZ1KZAM123456"))
    assert got == {"status": "error", "error": outvin_client.UNAVAILABLE}  # the dealer reads none of it
    record = next(r for r in caplog.records if r.levelname == "ERROR")
    written = logging.Formatter().format(record)  # the message with its whole traceback
    assert said in record.getMessage() and "SECRET" not in written
    assert "SECRET" not in signature("outvin", record.getMessage())


def test_a_server_errors_text_is_not_logged(monkeypatch, caplog):
    from services import outvin_client
    monkeypatch.setattr(outvin_client, "OUTVIN_USERNAME", "u")
    monkeypatch.setattr(outvin_client, "OUTVIN_PASSWORD", "p")

    async def answers(_client, _url, **_kw):
        return httpx.Response(503, text="SECRET")

    async def at_once(_s):
        return None
    monkeypatch.setattr(httpx.AsyncClient, "get", answers)
    monkeypatch.setattr(asyncio, "sleep", at_once)
    assert asyncio.run(outvin_client.fetch_outvin_spec("WVWZZZ1KZAM123456"))["transient"] is True
    assert "transient upstream 503" in caplog.text and "SECRET" not in caplog.text


def test_a_failed_vin_is_not_sent_again_for_five_minutes(monkeypatch):
    """#1579: each tap on Order report went straight to the supplier. Another car, or the same one later, is asked."""
    from services import outvin_client
    monkeypatch.setattr(outvin_client, "OUTVIN_USERNAME", "u")
    monkeypatch.setattr(outvin_client, "OUTVIN_PASSWORD", "p")
    now, asked = [1000.0], []
    monkeypatch.setattr(outvin_client.time, "monotonic", lambda: now[0])

    async def raw(vin):
        asked.append(vin)
        if vin.startswith("WBA"):
            return {"data": {"vehicle": {"vin": vin}}}
        return {"__outvin_status__": "not_found", "__outvin_transient__": True, "__upstream_status__": 503}
    monkeypatch.setattr(outvin_client, "_fetch_raw", raw)

    async def scenario():
        first = await outvin_client.fetch_outvin_spec("WVWZZZ1KZAM123456")
        assert first["transient"] is True
        for _ in range(5):
            assert await outvin_client.fetch_outvin_spec("wvwzzz1kzam123456 ") == first
        assert asked == ["WVWZZZ1KZAM123456"]
        for _ in range(2):  # an answer with options is never held: the order keeps it
            assert (await outvin_client.fetch_outvin_spec("WBA8E9C50GK654321"))["status"] == "ok"
        assert asked[1:] == ["WBA8E9C50GK654321"] * 2
        now[0] += outvin_client.HOLD_S
        await outvin_client.fetch_outvin_spec("WVWZZZ1KZAM123456")
        assert asked[3:] == ["WVWZZZ1KZAM123456"] and len(outvin_client._held) == 1
    asyncio.run(scenario())


def test_startup_says_outvin_is_switched_off(no_outvin, caplog):
    from core import startup
    startup._report_configuration()
    assert "Factory options reports (OutVIN) is switched off: OUTVIN_USERNAME, OUTVIN_PASSWORD not set" in caplog.text


def test_startup_is_quiet_when_outvin_is_set_up(monkeypatch, caplog):
    from core import startup
    monkeypatch.setenv("OUTVIN_USERNAME", "u")
    monkeypatch.setenv("OUTVIN_PASSWORD", "p")
    startup._report_configuration()
    assert "(OutVIN)" not in caplog.text


@pytest.fixture(params=[0, 21], ids=["quiet", "recent-sign-ins"])
def sign_in_traffic(monkeypatch, request):
    # The cockpit also grades sign-ins. Exercise both paths without inheriting other tests' traffic.
    from core import ops_telemetry, ops_workflows
    meter = ops_telemetry.Meter(track_workflows=True)
    monkeypatch.setattr(ops_telemetry, "endpoints", meter)
    for _ in range(request.param):
        meter.add(ops_workflows.SIGN_IN[0], 200, 100)


def _statuses():
    from routes.operations_insights import measured_statuses
    from routes.operations_thresholds import merged
    snap = {"services": [], "api": {"requests": 0}, "database": {"status": "unknown"}}
    return measured_statuses(snap, [], merged(None))


def test_cockpit_card_says_not_configured(no_outvin, sign_in_traffic):
    card = _statuses()["vehicle_reports"]
    assert card["status"] == "unknown"  # not an error: nothing failed
    assert card["source"].endswith("; not configured on this server: OutVIN")


def test_cockpit_card_is_unchanged_when_set_up(monkeypatch, sign_in_traffic):
    monkeypatch.setenv("OUTVIN_USERNAME", "u")
    monkeypatch.setenv("OUTVIN_PASSWORD", "p")
    assert "not configured" not in _statuses()["vehicle_reports"]["source"]


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_ordering_the_report_explains_and_orders_nothing(no_outvin, monkeypatch):
    from services import outvin_client

    async def never(_vin):
        raise AssertionError("OutVIN was called without an account")
    monkeypatch.setattr(outvin_client, "_fetch_raw", never)

    async def scenario(api, tokens, db):
        r = await api.post("/api/vin-reports/order", headers=auth(tokens["a"]),
                           json={"make": "BMW", "vin": "WBA12345678901234", "report_type": "outvin"})
        assert r.status_code == 503, r.text
        assert r.json()["detail"] == outvin_client.NOT_SET_UP
        assert await db.vin_report_orders.count_documents({}) == 0

    run(monkeypatch, scenario)


@pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
def test_car_page_order_checks_before_recording_anything(no_outvin, monkeypatch):
    """Review of #385: the car page refuses before its claim, so no order, trash or audit row is written."""
    from services import outvin_client

    async def never(_vin):
        raise AssertionError("OutVIN was called without an account")
    monkeypatch.setattr(outvin_client, "_fetch_raw", never)

    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "Toyota", "vin": "JTDKB20U093012345"}})
        r = await api.post("/api/submissions/sub-b/reports", headers=auth(tokens["b"]), json={"type": "outvin_spec"})
        assert r.status_code == 503, r.text
        assert r.json()["detail"] == outvin_client.NOT_SET_UP
        assert await db.report_orders.count_documents({"submission_id": "sub-b"}) == 0
        assert await db.trash.count_documents({}) == 0

    run(monkeypatch, scenario)
