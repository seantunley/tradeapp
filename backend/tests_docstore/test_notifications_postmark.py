"""#1127: notification email through Postmark's HTTPS API. The adapter's outcomes (sent, suspended, refused, held),
the request it sends, the server token installed in the cockpit sealed and write-only, Postmark as the default email
provider, the admin's choice between Postmark and the outgoing mail server, and a test pinned to its provider.
No real server is reached: Postmark is faked."""
import asyncio
import json
import uuid

import httpx
import pytest

from notifications.channels.base import ConfigError, Message, NotSubmitted, Refused, Uncertain
from notifications.channels.email import postmark

TOKEN = "00000000-0000-4000-8000-000000000000"
MID = "b7bc2f4a-e38e-4336-af7d-e6c392c2f817"
CFG = postmark.PostmarkSettings(server_token=TOKEN, from_address="notify@tradeapp.example", reply_to="help@tradeapp.example")
MSG = Message(delivery_id="d-1", to="ann@example.com", text="Hello", subject="Hi", html="<p>Hello</p>")


def _run(monkeypatch, handler, fn=postmark.send, *args):
    seen = []

    def wrap(request):
        seen.append(request)
        return handler(request)
    monkeypatch.setattr(postmark, "_http", lambda: httpx.AsyncClient(transport=httpx.MockTransport(wrap)))
    try:
        return asyncio.run(fn(*(args or (CFG, MSG)))), seen
    except Exception as e:  # noqa: BLE001 - the test compares the typed failure
        return e, seen


def test_operations_email_measures_each_submission_once_after_acceptance(monkeypatch):
    from core import ops_telemetry as ops
    from routes.operations_insights import topology_reading
    from routes.operations_thresholds import merged

    meter = ops.Meter(client_errors_fail=True)
    meter.since -= 5
    monkeypatch.setattr(ops, "outbound", meter)
    monkeypatch.setattr(ops, "storage", ops.Meter(client_errors_fail=True))
    monkeypatch.setattr(httpx.AsyncClient, "send", httpx.AsyncClient.send)
    ops.install_outbound()
    snap = {"instance": {"id": "test"}, "observed_at": "test", "services": [], "api": {"requests": 0},
            "database": {"status": "healthy", "latency_ms": 2}}

    def reading():
        graph = topology_reading(snap, merged(None), 5, detail=True, wall=True)
        return next(n for n in graph["nodes"] if n["id"] == "email"), graph

    assert ops.provider("api.postmarkapp.com.example.org", "/email") == "Other"
    _run(monkeypatch, lambda r: httpx.Response(200, json={"ServerToken": TOKEN}), postmark.check, CFG)
    node, graph = reading()
    assert node["status"] == "unknown" and "Postmark" in node["providers"]
    assert [r["key"] for r in graph["flows"]] == ["Postmark check"]
    assert "Postmark" not in graph["traffic"]["provider_last_success"]
    _run(monkeypatch, lambda r: httpx.Response(200, json={"ErrorCode": 0}))
    assert "Postmark" not in ops.provider_successes()  # malformed acknowledgement
    for code in (401, 422, 429, 503):
        _run(monkeypatch, lambda r, status=code: httpx.Response(status))

    def timeout(request):
        raise httpx.ReadTimeout("lost reply")

    _run(monkeypatch, timeout)
    _run(monkeypatch, lambda r: httpx.Response(200, json={"ErrorCode": 0, "MessageID": MID}))
    meter.add("E-mail", 200, 4)
    node, graph = reading()
    assert node["status"] == "failed" and "Postmark 6 of 7" in node["source"]
    flow = next(r for r in graph["flows"] if r["key"] == "Postmark")
    assert (flow["requests"], flow["failures"], flow["throttled"]) == (7, 6, 1)
    assert (flow["client_errors"], flow["server_errors"]) == (3, 2)
    assert flow["p95_ms"] is not None and "Postmark" in graph["traffic"]["provider_last_success"]
    assert sum(p["failures"] for p in graph["traffic"]["series"]["providers"]["Postmark"]) == 6
    assert {r["key"] for r in graph["flows"]} == {"Postmark", "Postmark check", "E-mail"}
    assert all(private not in str(graph) for private in (MSG.to, TOKEN, MID, MSG.text))
    # A failed check can warn the operator even when there are no submissions.
    monkeypatch.setattr(ops, "outbound", ops.Meter(client_errors_fail=True))
    _run(monkeypatch, lambda r: httpx.Response(401), postmark.check, CFG)
    node, graph = reading()
    assert node["status"] == "failed" and [r["key"] for r in graph["flows"]] == ["Postmark check"]


def test_message_refusals_are_answers_but_never_acceptances(monkeypatch):
    from core import ops_alerts, ops_telemetry as ops
    from routes.operations_insights import measured_statuses
    from routes.operations_thresholds import merged

    meter = ops.Meter(client_errors_fail=True)
    meter.since -= 5
    monkeypatch.setattr(ops, "outbound", meter)
    for code in (406, 300, 402, 403, 406):
        error, seen = _run(monkeypatch, lambda r: httpx.Response(422, json={"ErrorCode": code}))
        assert isinstance(error, Refused) and len(seen) == 1
    flow, = meter.summary()
    assert (flow["requests"], flow["client_errors"], flow["message_refusals"]) == (5, 5, 5)
    assert flow["failures"] == flow["error_rate"] == 0
    assert sum(p["failures"] for p in meter.series(ops.POSTMARK, minutes=5)) == 0
    assert ops.POSTMARK not in meter.last_success
    th = merged(None)
    snap = {"services": [], "api": {"requests": 0}, "database": {"status": "healthy", "latency_ms": 2}}
    assert measured_statuses(snap, [flow], th)["email"]["status"] == "healthy"
    incidents, _ = ops_alerts.evaluate(db=snap["database"], api=snap["api"], probes=[], jobs=[], flows=[flow], th=th)
    assert not any(i["service"] == "provider:Postmark" for i in incidents)

    error, _ = _run(monkeypatch, lambda r: httpx.Response(422, json={"ErrorCode": 412}))
    assert isinstance(error, ConfigError)
    flow, = meter.summary()
    assert (flow["requests"], flow["message_refusals"], flow["failures"]) == (6, 5, 1)
    assert ops.POSTMARK not in meter.last_success


def test_postmark_monitoring_cannot_change_a_send_result(monkeypatch):
    from core import ops_telemetry as ops
    monkeypatch.setattr(ops.outbound, "add", lambda *a, **kw: 1 / 0)
    out, seen = _run(monkeypatch, lambda r: httpx.Response(200, json={"ErrorCode": 0, "MessageID": MID}))
    assert len(seen) == 1 and out.provider_message_id == MID
    error, seen = _run(monkeypatch, lambda r: httpx.Response(422))
    assert len(seen) == 1 and isinstance(error, Refused)


def test_postmark_sends_one_message_with_the_server_token(monkeypatch):
    out, seen = _run(monkeypatch, lambda r: httpx.Response(200, json={"ErrorCode": 0, "Message": "OK", "MessageID": MID}))
    assert out.provider_message_id == MID
    (req,) = seen
    assert str(req.url) == "https://api.postmarkapp.com/email" and req.method == "POST"
    assert req.headers["X-Postmark-Server-Token"] == TOKEN and req.headers["Accept"] == "application/json"
    body = json.loads(req.content)
    assert body["From"] == "TradeApp <notify@tradeapp.example>" and body["To"] == "ann@example.com"
    assert body["TextBody"] == "Hello" and body["HtmlBody"] == "<p>Hello</p>" and body["ReplyTo"] == "help@tradeapp.example"
    assert body["MessageStream"] == "outbound" and body["Metadata"] == {"delivery_id": "d-1"}
    assert body["TrackOpens"] is False and body["TrackLinks"] == "None"


@pytest.mark.parametrize("status, payload, kind, code", [
    (401, {"ErrorCode": 10}, ConfigError, "auth_failed"),
    (422, {"ErrorCode": 412}, ConfigError, "account_pending"),
    (422, {"ErrorCode": 400}, ConfigError, "sender_refused"),
    (422, {"ErrorCode": 1235}, ConfigError, "message_stream_invalid"),
    (422, {"ErrorCode": 406}, Refused, "recipient_inactive"),
    (422, {"ErrorCode": 300}, Refused, "message_refused"),
    (422, {}, Refused, "message_refused"),
    (413, {}, Refused, "message_invalid"),
    (429, {}, NotSubmitted, "rate_limited"),
    (503, {"ErrorCode": 100}, NotSubmitted, "provider_error"),
    (500, {"ErrorCode": 101}, Uncertain, "provider_error"),  # may have been taken
    (200, {"ErrorCode": 300}, Uncertain, "unexpected_reply"),
    # A 200 is accepted only with ErrorCode 0 and a well-formed MessageID; anything else is held (#1128 review).
    (200, {}, Uncertain, "unexpected_reply"),
    (200, {"ErrorCode": 0}, Uncertain, "unexpected_reply"),
    (200, {"ErrorCode": None, "MessageID": MID}, Uncertain, "unexpected_reply"),
    (200, {"MessageID": MID}, Uncertain, "unexpected_reply"),
    (200, {"ErrorCode": "0", "MessageID": MID}, Uncertain, "unexpected_reply"),
    (200, {"ErrorCode": False, "MessageID": MID}, Uncertain, "unexpected_reply"),
    (200, {"ErrorCode": 0, "MessageID": None}, Uncertain, "unexpected_reply"),
    (200, {"ErrorCode": 0, "MessageID": ""}, Uncertain, "unexpected_reply"),
    (200, {"ErrorCode": 0, "MessageID": 12345678}, Uncertain, "unexpected_reply"),
    (200, {"ErrorCode": 0, "MessageID": "<not an id>"}, Uncertain, "unexpected_reply"),
    (200, {"ErrorCode": 0, "MessageID": MID + "\n"}, Uncertain, "unexpected_reply"),  # fullmatch, not match
    (200, {"ErrorCode": 0, "MessageID": "abcdef12-not-a-uuid"}, Uncertain, "unexpected_reply"),
    (200, [], Uncertain, "unexpected_reply"),
])
def test_postmark_outcomes(monkeypatch, status, payload, kind, code):
    out, _ = _run(monkeypatch, lambda r: httpx.Response(status, json=payload))
    assert type(out) is kind and out.code == code


def test_a_200_that_is_not_json_is_held(monkeypatch):
    out, _ = _run(monkeypatch, lambda r: httpx.Response(200, content=b"<html>ok</html>"))
    assert type(out) is Uncertain and out.code == "unexpected_reply"


def test_postmark_network_failures(monkeypatch):
    def refused(request):
        raise httpx.ConnectError("no", request=request)

    def lost(request):
        raise httpx.ReadTimeout("no reply", request=request)
    assert type(_run(monkeypatch, refused)[0]) is NotSubmitted  # never left
    assert type(_run(monkeypatch, lost)[0]) is Uncertain  # may have reached Postmark: held, never resent


def test_postmark_refuses_a_list_of_recipients_before_sending(monkeypatch):
    out, seen = _run(monkeypatch, lambda r: httpx.Response(200, json={"ErrorCode": 0}), postmark.send, CFG,
                     Message(delivery_id="d", to="a@example.com,b@example.com", text="x"))
    assert type(out) is Refused and seen == []


def test_postmark_check_reads_the_server_without_sending(monkeypatch):
    out, seen = _run(monkeypatch, lambda r: httpx.Response(200, json={"ID": 1, "ApiTokens": [TOKEN]}),
                     postmark.check, CFG)
    assert out is None and [(r.method, str(r.url)) for r in seen] == [("GET", "https://api.postmarkapp.com/server")]
    out, _ = _run(monkeypatch, lambda r: httpx.Response(401, json={"ErrorCode": 10}), postmark.check, CFG)
    assert type(out) is ConfigError and out.code == "auth_failed"


def test_postmark_settings_rules():
    assert postmark.problems(CFG) == []
    bad = postmark.PostmarkSettings(server_token="short", from_address="nope", from_name="A <b>", reply_to="x",
                                    message_stream="Bad Stream")
    assert postmark.problems(bad) == ["server_token_invalid", "from_invalid", "from_name_invalid", "reply_to_invalid",
                                      "message_stream_invalid"]
    assert postmark.problems(postmark.PostmarkSettings(server_token="POSTMARK_API_TEST", from_address="a@b.example")) == []


# ---------------------------------------------------------------- through the app and the outbox (Postgres)

from test_api_core import URL  # noqa: E402
from test_threat import strong, with_governance  # noqa: E402

db_only = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
BASE = "/api/admin/notifications"
INSTALL = {"server_token": TOKEN, "from_address": "notify@tradeapp.example", "from_name": "TradeApp"}
SMTP = {"host": "mail.tradeapp.example", "port": 587, "security": "starttls", "username": "notify@tradeapp.example",
        "password": "pw-not-real", "from_address": "notify@tradeapp.example", "from_name": "TradeApp"}


class Fake:
    def __init__(self, name):
        self.name, self.sent, self.checks, self.result = name, [], 0, None

    async def check(self, s):
        self.checks += 1
        if isinstance(self.result, Exception):
            raise self.result

    async def send(self, s, msg):
        if isinstance(self.result, Exception):
            raise self.result
        self.sent.append((msg.to, getattr(s, "server_token", None) or getattr(s, "password", None)))
        from notifications.channels.base import Outcome
        return Outcome(provider_message_id=f"{self.name}-1")


def _fakes(monkeypatch):
    from notifications import dispatch
    from core import notify_outbox
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)
    fakes = {}
    for name in ("postmark", "smtp"):
        fakes[name] = Fake(name)
        monkeypatch.setattr(dispatch.ADAPTERS[name], "check", fakes[name].check)
        monkeypatch.setattr(dispatch.ADAPTERS[name], "send", fakes[name].send)
    monkeypatch.setattr(dispatch.ADAPTERS["smtp"], "resolve", lambda h, p: "203.0.113.5")
    for k in ("POSTMARK_SERVER_TOKEN", "SMTP_HOST", "SMTP_PASSWORD", "EMAIL_FROM_ADDRESS", "NOTIFICATIONS_ENABLED"):
        monkeypatch.delenv(k, raising=False)
    return fakes


async def _rev(api):
    return (await api.get(f"{BASE}/settings", headers=strong())).json()["revision"]


async def _test(api, provider):
    r = await api.post(f"{BASE}/providers/{provider}/test", headers=strong(), json={"request_id": str(uuid.uuid4())})
    assert r.status_code == 200, r.text
    return r.json()["delivery_id"]


@db_only
def test_postmark_is_installed_sealed_and_is_the_default_email_provider(monkeypatch):
    fakes = _fakes(monkeypatch)

    async def scenario(api, tokens, db):
        fakes["postmark"].result = ConfigError("auth_failed")
        refused = await api.put(f"{BASE}/providers/postmark/credentials", headers=strong(), json={**INSTALL, "revision": 0})
        fakes["postmark"].result = None
        installed = await api.put(f"{BASE}/providers/postmark/credentials", headers=strong(), json={**INSTALL, "revision": 0})
        row = await db.notification_settings.find_one({"id": "notifications"}, {"_id": 0})
        view = (await api.get(f"{BASE}/settings", headers=strong())).json()
        kept = await api.put(f"{BASE}/providers/postmark/credentials", headers=strong(),
                             json={**INSTALL, "server_token": None, "from_name": "TradeApp Notices", "revision": view["revision"]})
        delivery_id = await _test(api, "postmark")
        from core import notify_outbox
        await notify_outbox.drain()
        delivery = await db.notification_deliveries.find_one({"id": delivery_id}, {"_id": 0})
        audit = await db.audit_events.find({"event": "notifications.credentials_installed"}, {"_id": 0}).to_list(10)
        return refused, installed, row, view, kept, delivery, audit

    refused, installed, row, view, kept, delivery, audit = with_governance(monkeypatch, scenario)
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "auth_failed"
    assert "server token" in refused.json()["detail"]["detail"]  # Postmark's own wording, not the mail server's
    assert installed.status_code == 200, installed.text
    assert row["providers"]["postmark"]["server_token_enc"].startswith("fe1:") and TOKEN not in str(row)
    assert TOKEN not in str(view) and view["providers"]["postmark"]["secret_set"] is True
    assert view["channels"]["email"] == {"enabled": False, "provider": "postmark"}  # installing never switches email on
    assert kept.status_code == 200, kept.text  # a blank token keeps the installed one (it can only go to Postmark)
    assert fakes["postmark"].sent == [("admin@example.com", TOKEN)] and fakes["smtp"].sent == []
    assert delivery["status"] == "accepted" and delivery["provider"] == "postmark"
    assert delivery["provider_message_id"] == "postmark-1"
    assert audit and TOKEN not in str(audit)


@db_only
def test_the_admin_chooses_the_email_provider_and_a_test_keeps_its_own(monkeypatch):
    fakes = _fakes(monkeypatch)
    import notifications
    from notifications import catalogue
    monkeypatch.setitem(catalogue.EVENTS, "pilot_event", {**catalogue.EVENTS["admin_test"], "required": False})
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")

    async def scenario(api, tokens, db):
        from core import notify_outbox
        out = {}
        await api.put(f"{BASE}/providers/postmark/credentials", headers=strong(), json={**INSTALL, "revision": 0})
        out["to_unset_smtp"] = (await api.patch(f"{BASE}/settings", headers=strong(), json={
            "revision": await _rev(api), "channels": {"email": True}, "email_provider": "smtp"})).status_code
        out["on"] = (await api.patch(f"{BASE}/settings", headers=strong(), json={
            "revision": await _rev(api), "channels": {"email": True}})).status_code
        await api.put(f"{BASE}/providers/smtp/credentials", headers=strong(), json={**SMTP, "revision": await _rev(api)})
        pm_test = await _test(api, "postmark")  # queued while Postmark is the provider
        out["switch"] = (await api.patch(f"{BASE}/settings", headers=strong(), json={
            "revision": await _rev(api), "email_provider": "smtp"})).status_code
        await notifications.notify("pilot_event", user_id="ua", channel="email", key="pilot:1")
        await notify_outbox.drain()
        out["pm_test"] = await db.notification_deliveries.find_one({"id": pm_test}, {"_id": 0})
        out["pilot"] = await db.notification_deliveries.find_one({"id": "pilot:1"}, {"_id": 0})
        # Removing the provider not in use leaves email on; removing the one in use pauses it.
        r = await api.delete(f"{BASE}/providers/postmark/credentials?revision={await _rev(api)}", headers=strong())
        out["after_other"] = r.json()["channels"]["email"]
        r = await api.delete(f"{BASE}/providers/smtp/credentials?revision={await _rev(api)}", headers=strong())
        out["after_used"] = r.json()["channels"]["email"]
        out["audit"] = await db.audit_events.count_documents({"event": "notifications.settings_changed"})
        return out

    out = with_governance(monkeypatch, scenario)
    assert out["to_unset_smtp"] == 422  # the mail server isn't set up: email can't go on through it
    assert out["on"] == 200 and out["switch"] == 200
    assert out["pm_test"]["status"] == "accepted" and out["pm_test"]["provider"] == "postmark"  # pinned to Postmark
    assert out["pilot"]["status"] == "accepted" and out["pilot"]["provider"] == "smtp"
    assert [to for to, _ in fakes["postmark"].sent] == ["admin@example.com"]
    assert [to for to, _ in fakes["smtp"].sent] == ["a@example.com"]
    assert out["after_other"] == {"enabled": True, "provider": "smtp"}
    assert out["after_used"] == {"enabled": False, "provider": "smtp"}
    assert out["audit"] >= 2  # switching on and switching provider are both audited


def test_a_legacy_mail_server_from_railway_stays_the_email_provider(monkeypatch):
    """#1128 review: a row from before #1127 has no stored choice. A complete Railway mail server set keeps email on
    the mail server; only an installation without one defaults to Postmark."""
    from notifications import settings
    for k in ("SMTP_HOST", "SMTP_PORT", "SMTP_SECURITY", "SMTP_USERNAME", "SMTP_PASSWORD", "EMAIL_FROM_ADDRESS"):
        monkeypatch.delenv(k, raising=False)
    legacy = {"channels": {"email": {"enabled": True}}, "providers": {}}
    assert settings.provider_for("email", legacy) == "postmark"
    for k, v in (("SMTP_HOST", "mail.tradeapp.example"), ("SMTP_PORT", "587"), ("SMTP_SECURITY", "starttls"),
                 ("SMTP_USERNAME", "n@tradeapp.example"), ("SMTP_PASSWORD", "pw-not-real"),
                 ("EMAIL_FROM_ADDRESS", "n@tradeapp.example")):
        monkeypatch.setenv(k, v)
    assert settings.provider_for("email", legacy) == "smtp"
    assert settings.provider_for("email", {"providers": {"smtp": {"source": "removed"}}}) == "postmark"
    assert settings.provider_for("email", {**legacy, "channels": {"email": {"provider": "postmark"}}}) == "postmark"


@db_only
def test_upgrading_keeps_an_installed_mail_server_sending_until_an_admin_switches(monkeypatch):
    """#1128 review: an enabled mail server row from before #1127 (no stored choice) keeps sending through the mail
    server after Postmark is installed too, and a queued message goes out through it. Only the admin's switch moves it."""
    fakes = _fakes(monkeypatch)
    import notifications
    from notifications import catalogue
    monkeypatch.setitem(catalogue.EVENTS, "pilot_event", {**catalogue.EVENTS["admin_test"], "required": False})
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")

    async def scenario(api, tokens, db):
        from core import notify_outbox
        await api.put(f"{BASE}/providers/smtp/credentials", headers=strong(), json={**SMTP, "revision": 0})
        # Make it the row an older build left: mail server installed, email on, no provider choice stored.
        await db.notification_settings.update_one({"id": "notifications"},
                                                  {"$set": {"channels": {"email": {"enabled": True}, "sms": {"enabled": False}}}})
        out = {"before": (await api.get(f"{BASE}/settings", headers=strong())).json()["channels"]["email"]}
        await notifications.notify("pilot_event", user_id="ua", channel="email", key="pilot:queued")
        r = await api.put(f"{BASE}/providers/postmark/credentials", headers=strong(), json={**INSTALL, "revision": await _rev(api)})
        out["installed"] = r.status_code
        row = await db.notification_settings.find_one({"id": "notifications"}, {"_id": 0, "channels": 1})
        out["stored"] = row["channels"]["email"]
        await notify_outbox.drain()
        out["queued"] = await db.notification_deliveries.find_one({"id": "pilot:queued"}, {"_id": 0})
        out["switch"] = (await api.patch(f"{BASE}/settings", headers=strong(), json={
            "revision": await _rev(api), "email_provider": "postmark"})).status_code
        await notifications.notify("pilot_event", user_id="ua", channel="email", key="pilot:after")
        await notify_outbox.drain()
        out["after"] = await db.notification_deliveries.find_one({"id": "pilot:after"}, {"_id": 0})
        return out

    out = with_governance(monkeypatch, scenario)
    assert out["before"] == {"enabled": True, "provider": "smtp"}
    assert out["installed"] == 200
    assert out["stored"] == {"enabled": True, "provider": "smtp"}  # recorded, so nothing moves it on its own
    assert out["queued"]["status"] == "accepted" and out["queued"]["provider"] == "smtp"
    assert out["switch"] == 200
    assert out["after"]["status"] == "accepted" and out["after"]["provider"] == "postmark"
    assert [to for to, _ in fakes["smtp"].sent] == ["a@example.com"] and [to for to, _ in fakes["postmark"].sent] == ["a@example.com"]
