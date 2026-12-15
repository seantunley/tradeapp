"""#1130 part B: the branded email layout, the welcome email when an application is accepted and the short note when
one is declined. Pure rendering first, then accept and decline through the app and the outbox with a faked mail
server (from test_notifications_stage1)."""
from datetime import datetime, timedelta, timezone

import pytest

from notifications import catalogue

BANNED = ("AI ", " AI", "ChatGPT", "OpenAI", "Gemini", "model", "prompt", "generated", "OutVIN", "Kredo", "CarTrust",
          "Bimmervin", "mbtools", "JLR", "OSH", "TU ")


def test_every_template_obeys_the_wording_rules():
    for event, spec in catalogue.EVENTS.items():
        for channel in spec["channels"]:
            words = " ".join(str(v) for v in spec[channel].values())
            assert not [w for w in BANNED if w in words], (event, channel)


def test_welcome_email_is_branded_and_escapes_data():
    out = catalogue.render("dealer_welcome", "email", {
        "name": "<b>Ann</b>", "dealership": "A & B Motors", "link": 'https://app.example/reset-password?token=x"y'})
    assert out["subject"] == "Welcome to TradeAPP"
    page = out["html"]
    assert page.startswith("<!DOCTYPE html>") and "TradeAPP</td>" in page and "Welcome to TradeAPP</h1>" in page
    assert "&lt;b&gt;Ann&lt;/b&gt;" in page and "<b>Ann</b>" not in page and "A &amp; B Motors" in page
    assert 'href="https://app.example/reset-password?token=x&quot;y"' in page and "Choose your password</a>" in page
    assert "You are receiving this because you applied to join TradeAPP." in page
    assert "{name}" not in page and "{dealership}" not in page
    text = out["text"]
    assert text.startswith("Hello <b>Ann</b>,") and "Choose your password: https://app.example/" in text
    assert text.endswith("You are receiving this because you applied to join TradeAPP.")


def test_no_link_means_no_button():
    out = catalogue.render("dealer_welcome", "email", {"name": "Ann", "dealership": "X"})
    assert "Choose your password</a>" not in out["html"] and "Choose your password:" not in out["text"]
    assert "<a " not in out["html"]


def test_test_email_uses_the_layout_too():
    out = catalogue.render("admin_test", "email", {"name": "Sean"})
    assert "Test email</h1>" in out["html"] and "Hello Sean," in out["html"] and out["subject"] == "TradeAPP test email"


# ---------------------------------------------------------------- through the app and the outbox (Postgres)

from test_notifications_stage1 import _drain, _install, _mail, db_only  # noqa: E402
from test_onboarding_decisions import _application, _prepare  # noqa: E402
from test_threat import with_governance  # noqa: E402


class Capture:
    """Keeps each message the faked mail server takes."""

    def __init__(self, mail):
        self.messages, self._send = [], mail.send

    async def send(self, s, msg):
        self.messages.append(msg)
        return await self._send(s, msg)


def _email_on(monkeypatch):
    mail = _mail(monkeypatch)
    from notifications import dispatch
    cap = Capture(mail)
    monkeypatch.setattr(dispatch.ADAPTERS["smtp"], "send", cap.send)
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
    monkeypatch.setenv("APP_BASE_URL", "https://app.tradeapp.example")
    return mail, cap


async def _switch_email_on(db):
    await db.notification_settings.update_one({"id": "notifications"}, {"$set": {"channels.email.enabled": True}})


@db_only
def test_accepting_emails_a_set_password_link_instead_of_a_password(monkeypatch):
    mail, cap = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        ref = await _application(db)
        res = await api.post(f"/api/admin/onboarding/{ref}/accept", headers=strong(),
                             json={"manager": True, "cover_agent": False})
        await _drain()
        body = res.json()
        delivery = await db.notification_deliveries.find_one({"id": f"welcome:{body['user']['id']}"}, {"_id": 0})
        outbox = await db.notify_outbox.find_one({"id": f"welcome:{body['user']['id']}"}, {"_id": 0})
        grants = await db.password_resets.find({"user_id": body["user"]["id"]}, {"_id": 0}).to_list(5)
        return res.status_code, body, delivery, outbox, grants

    status, body, delivery, outbox, grants = with_governance(monkeypatch, scenario)
    assert status == 200, body
    assert body["password"] is None and body["welcome_email"] is True
    assert mail.sent == ["jacques@platwheels.co.za"] and delivery["status"] == "accepted"
    assert "token=" not in str(outbox) and "reset-password" not in str(outbox)  # no live link in the queue
    msg = cap.messages[0]
    assert msg.subject == "Welcome to TradeAPP" and "Platinum Wheels" in msg.text
    assert "https://app.tradeapp.example/reset-password?token=" in msg.html
    assert len(grants) == 1 and grants[0]["invitation"] is False and grants[0]["consumed_at"] is None
    lasts = datetime.fromisoformat(grants[0]["expires_at"]) - datetime.fromisoformat(grants[0]["created_at"])
    assert lasts == timedelta(seconds=catalogue.WELCOME_LINK_S)


@db_only
def test_without_working_email_accept_still_returns_a_password(monkeypatch):
    mail, _ = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        await _install(api)  # installed, but the email channel stays switched off
        ref = await _application(db)
        res = await api.post(f"/api/admin/onboarding/{ref}/accept", headers=strong(), json={})
        rows = await db.notification_deliveries.count_documents({"event": "dealer_welcome"})
        return res.json(), rows

    body, rows = with_governance(monkeypatch, scenario)
    assert len(body["password"]) == 16 and body["welcome_email"] is False and rows == 0 and mail.sent == []


@db_only
def test_declining_sends_a_short_note_without_the_reason(monkeypatch):
    mail, cap = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        ref = await _application(db)
        res = await api.post(f"/api/admin/onboarding/{ref}/decline", headers=strong(),
                             json={"reason": "Not a VAT vendor yet"})
        await _drain()
        delivery = await db.notification_deliveries.find_one({"id": f"declined:{ref}"}, {"_id": 0})
        return res.json(), delivery, ref

    body, delivery, ref = with_governance(monkeypatch, scenario)
    assert body == {"status": "declined", "applicant_emailed": True}
    assert mail.sent == ["jacques@platwheels.co.za"] and delivery["recipient_ref"] == f"application:{ref}"
    msg = cap.messages[0]
    assert msg.subject == "Your TradeAPP application" and "Platinum Wheels" in msg.text
    assert "VAT" not in msg.text and "VAT" not in msg.html


@db_only
def test_a_welcome_waits_while_the_app_address_is_missing(monkeypatch):
    mail, _ = _email_on(monkeypatch)
    monkeypatch.delenv("APP_BASE_URL")

    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        ref = await _application(db)
        body = (await api.post(f"/api/admin/onboarding/{ref}/accept", headers=strong(), json={})).json()
        await _drain()
        return await db.notification_deliveries.find_one({"id": f"welcome:{body['user']['id']}"}, {"_id": 0})

    delivery = with_governance(monkeypatch, scenario)
    assert delivery["status"] == "deferred" and delivery["reason"] == "no_app_url" and mail.sent == []


@pytest.mark.parametrize("event", ["dealer_welcome", "application_declined"])
def test_new_events_are_email_only_and_expire(event):
    spec = catalogue.EVENTS[event]
    assert spec["channels"] == ("email",) and spec["expires_s"] == 3 * catalogue.DAY and not spec.get("required")
