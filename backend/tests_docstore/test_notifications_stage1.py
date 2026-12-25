"""#866 stage 1: the notification layer. The SMTP adapter's stages and the point of no return (the 354 reply to
DATA), configuration errors that suspend email instead of retrying, the worker deadline held as uncertain, BulkSMS
outcomes, cockpit settings sealed and write-only with step-up and revision checks, the test message end to end
through the outbox, and the delivery log. No real server is reached: SMTP and BulkSMS are faked."""
import asyncio
import smtplib
import ssl

import httpx
import pytest

from notifications.channels.base import ConfigError, Message, NotSubmitted, Refused, Uncertain
from notifications.channels.email import smtp
from notifications.channels.sms import bulksms

MSG = Message(delivery_id="d-1", to="ann@example.com", text="Hello", subject="Hi")
CFG = smtp.SmtpSettings(host="mail.tradeapp.example", port=587, security="starttls", username="notify@tradeapp.example",
                        password="pw-not-real", from_address="notify@tradeapp.example")


class FakeSMTP:
    """Scripted server. `fail` names the step that goes wrong and how; everything else succeeds."""

    def __init__(self, fail=None):
        self.fail = fail or {}
        self.steps = []

    def _step(self, name, ok=250):
        self.steps.append(name)
        how = self.fail.get(name)
        if isinstance(how, BaseException) or (isinstance(how, type) and issubclass(how, BaseException)):
            raise how
        return (how if isinstance(how, int) else ok), b""

    def ehlo(self):
        self._step("ehlo")

    def has_extn(self, name):
        return not self.fail.get("no_starttls")

    def starttls(self, context=None):
        self._step("starttls", 220)

    def login(self, user, password):
        self._step("login", 235)

    def mail(self, sender):
        return self._step("mail")

    def rcpt(self, to):
        return self._step("rcpt")

    def putcmd(self, cmd):
        self.steps.append("DATA")

    def getreply(self):
        name = "final" if "body" in self.steps else "data"
        return self._step(name, 250 if name == "final" else 354)

    def send(self, data):
        self._step("body")

    def quit(self):
        self.steps.append("quit")

    def close(self):
        pass


def _send(monkeypatch, fail=None):
    fake = FakeSMTP(fail)
    monkeypatch.setattr(smtp, "resolve", lambda host, port: "203.0.113.5")
    monkeypatch.setattr(smtp, "_client", lambda s, address, context, **k: fake)
    try:
        return smtp.send_sync(CFG, MSG), fake
    except Exception as e:  # noqa: BLE001 - the test compares the typed failure
        return e, fake


@pytest.mark.parametrize("fail, kind, code", [
    ({}, None, None),
    ({"starttls": ssl.SSLCertVerificationError("bad cert")}, ConfigError, "tls_failed"),
    ({"no_starttls": True}, ConfigError, "tls_not_offered"),
    ({"login": smtplib.SMTPAuthenticationError(535, b"no")}, ConfigError, "auth_failed"),
    ({"ehlo": ConnectionRefusedError()}, NotSubmitted, "server_unreachable"),
    ({"mail": 451}, NotSubmitted, "server_busy"),
    ({"mail": 550}, ConfigError, "sender_refused"),
    ({"rcpt": 450}, NotSubmitted, "server_busy"),
    ({"rcpt": 550}, Refused, "recipient_refused"),
    ({"rcpt": smtplib.SMTPServerDisconnected()}, NotSubmitted, "server_unreachable"),
    ({"data": 451}, NotSubmitted, "server_busy"),
    ({"data": 554}, Refused, "message_refused"),
    ({"data": TimeoutError()}, NotSubmitted, "server_unreachable"),  # no 354 yet: the server has nothing
    ({"body": smtplib.SMTPServerDisconnected()}, Uncertain, "no_final_reply"),  # after 354: may have it
    ({"final": TimeoutError()}, Uncertain, "no_final_reply"),
    ({"final": 451}, NotSubmitted, "server_busy"),  # the server said it did not take it
    ({"final": 554}, Refused, "message_refused"),
])
def test_smtp_stages_decide_the_outcome(monkeypatch, fail, kind, code):
    out, fake = _send(monkeypatch, fail)
    if kind is None:
        assert out.provider_message_id is None and fake.steps[-1] == "quit"
        assert fake.steps.index("starttls") < fake.steps.index("login") < fake.steps.index("mail")  # TLS before the password
    else:
        assert type(out) is kind and out.code == code
        assert "pw-not-real" not in str(out) and "ann@example.com" not in str(out)  # fixed codes only


def test_a_slow_server_gives_up_before_data_as_not_submitted(monkeypatch):
    """Every step before 354 shares one budget, so a slow but working server is "not submitted" (safe to retry),
    never reaches the outbox's 30 s deadline, and so is never held as uncertain."""
    clock = iter(range(0, 1000, 4))  # each look at the clock is 4 s later
    monkeypatch.setattr(smtp.time, "monotonic", lambda: next(clock))
    out, fake = _send(monkeypatch)
    assert type(out) is NotSubmitted and out.code == "server_slow"
    assert "DATA" not in fake.steps and "body" not in fake.steps
    assert smtp.PRE_DATA_BUDGET_S + 2 * smtp.POST_DATA_TIMEOUT_S < 30  # the whole session fits the deadline


def test_smtp_settings_rules():
    ok = smtp.problems(CFG)
    assert ok == []
    bad = lambda **k: smtp.problems(smtp.SmtpSettings(**{**CFG.__dict__, **k}))  # noqa: E731
    assert "port_security_invalid" in bad(port=25)
    assert "port_security_invalid" in bad(port=587, security="tls")
    assert "port_security_invalid" in bad(security="plain")
    assert "host_invalid" in bad(host="10.0.0.5")  # a name, never an address
    assert "host_invalid" in bad(host="localhost")
    assert "bounce_invalid" in bad(bounce_address="bounces@other.example")  # off the from domain breaks DMARC
    assert bad(bounce_address="bounces@tradeapp.example") == []
    assert "password_invalid" in bad(password="a\r\nRCPT TO:<x@y>")


def test_smtp_connects_to_the_checked_address(monkeypatch):
    import socket
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("10.1.2.3", 587))])
    with pytest.raises(ConfigError) as e:
        smtp.resolve("mail.tradeapp.example", 587)
    assert e.value.code == "host_not_public"
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("203.0.113.9", 587)),
                                                                (2, 1, 6, "", ("169.254.169.254", 587))])
    with pytest.raises(ConfigError):
        smtp.resolve("mail.tradeapp.example", 587)  # every address must be public, not only the first
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: [(2, 1, 6, "", ("8.8.8.8", 587))])
    assert smtp.resolve("mail.tradeapp.example", 587) == "8.8.8.8"
    client = smtp._PinnedSMTP()
    client.pinned, client._host = "8.8.8.8", "mail.tradeapp.example"
    seen = []
    monkeypatch.setattr(socket, "create_connection", lambda addr, *a: seen.append(addr) or object())
    client._get_socket("mail.tradeapp.example", 587, 8)
    assert seen == [("8.8.8.8", 587)] and client._host == "mail.tradeapp.example"  # certificate checked against the name


def test_smtp_message_headers():
    raw = smtp.build(CFG, MSG).decode()
    assert "Message-ID: <d-1@tradeapp.example>" in raw and "\r\n" in raw
    with pytest.raises(Refused):
        smtp.send_sync(CFG, Message(delivery_id="d", to="a@b.example\r\nBcc: x@y.example", text="t", subject="s"))


def _bulk(monkeypatch, handler):
    monkeypatch.setattr(bulksms, "_http", lambda: httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    s = bulksms.BulkSmsSettings(token_id="TOKEN1234", token_secret="not-real")
    try:
        return asyncio.run(bulksms.send(s, Message(delivery_id="d", to="082 555 0142", text="Hi")))
    except Exception as e:  # noqa: BLE001
        return e


def test_bulksms_outcomes(monkeypatch):
    sent = []

    def ok(request):
        sent.append(request.read())
        return httpx.Response(201, json=[{"id": "m-1", "creditCost": 1}])
    out = _bulk(monkeypatch, ok)
    assert out.provider_message_id == "m-1" and b'"+27825550142"' in sent[0]
    assert type(_bulk(monkeypatch, lambda r: httpx.Response(401))) is ConfigError
    assert type(_bulk(monkeypatch, lambda r: httpx.Response(403))) is ConfigError
    assert type(_bulk(monkeypatch, lambda r: httpx.Response(429))) is NotSubmitted
    assert type(_bulk(monkeypatch, lambda r: httpx.Response(400))) is Refused
    assert type(_bulk(monkeypatch, lambda r: httpx.Response(502))) is Uncertain  # it may have been taken

    def refused(request):
        raise httpx.ConnectError("no", request=request)

    def lost(request):
        raise httpx.ReadTimeout("no", request=request)
    assert type(_bulk(monkeypatch, refused)) is NotSubmitted
    assert type(_bulk(monkeypatch, lost)) is Uncertain
    assert bulksms.e164("082 555 0142") == "+27825550142" and bulksms.e164("12345") is None


# ---------------------------------------------------------------- through the app and the outbox (Postgres)

from test_api_core import URL  # noqa: E402
from test_threat import strong, with_governance  # noqa: E402

db_only = pytest.mark.skipif(not URL, reason="DATABASE_URL not set (run via `npm run test:backend`)")
BASE = "/api/admin/notifications"
INSTALL = {"host": "mail.tradeapp.example", "port": 587, "security": "starttls", "username": "notify@tradeapp.example",
           "password": "pw-not-real", "from_address": "notify@tradeapp.example", "from_name": "TradeApp"}


class Mail:
    """Replaces the SMTP adapter's network: `result` is what the next send does."""

    def __init__(self):
        self.result, self.sent, self.checks = None, [], 0

    async def check(self, s):
        self.checks += 1
        self.checked = getattr(self, "checked", []) + [(s.host, s.password)]
        if isinstance(self.result, Exception):
            raise self.result

    async def send(self, s, msg):
        assert s.password == "pw-not-real"  # opened from the sealed value
        if self.result == "hang":
            await asyncio.sleep(60)
        if isinstance(self.result, Exception):
            raise self.result
        self.sent.append(msg.to)
        from notifications.channels.base import Outcome
        return Outcome()


def _mail(monkeypatch):
    from notifications import dispatch
    from core import notify_outbox
    mail = Mail()
    monkeypatch.setattr(notify_outbox, "kick", lambda: None)  # the test drains itself, so nothing races it
    monkeypatch.setattr(dispatch.ADAPTERS["smtp"], "check", mail.check)
    monkeypatch.setattr(dispatch.ADAPTERS["smtp"], "send", mail.send)
    monkeypatch.setattr(dispatch.ADAPTERS["smtp"], "resolve", lambda h, p: "203.0.113.5")
    for k in ("SMTP_HOST", "SMTP_PASSWORD", "NOTIFICATIONS_ENABLED"):
        monkeypatch.delenv(k, raising=False)
    return mail


async def _install(api, revision=0, **extra):
    """Installs the mail server settings and, the first time, makes it the email provider (Postmark is the default
    since #1127). The returned response is the install's own."""
    r = await api.put(f"{BASE}/providers/smtp/credentials", headers=strong(), json={**INSTALL, "revision": revision, **extra})
    if r.status_code == 200 and r.json()["channels"]["email"]["provider"] != "smtp":
        chosen = await api.patch(f"{BASE}/settings", headers=strong(),
                                 json={"revision": r.json()["revision"], "email_provider": "smtp"})
        assert chosen.status_code == 200, chosen.text
    return r


async def _drain():
    from core import notify_outbox
    return await notify_outbox.drain()


async def _test_send(api):
    import uuid
    r = await api.post(f"{BASE}/providers/smtp/test", headers=strong(), json={"request_id": str(uuid.uuid4())})
    assert r.status_code == 200, r.text
    return r.json()["delivery_id"]


@db_only
def test_settings_are_sealed_write_only_and_revisioned(monkeypatch):
    mail = _mail(monkeypatch)

    async def scenario(api, tokens, db):
        weak = (await api.put(f"{BASE}/providers/smtp/credentials", headers=strong(age=3600),
                              json={**INSTALL, "revision": 0})).status_code
        dealer = (await api.get(f"{BASE}/settings", headers={"Authorization": f"Bearer {tokens['a']}"})).status_code
        mail.result = ConfigError("auth_failed")
        refused = await _install(api)
        nothing_saved = await db.notification_settings.find_one({"id": "notifications"}, {"_id": 0})
        mail.result = None
        installed = await _install(api)
        stale = (await _install(api, revision=0)).status_code
        row = await db.notification_settings.find_one({"id": "notifications"}, {"_id": 0})
        view = (await api.get(f"{BASE}/settings", headers=strong())).json()
        kept = await _install(api, revision=view["revision"], password=None, from_name="TradeApp Notices")
        audit = await db.audit_events.find({"event": "notifications.credentials_installed"}, {"_id": 0}).to_list(10)
        return weak, dealer, refused, nothing_saved, installed, stale, row, view, kept, audit

    weak, dealer, refused, nothing_saved, installed, stale, row, view, kept, audit = with_governance(monkeypatch, scenario)
    assert weak == 403 and dealer == 403
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "auth_failed" and nothing_saved is None
    assert installed.status_code == 200, installed.text
    assert stale == 409
    smtp_row = row["providers"]["smtp"]
    assert smtp_row["password_enc"].startswith("fe1:") and "pw-not-real" not in str(row)
    assert "pw-not-real" not in str(view) and "password_enc" not in str(view)
    assert view["providers"]["smtp"]["secret_set"] is True and view["providers"]["smtp"]["state"] == "ok"
    assert view["channels"]["email"]["enabled"] is False  # installing never switches email on
    assert kept.status_code == 200, kept.text  # blank password keeps the installed one (Mail.send asserts it opens)
    assert audit and "pw-not-real" not in str(audit)


@db_only
def test_test_email_goes_through_the_outbox_and_is_logged(monkeypatch):
    mail = _mail(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        delivery_id = await _test_send(api)
        await _drain()
        row = await db.notification_deliveries.find_one({"id": delivery_id}, {"_id": 0})
        outbox = await db.notify_outbox.find_one({"id": delivery_id}, {"_id": 0})
        page = (await api.get(f"{BASE}/deliveries?channel=email", headers=strong())).json()
        return row, outbox, page

    row, outbox, page = with_governance(monkeypatch, scenario)
    assert mail.sent == ["admin@example.com"]
    assert row["status"] == "accepted" and row["destination"] == "a•••@example.com" and row["attempts"] == 1
    assert outbox["status"] == "sent" and outbox["to"] == {"user": "adm"}  # no address in the queue
    assert [d["id"] for d in page["deliveries"]] == [row["id"]] and "history" not in page["deliveries"][0]


@db_only
def test_a_connection_check_keeps_its_own_time_and_a_plain_send_writes_nothing(monkeypatch):
    """#1499: `at` is when the state began, so a check that passes again left the first pass on screen as the last."""
    _mail(monkeypatch)
    clock = {"now": "2026-12-20T08:00:00+00:00"}
    monkeypatch.setattr("notifications.settings._now", lambda: clock["now"])

    async def health(db):
        row = await db.notification_settings.find_one({"id": "notifications"}, {"_id": 0, "health": 1})
        return row["health"]["smtp"]

    async def scenario(api, tokens, db):
        from notifications import settings
        await _install(api)
        await settings.record_health("smtp", "unreachable", "connect_failed")
        clock["now"] = "2026-12-21T08:00:00+00:00"
        first = await api.post(f"{BASE}/providers/smtp/check", headers=strong())
        clock["now"] = "2026-12-22T09:00:00+00:00"
        second = await api.post(f"{BASE}/providers/smtp/check", headers=strong())
        clock["now"] = "2026-12-23T09:00:00+00:00"
        await settings.record_health("smtp", "ok")  # a message that went out: nothing to write
        after_send = await health(db)
        await settings.record_health("smtp", "unreachable", "timed_out")  # a message that did not
        return first, second, after_send, await health(db)

    first, second, after_send, after_failure = with_governance(monkeypatch, scenario)
    assert first.status_code == second.status_code == 200
    shown = second.json()["providers"]["smtp"]["health"]
    assert shown == {"state": "ok", "code": None, "at": "2026-12-21T08:00:00+00:00", "checked_at": "2026-12-22T09:00:00+00:00"}
    assert after_send == shown
    assert after_failure == {"state": "unreachable", "code": "timed_out", "at": "2026-12-23T09:00:00+00:00",
                             "checked_at": "2026-12-22T09:00:00+00:00"}


@db_only
def test_config_error_suspends_email_and_nothing_is_retried_until_fixed(monkeypatch):
    mail = _mail(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        mail.result = ConfigError("auth_failed")
        first = await _test_send(api)
        await _drain()
        second = await _test_send(api)
        await _drain()
        rows = {d: await db.notification_deliveries.find_one({"id": d}, {"_id": 0}) for d in (first, second)}
        boxes = {d: await db.notify_outbox.find_one({"id": d}, {"_id": 0}) for d in (first, second)}
        view = (await api.get(f"{BASE}/settings", headers=strong())).json()
        switch_on = (await api.patch(f"{BASE}/settings", headers=strong(),
                                     json={"revision": view["revision"], "channels": {"email": True}})).status_code
        alerts = await db.audit_events.count_documents({"event": "notifications.provider_suspended"})
        mail.result = None
        checked = (await api.post(f"{BASE}/providers/smtp/check", headers=strong())).status_code
        await _drain()
        after = {d: (await db.notification_deliveries.find_one({"id": d}, {"_id": 0}))["status"] for d in (first, second)}
        return rows, boxes, view, switch_on, alerts, checked, after

    rows, boxes, view, switch_on, alerts, checked, after = with_governance(monkeypatch, scenario)
    first, second = rows.values()
    assert first["status"] == "deferred" and first["reason"] == "auth_failed"
    assert second["status"] == "deferred" and second["reason"] == "needs_attention"  # waited: never sent to the server
    assert all(b["status"] == "pending" and b["attempts"] == 0 for b in boxes.values())  # Defer counts no attempt
    assert view["providers"]["smtp"]["health"]["state"] == "needs_attention"
    assert switch_on == 422  # a suspended provider can't be switched on
    assert alerts == 1  # one alert per suspension, not one per message
    assert checked == 200 and list(after.values()) == ["accepted", "accepted"]  # a passing check releases them


@db_only
def test_a_failed_send_keeps_its_reason_on_the_next_sweep(monkeypatch):
    """#1277 review: the sweep after WAIT_S finds the provider still suspended. The message whose own try failed keeps
    that reason (the log keeps saying Failed); one that never tried waits for the provider, as before."""
    mail = _mail(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        mail.result = ConfigError("sender_refused")
        first = await _test_send(api)
        await _drain()
        second = await _test_send(api)
        await _drain()
        await db.notify_outbox.update_many({"id": {"$in": [first, second]}},
                                           {"$set": {"next_at": "2000-01-01T00:00:00+00:00"}})
        await _drain()  # the next sweep
        return [await db.notification_deliveries.find_one({"id": d}, {"_id": 0}) for d in (first, second)]

    first, second = with_governance(monkeypatch, scenario)
    assert first["status"] == "deferred" and first["reason"] == "sender_refused" and first["attempts"] == 1
    assert second["status"] == "deferred" and second["reason"] == "needs_attention" and not second.get("attempts")
    assert mail.sent == []


@db_only
@pytest.mark.parametrize("result, reason", [(Uncertain("no_final_reply"), "no_final_reply"), ("hang", "deadline")])
def test_maybe_sent_is_held_and_never_sent_again(monkeypatch, result, reason):
    mail = _mail(monkeypatch)
    from core import notify_outbox
    monkeypatch.setattr(notify_outbox, "SEND_TIMEOUT_S", 0.5)

    async def scenario(api, tokens, db):
        await _install(api)
        mail.result = result
        delivery_id = await _test_send(api)
        await _drain()
        mail.result = None
        await db.notify_outbox.update_one({"id": delivery_id}, {"$set": {"next_at": "2000-01-01T00:00:00+00:00"}})
        await _drain()  # the deadline case: retried by the outbox, which now finds it held
        row = await db.notification_deliveries.find_one({"id": delivery_id}, {"_id": 0})
        box = await db.notify_outbox.find_one({"id": delivery_id}, {"_id": 0})
        return row, box

    row, box = with_governance(monkeypatch, scenario)
    assert row["status"] == "uncertain" and row["reason"] == reason and row["attempts"] == 1
    assert box["status"] == "failed" and box["last_error"].startswith("held")
    assert mail.sent == []


@db_only
def test_worker_lost_mid_send_and_changed_address(monkeypatch):
    mail = _mail(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        lost = await _test_send(api)
        await db.notification_deliveries.update_one({"id": lost}, {"$set": {"status": "sending", "attempts": 1}})
        await _drain()
        moved = await _test_send(api)
        await db.users.update_one({"id": "adm"}, {"$set": {"email": "amy@example.com"}})  # same mask (a•••@example.com): only the fingerprint sees it
        await _drain()
        return [(await db.notification_deliveries.find_one({"id": d}, {"_id": 0})) for d in (lost, moved)]

    lost, moved = with_governance(monkeypatch, scenario)
    assert lost["status"] == "uncertain" and lost["reason"] == "worker_lost"
    assert moved["status"] == "skipped" and moved["reason"] == "destination_changed"
    assert mail.sent == []


@db_only
def test_a_message_queued_before_a_key_change_still_goes_only_to_its_own_address(monkeypatch):
    """#1499: the first record key changes while messages wait. Their address is known under the earlier key, as long
    as that key is listed; a changed address still stops them."""
    from core import field_crypto
    from notifications import deliveries
    mail = _mail(monkeypatch)
    old, new = field_crypto.KEYS[0], b"n" * 32

    async def scenario(api, tokens, db):
        await _install(api)
        kept = await _test_send(api)
        monkeypatch.setattr(field_crypto, "KEYS", [new, old])
        await _drain()
        monkeypatch.setattr(field_crypto, "KEYS", [old, new])
        moved = await _test_send(api)
        monkeypatch.setattr(field_crypto, "KEYS", [new, old])
        address = (await db.users.find_one({"id": "adm"}))["email"]
        await db.users.update_one({"id": "adm"}, {"$set": {"email": "amy@example.com"}})
        await _drain()
        return address, [(await db.notification_deliveries.find_one({"id": d}, {"_id": 0})) for d in (kept, moved)]

    address, (kept, moved) = with_governance(monkeypatch, scenario)
    assert kept["status"] == "accepted" and mail.sent == [address]
    assert moved["status"] == "skipped" and moved["reason"] == "destination_changed"
    monkeypatch.setattr(field_crypto, "KEYS", [new])  # a key that is no longer listed proves nothing
    assert not deliveries.same_destination(kept, address)
    assert not deliveries.same_destination({**kept, "destination_fp": None}, address)


@db_only
def test_an_earlier_key_is_kept_while_a_waiting_message_needs_it(monkeypatch):
    """#1521 review: the key check answered "nothing needs an earlier key" while messages waited whose address is known
    only by it. Once it was removed they were skipped as if the recipient had changed their address."""
    from collections import Counter
    from datetime import datetime, timedelta, timezone
    from core import field_crypto, key_rotation, storage
    mail = _mail(monkeypatch)
    old, new = field_crypto.KEYS[0], b"n" * 32
    monkeypatch.setattr(storage, "r2_problem", lambda: "")

    async def scenario(api, tokens, db):
        await _install(api)

        async def check():
            """The key check's exit code with nothing else left on an earlier key, and what it says about messages."""
            notes = await key_rotation.unchecked(db, "all")
            return key_rotation.verdict(Counter(field_key_1=1), notes)[0], [n for n in notes if "messages" in n]

        async def row(delivery):
            return await db.notification_deliveries.find_one({"id": delivery}, {"_id": 0})

        async def change(delivery, **fields):
            await db.notification_deliveries.update_one({"id": delivery}, {"$set": fields})

        noted, unnoted = await _test_send(api), await _test_send(api)
        await db.notification_deliveries.update_one({"id": unnoted}, {"$unset": {"destination_kid": ""}})  # an older row
        assert (await check())[0] == 0                       # one key only: there is none to remove
        monkeypatch.setattr(field_crypto, "KEYS", [new, old])
        fresh = await _test_send(api)
        assert (await row(fresh))["destination_kid"] == field_crypto._kid(new)
        shown = (await api.get(f"{BASE}/deliveries/{fresh}", headers=strong())).json()
        listed = (await api.get(f"{BASE}/deliveries", headers=strong())).json()["deliveries"]
        assert len(listed) == 3 and not any(k.startswith("destination_") for r in (shown, *listed) for k in r)

        code, told = await check()
        assert code == 1 and told[0].startswith("2 messages")  # not the one queued since the change
        for status in ("deferred", "sending"):                 # paused, or a try that may still go back in the queue
            await change(noted, status=status)
            assert (await check())[1][0].startswith("2 messages")
        await change(noted, status="queued")
        ends = (await row(noted))["expires_at"]
        await change(noted, expires_at=(datetime.now(timezone.utc) - timedelta(minutes=1)).isoformat())
        assert (await check())[1][0].startswith("1 messages")  # an expired one is never sent
        await change(noted, expires_at=ends)

        address = (await db.users.find_one({"id": "adm"}))["email"]
        await _drain()
        assert [(await row(d))["status"] for d in (noted, unnoted, fresh)] == ["accepted"] * 3
        assert await check() == (0, [])                        # gone out: the earlier key can go

        # The mail server's password is sealed again with the first key, as the check's own counts ask for.
        settings = (await api.get(f"{BASE}/settings", headers=strong())).json()
        assert (await _install(api, settings["revision"])).status_code == 200
        kept, moved = await _test_send(api), await _test_send(api)
        monkeypatch.setattr(field_crypto, "KEYS", [new])       # removed; what was queued since the change still goes
        await db.notify_outbox.update_one({"id": moved}, {"$set": {"next_at": "9999"}})
        await _drain()
        await db.users.update_one({"id": "adm"}, {"$set": {"email": "amy@example.com"}})
        return address, await row(kept), await row(moved)

    address, kept, moved = with_governance(monkeypatch, scenario)
    from notifications import deliveries
    assert kept["status"] == "accepted" and mail.sent == [address] * 4
    assert moved["status"] == "queued" and deliveries.same_destination(moved, address)
    assert not deliveries.same_destination(moved, "amy@example.com")  # a changed address never inherits a message


@db_only
def test_producers_are_off_by_default(monkeypatch):
    _mail(monkeypatch)
    import notifications
    from notifications import catalogue
    monkeypatch.setitem(catalogue.EVENTS, "pilot_event", {**catalogue.EVENTS["admin_test"], "required": False})

    async def scenario(api, tokens, db):
        off = await notifications.notify("pilot_event", user_id="ua", channel="email", key="pilot:1")
        monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
        on = await notifications.notify("pilot_event", user_id="ua", channel="email", key="pilot:1")
        again = await notifications.notify("pilot_event", user_id="ua", channel="email", key="pilot:1")
        rows = await db.notification_deliveries.count_documents({"event": "pilot_event"})
        await _install(api)
        await _drain()
        waiting = await db.notification_deliveries.find_one({"id": "pilot:1"}, {"_id": 0})
        return off, on, again, rows, waiting

    off, on, again, rows, waiting = with_governance(monkeypatch, scenario)
    assert off is None and on == again == "pilot:1" and rows == 1  # one row per key
    assert waiting["status"] == "deferred" and waiting["reason"] == "channel_off"  # email is still switched off


@db_only
def test_a_stored_password_never_goes_to_a_new_server_or_account(monkeypatch):
    """Review of #1034: "leave blank to keep" only for the same host, port, security and username."""
    mail = _mail(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        out = {}
        for name, change in (("host", {"host": "mail.attacker.example"}), ("port", {"port": 465, "security": "tls"}),
                             ("username", {"username": "other@tradeapp.example"})):
            rev = (await api.get(f"{BASE}/settings", headers=strong())).json()["revision"]
            r = await _install(api, revision=rev, password=None, **change)
            out[name] = (r.status_code, (r.json().get("detail") or {}).get("code"))
        rev = (await api.get(f"{BASE}/settings", headers=strong())).json()["revision"]
        same = (await _install(api, revision=rev, password=None, from_name="TradeApp Notices")).status_code
        return out, same

    out, same = with_governance(monkeypatch, scenario)
    assert all(v == (422, "secret_required") for v in out.values()), out
    assert all(host == "mail.tradeapp.example" for host, _ in mail.checked)  # never signed in anywhere else
    assert same == 200


@db_only
def test_resaving_the_source_does_not_lift_a_suspension(monkeypatch):
    mail = _mail(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        mail.result = ConfigError("auth_failed")
        await _test_send(api)
        await _drain()
        rev = (await api.get(f"{BASE}/settings", headers=strong())).json()["revision"]
        resave = (await api.patch(f"{BASE}/settings", headers=strong(),
                                  json={"revision": rev, "sources": {"smtp": "cockpit"}})).status_code
        view = (await api.get(f"{BASE}/settings", headers=strong())).json()
        return resave, view

    resave, view = with_governance(monkeypatch, scenario)
    assert resave == 422  # nothing changed
    assert view["providers"]["smtp"]["health"]["state"] == "needs_attention"


@db_only
def test_out_of_attempts_is_dead_in_the_log(monkeypatch):
    mail = _mail(monkeypatch)
    from core import notify_outbox

    async def scenario(api, tokens, db):
        await _install(api)
        mail.result = NotSubmitted("server_unreachable")
        delivery_id = await _test_send(api)
        await db.notify_outbox.update_one({"id": delivery_id}, {"$set": {"attempts": notify_outbox.MAX_ATTEMPTS - 1}})
        await _drain()
        return (await db.notification_deliveries.find_one({"id": delivery_id}, {"_id": 0}),
                await db.notify_outbox.find_one({"id": delivery_id}, {"_id": 0}))

    row, box = with_governance(monkeypatch, scenario)
    assert row["status"] == "dead" and row["reason"] == "server_unreachable"
    assert row["attempts"] == box["attempts"] == notify_outbox.MAX_ATTEMPTS  # the outbox's count decides (#1038)
    assert box["status"] == "failed" and box["last_error"].startswith("dead")


def _fail_settings_once(monkeypatch):
    """The next read of the settings fails (a database error before the message reaches `sending`)."""
    from notifications import dispatch
    real, calls = dispatch.settings.load, []

    async def load(*a, **kw):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("database unavailable")
        return await real(*a, **kw)
    monkeypatch.setattr(dispatch.settings, "load", load)


async def _due_now(db, delivery_id):
    from datetime import datetime, timezone
    await db.notify_outbox.update_one({"id": delivery_id}, {"$set": {"next_at": datetime.now(timezone.utc).isoformat()}})


@db_only
def test_a_try_that_stops_before_sending_is_counted_once_in_both(monkeypatch):
    """#1038: the delivery records the outbox's attempt number, so a try that never reached `sending` can't leave the
    two counts apart."""
    mail = _mail(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        delivery_id = await _test_send(api)
        _fail_settings_once(monkeypatch)
        await _drain()  # try 1 stops before sending
        await _due_now(db, delivery_id)
        mail.result = NotSubmitted("server_unreachable")
        await _drain()  # try 2 reaches the server and is not submitted
        return (await db.notification_deliveries.find_one({"id": delivery_id}, {"_id": 0}),
                await db.notify_outbox.find_one({"id": delivery_id}, {"_id": 0}))

    row, box = with_governance(monkeypatch, scenario)
    assert box["status"] == "pending" and box["attempts"] == 2
    assert row["status"] == "queued" and row["attempts"] == 2


@db_only
def test_the_outbox_giving_up_closes_a_waiting_delivery(monkeypatch):
    """#1038: the outbox's last try fails before `sending`; the delivery is closed as dead, not left queued."""
    _mail(monkeypatch)
    from core import notify_outbox
    told = []

    async def tell(key, error):
        told.append(key)
    monkeypatch.setattr(notify_outbox, "_tell_support", tell)

    async def scenario(api, tokens, db):
        await _install(api)
        delivery_id = await _test_send(api)
        await db.notify_outbox.update_one({"id": delivery_id}, {"$set": {"attempts": notify_outbox.MAX_ATTEMPTS - 1}})
        _fail_settings_once(monkeypatch)
        await _drain()
        return (delivery_id, await db.notification_deliveries.find_one({"id": delivery_id}, {"_id": 0}),
                await db.notify_outbox.find_one({"id": delivery_id}, {"_id": 0}))

    delivery_id, row, box = with_governance(monkeypatch, scenario)
    assert box["status"] == "dead" and told == [delivery_id]
    assert row["status"] == "dead" and row["reason"] == "outbox_gave_up"
    assert row["attempts"] == box["attempts"] == notify_outbox.MAX_ATTEMPTS  # both end on the same count


@db_only
def test_test_limit_holds_under_parallel_requests_and_a_test_is_pinned(monkeypatch):
    _mail(monkeypatch)
    import uuid

    async def scenario(api, tokens, db):
        await _install(api)
        rs = await asyncio.gather(*[api.post(f"{BASE}/providers/smtp/test", headers=strong(),
                                             json={"request_id": str(uuid.uuid4())}) for _ in range(8)])
        codes = sorted(r.status_code for r in rs)
        first = next(r.json()["delivery_id"] for r in rs if r.status_code == 200)
        rev = (await api.get(f"{BASE}/settings", headers=strong())).json()["revision"]
        await _install(api, revision=rev, from_name="TradeApp Notices")  # a new generation before the send
        await _drain()
        return codes, await db.notification_deliveries.find_one({"id": first}, {"_id": 0})

    codes, row = with_governance(monkeypatch, scenario)
    assert codes == [200] * 5 + [429] * 3
    assert row["status"] == "skipped" and row["reason"] == "settings_changed"
