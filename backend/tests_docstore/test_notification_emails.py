"""#1130 part B: the branded email layout, the welcome email when an application is accepted and the short note when
one is declined. Pure rendering first, then accept and decline through the app and the outbox with a faked mail
server (from test_notifications_stage1)."""
from datetime import datetime, timedelta

import pytest

from notifications import catalogue

BANNED = ("AI ", " AI", "ChatGPT", "OpenAI", "Gemini", "model", "prompt", "generated", "OutVIN", "Kredo", "CarTrust",
          "Bimmervin", "mbtools", "JLR", "OSH", "TU ")


def test_every_template_obeys_the_wording_rules():
    for event, spec in catalogue.EVENTS.items():
        for channel in spec["channels"]:
            words = " ".join(str(v) for v in spec.get(channel, {}).values())
            assert not [w for w in BANNED if w in words], (event, channel)


def test_welcome_email_is_branded_and_escapes_data():
    out = catalogue.render("dealer_welcome", "email", {
        "name": "<b>Ann</b>", "dealership": "A & B Motors", "link": 'https://app.example/reset-password?token=x"y'})
    assert out["subject"] == "Welcome to TradeApp"
    page = out["html"]
    assert page.startswith("<!DOCTYPE html>") and 'alt="TradeApp"' in page and "Welcome to TradeApp</h1>" in page
    assert "&lt;b&gt;Ann&lt;/b&gt;" in page and "<b>Ann</b>" not in page and "A &amp; B Motors" in page
    assert 'href="https://app.example/reset-password?token=x&quot;y"' in page and "Choose your password</a>" in page
    assert "You are receiving this because you applied to join TradeApp." in page
    assert "{name}" not in page and "{dealership}" not in page
    text = out["text"]
    assert text.startswith("Hello <b>Ann</b>,") and "Choose your password: https://app.example/" in text
    assert text.endswith("You are receiving this because you applied to join TradeApp.")


def test_no_link_means_no_button():
    out = catalogue.render("dealer_welcome", "email", {"name": "Ann", "dealership": "X"})
    assert "Choose your password</a>" not in out["html"] and "Choose your password:" not in out["text"]
    assert "<a " not in out["html"]


def test_test_email_uses_the_layout_too():
    out = catalogue.render("admin_test", "email", {"name": "Sean"})
    assert "Test email</h1>" in out["html"] and "Hello Sean," in out["html"] and out["subject"] == "TradeApp test email"


@pytest.mark.parametrize("event", [k for k, v in catalogue.EVENTS.items() if "email" in v])
def test_all_email_defaults_have_one_local_logo_and_sign_off(event):
    from notifications import layout

    data = dict(catalogue.META.get(event, {}).get("sample", {"name": "Ann", "code": "105357"}))
    data["link"] = "https://app.example/car"
    out = catalogue.render(event, "email", data)
    page = out["html"]
    assert page.count("<img ") == page.count(layout.LOGO_SRC) == 1
    assert "data:image" not in page and 'alt="TradeApp"' in page
    assert page.count("The TradeApp Team") == out["text"].count("The TradeApp Team") == 1
    assert page.count("<a ") == int(bool(catalogue.EVENTS[event].get("link")))
    assert "{" not in out["text"]
    if event == "application_email_code":
        assert "105357" in page and "15 minutes" in page and "Never share" in page


def test_cover_summary_and_custom_preview():
    from notifications.admin import _sample

    event = "cover_cancelled_condition"
    data = {**catalogue.META[event]["sample"], "change": "details", "car": "A & B <test>"}
    out = catalogue.render(event, "email", data)
    assert "details" in out["html"] and "A &amp; B &lt;test&gt;" in out["html"]
    assert "Cancelled cover · R185,000" in out["text"]
    preview = _sample(event, "email", {"text": "Hi {name}, <img> {car}"})
    assert "Hi Ann, &lt;img&gt; 2020 VW Polo" in preview["html"]
    assert "Cancelled cover ·" not in preview["html"]
    assert 'src="data:image/png;base64,' in preview["html"] and "cid:" not in preview["html"]


def test_inline_png_matches_the_email_in_both_transports():
    import base64
    from email import policy
    from email.parser import BytesParser

    from notifications import layout
    from notifications.channels.base import Message
    from notifications.channels.email import postmark, smtp

    out = catalogue.render("admin_test", "email", {"name": "Ann"})
    msg = Message(delivery_id="test", to="ann@example.com", **out)
    cfg = postmark.PostmarkSettings(server_token="test", from_address="app@example.com")
    payload = postmark.body(cfg, msg)
    image, = payload["Attachments"]
    assert image["ContentID"] == layout.LOGO_SRC and image["ContentType"] == "image/png"
    assert payload["TrackOpens"] is False and payload["TrackLinks"] == "None"
    png = base64.b64decode(image["Content"])
    assert png.startswith(b"\x89PNG") and len(png) < 40000
    server = smtp.SmtpSettings("mail.example.com", 465, "tls", "test", "test", "app@example.com")
    mail = BytesParser(policy=policy.default).parsebytes(smtp.build(server, msg))
    plain, related = mail.iter_parts()
    assert "The TradeApp Team" in plain.get_content() and related.get_content_type() == "multipart/related"
    page, pic = related.iter_parts()
    assert layout.LOGO_SRC in page.get_content() and pic["Content-ID"] == f"<{layout.LOGO_ID}>"
    assert pic.get_content_disposition() == "inline" and pic.get_payload(decode=True) == png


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
    assert msg.subject == "Welcome to TradeApp" and "Platinum Wheels" in msg.text
    assert "https://app.tradeapp.example/reset-password?token=" in msg.html
    assert len(grants) == 1 and grants[0]["purpose"] == "dealer_setup" and grants[0]["consumed_at"] is None
    lasts = datetime.fromisoformat(grants[0]["expires_at"]) - datetime.fromisoformat(grants[0]["created_at"])
    assert lasts == timedelta(seconds=catalogue.WELCOME_LINK_S)


# ---------------------------------------------------------------- the set-up grant through /api/auth/reset-password

RESET = "/api/auth/reset-password"


async def _pending_dealer(db, uid="new1", email="new1@example.com"):
    """An account as acceptance makes it for a welcome email: a password nobody knows, waiting for set-up."""
    from core.auth import hash_password
    from routes.auth import credential_fp
    hashed = hash_password("Unknown-Random-Password-1")
    await db.users.insert_one({"id": uid, "email": email, "password_hash": hashed, "role": "dealer", "active": True,
                               "archived_at": None, "dealer_info": {"first_name": "New"},
                               "password_setup": {"pending": True, "credential_fp": credential_fp(hashed)}})
    return uid, email


def _no_breach_check(monkeypatch):
    from routes import auth

    async def ok(password):
        return None
    monkeypatch.setattr(auth, "validate_new_password", ok)




@db_only
def test_a_setup_link_works_once_and_sets_the_password(monkeypatch):
    _no_breach_check(monkeypatch)

    async def scenario(api, tokens, db):
        from routes.auth import issue_setup_link
        uid, email = await _pending_dealer(db)
        token = await issue_setup_link(uid, email, 3600)
        first = await api.post(RESET, json={"token": token, "new_password": "Chosen-Password-77"})
        again = await api.post(RESET, json={"token": token, "new_password": "Other-Password-77"})
        login = await api.post("/api/auth/login", json={"email": email, "password": "Chosen-Password-77"})
        user = await db.users.find_one({"id": uid}, {"_id": 0, "password_setup": 1})
        after = await issue_setup_link(uid, email, 3600)  # set-up is over: no new link either
        return first.status_code, again.status_code, login.status_code, user, after

    first, again, login, user, after = with_governance(monkeypatch, scenario)
    assert (first, again, login) == (200, 400, 200)
    assert "password_setup" not in user and after is None


@db_only
def test_a_newer_setup_link_replaces_the_older_and_a_reset_grant_is_not_a_setup_grant(monkeypatch):
    _no_breach_check(monkeypatch)

    async def scenario(api, tokens, db):
        from routes.auth import issue_password_link, issue_setup_link
        uid, email = await _pending_dealer(db)
        old = await issue_setup_link(uid, email, 3600)
        new = await issue_setup_link(uid, email, 3600)
        stale = await api.post(RESET, json={"token": old, "new_password": "Chosen-Password-77"})
        # A setup grant's record presented with a reset token's type (and the other way) is refused.
        _, reset_token = await issue_password_link({"id": uid, "email": email}, None)
        import jwt as pyjwt
        from core import jwt_keys
        claims = pyjwt.decode(new, options={"verify_signature": False})
        as_reset = jwt_keys.encode({**claims, "type": "pwreset"})
        crossed = await api.post(RESET, json={"token": as_reset, "new_password": "Chosen-Password-77"})
        fresh = await api.post(RESET, json={"token": new, "new_password": "Chosen-Password-77"})
        return stale.status_code, crossed.status_code, fresh.status_code

    assert with_governance(monkeypatch, scenario) == (400, 400, 200)


@db_only
@pytest.mark.parametrize("change", ["email", "admin_reset", "switched_off", "expired"])
def test_a_setup_link_stops_working_when_the_account_changes(monkeypatch, change):
    _no_breach_check(monkeypatch)

    async def scenario(api, tokens, db):
        from routes.auth import issue_setup_link
        uid, email = await _pending_dealer(db)
        token = await issue_setup_link(uid, email, -5 if change == "expired" else 3600)
        if change == "email":
            await db.users.update_one({"id": uid}, {"$set": {"email": "moved@example.com"}})
        elif change == "admin_reset":  # any new password ends set-up: the grant names the old one
            await db.users.update_one({"id": uid}, {"$set": {"password_hash": "$2b$12$another"}})
        elif change == "switched_off":
            await db.users.update_one({"id": uid}, {"$set": {"active": False}})
        res = await api.post(RESET, json={"token": token, "new_password": "Chosen-Password-77"})
        user = await db.users.find_one({"id": uid}, {"_id": 0, "password_hash": 1})
        return res.status_code, user

    status, user = with_governance(monkeypatch, scenario)
    assert status == 400 and user["password_hash"] != "Chosen-Password-77"


@db_only
def test_two_uses_of_one_setup_link_at_once_set_one_password(monkeypatch):
    import asyncio
    _no_breach_check(monkeypatch)

    async def scenario(api, tokens, db):
        from routes.auth import issue_setup_link
        uid, email = await _pending_dealer(db)
        token = await issue_setup_link(uid, email, 3600)
        a, b = await asyncio.gather(
            api.post(RESET, json={"token": token, "new_password": "Chosen-Password-77"}),
            api.post(RESET, json={"token": token, "new_password": "Other-Password-88"}))
        ok_a = (await api.post("/api/auth/login", json={"email": email, "password": "Chosen-Password-77"})).status_code
        ok_b = (await api.post("/api/auth/login", json={"email": email, "password": "Other-Password-88"})).status_code
        return sorted([a.status_code, b.status_code]), sorted([ok_a, ok_b])

    codes, logins = with_governance(monkeypatch, scenario)
    assert codes == [200, 400] and logins[0] == 200 and logins[1] != 200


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
    assert msg.subject == "Your TradeApp application" and "Platinum Wheels" in msg.text
    assert "VAT" not in msg.text and "VAT" not in msg.html


@db_only
def test_without_an_https_app_address_accept_returns_a_password(monkeypatch):
    mail, _ = _email_on(monkeypatch)
    monkeypatch.delenv("APP_BASE_URL")

    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        ref = await _application(db)
        body = (await api.post(f"/api/admin/onboarding/{ref}/accept", headers=strong(), json={})).json()
        user = await db.users.find_one({"id": body["user"]["id"]}, {"_id": 0, "password_setup": 1})
        return body, user

    body, user = with_governance(monkeypatch, scenario)
    assert body["welcome_email"] is False and len(body["password"]) == 16 and "password_setup" not in user
    assert mail.sent == []


@db_only
def test_a_queued_welcome_waits_if_the_address_goes_and_is_skipped_once_set_up_ends(monkeypatch):
    mail, _ = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        ref = await _application(db)
        body = (await api.post(f"/api/admin/onboarding/{ref}/accept", headers=strong(), json={})).json()
        uid = body["user"]["id"]
        monkeypatch.delenv("APP_BASE_URL")
        await _drain()
        waiting = await db.notification_deliveries.find_one({"id": f"welcome:{uid}"}, {"_id": 0})
        # The admin's recovery: Reset password on the person's page (the real route, with no email service at all).
        # The queued welcome then never goes.
        monkeypatch.setenv("APP_BASE_URL", "https://app.tradeapp.example")
        reset = await api.post(f"/api/admin/dealers/{uid}/password", headers=strong(), json={})
        assert reset.status_code == 200 and len(reset.json()["password"]) == 16, reset.text
        login = await api.post("/api/auth/login", json={"email": "jacques@platwheels.co.za",
                                                        "password": reset.json()["password"]})
        assert login.status_code == 200, login.text
        assert "password_setup" not in await db.users.find_one({"id": uid}, {"_id": 0, "password_setup": 1})
        await db.notify_outbox.update_one({"id": f"welcome:{uid}"}, {"$set": {"next_at": "2000-01-01T00:00:00+00:00"}})
        await _drain()
        skipped = await db.notification_deliveries.find_one({"id": f"welcome:{uid}"}, {"_id": 0})
        grants = await db.password_resets.count_documents({"user_id": uid})
        return waiting, skipped, grants

    waiting, skipped, grants = with_governance(monkeypatch, scenario)
    assert waiting["status"] == "deferred" and waiting["reason"] == "no_app_url"
    assert skipped["status"] == "skipped" and skipped["reason"] == "setup_not_pending" and grants == 0
    assert mail.sent == []


@db_only
def test_a_decline_note_is_not_sent_for_an_application_past_its_retention(monkeypatch):
    mail, _ = _email_on(monkeypatch)

    async def scenario(api, tokens, db):
        from test_threat import strong
        await _prepare(monkeypatch, db)
        await _install(api)
        await _switch_email_on(db)
        ref = await _application(db)
        await api.post(f"/api/admin/onboarding/{ref}/decline", headers=strong(), json={"reason": "x"})
        await db.access_requests.update_one({"id": ref}, {"$set": {"purge_at": "2000-01-01T00:00:00+00:00"}})
        await _drain()
        return await db.notification_deliveries.find_one({"id": f"declined:{ref}"}, {"_id": 0})

    delivery = with_governance(monkeypatch, scenario)
    assert delivery["status"] == "skipped" and delivery["reason"] == "destination_changed" and mail.sent == []


@pytest.mark.parametrize("event", ["dealer_welcome", "application_declined"])
def test_new_events_are_email_only_and_expire(event):
    spec = catalogue.EVENTS[event]
    assert spec["channels"] == ("email",) and spec["expires_s"] == 3 * catalogue.DAY and not spec.get("required")


@pytest.mark.parametrize("value, origin", [
    ("https://app.tradeapp.co.za", "https://app.tradeapp.co.za"),
    ("https://app.tradeapp.co.za/", "https://app.tradeapp.co.za"),
    ("https://app.tradeapp.co.za:8443/portal", "https://app.tradeapp.co.za:8443/portal"),
    ("", ""), ("http://app.tradeapp.co.za", ""), ("https://", ""), ("https:///path", ""),
    ("https://user:pw@app.tradeapp.co.za", ""), ("https://evil.example@app.tradeapp.co.za", ""),
    ("https://app.tradeapp.co.za/?x=1", ""), ("https://app.tradeapp.co.za/#frag", ""),
    ("https://app.tradeapp.co.za:99999", ""), ("https://app.trade app.co.za", ""), ("javascript:alert(1)", ""),
])
def test_only_a_plain_https_origin_makes_links(monkeypatch, value, origin):
    from routes.auth import setup_origin
    monkeypatch.setenv("APP_BASE_URL", value)
    assert setup_origin() == origin


@db_only
def test_a_failed_audit_entry_rolls_back_the_whole_setup(monkeypatch):
    """auth.password_setup must commit with the change (business_events.SAME_TRANSACTION): if it can't be written,
    the grant stays unused and the password unchanged."""
    _no_breach_check(monkeypatch)

    async def scenario(api, tokens, db):
        import governance
        from routes.auth import issue_setup_link
        uid, email = await _pending_dealer(db)
        token = await issue_setup_link(uid, email, 3600)
        before = await db.users.find_one({"id": uid}, {"_id": 0, "password_hash": 1, "password_setup": 1})
        real = governance.record

        async def failing(event, *a, **k):
            if event == "auth.password_setup":
                raise RuntimeError("audit store unavailable")
            return await real(event, *a, **k)
        monkeypatch.setattr(governance, "record", failing)
        try:
            status = (await api.post(RESET, json={"token": token, "new_password": "Chosen-Password-77"})).status_code
        except RuntimeError:
            status = "raised"
        monkeypatch.setattr(governance, "record", real)
        after = await db.users.find_one({"id": uid}, {"_id": 0, "password_hash": 1, "password_setup": 1})
        grant = await db.password_resets.find_one({"user_id": uid}, {"_id": 0, "consumed_at": 1})
        retry = (await api.post(RESET, json={"token": token, "new_password": "Chosen-Password-77"})).status_code
        events = await db.audit_events.count_documents({"event": "auth.password_setup"})
        return status, before, after, grant, retry, events

    status, before, after, grant, retry, events = with_governance(monkeypatch, scenario)
    assert status in (500, "raised")
    assert after == before and grant["consumed_at"] is None  # nothing changed
    assert retry == 200 and events == 1  # the same link then works once, with its audit entry


@db_only
def test_welcome_and_decline_go_through_postmark(monkeypatch):
    """The combined path after #1127: Postmark is the email provider, installed in the cockpit."""
    from test_notifications_postmark import INSTALL as PM, _fakes
    from test_threat import strong
    fakes = _fakes(monkeypatch)
    cap = []
    real_send = fakes["postmark"].send

    async def send(s, msg):
        cap.append(msg)
        return await real_send(s, msg)
    from notifications import dispatch
    monkeypatch.setattr(dispatch.ADAPTERS["postmark"], "send", send)
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
    monkeypatch.setenv("APP_BASE_URL", "https://app.tradeapp.example")

    async def scenario(api, tokens, db):
        await _prepare(monkeypatch, db)
        installed = await api.put("/api/admin/notifications/providers/postmark/credentials", headers=strong(),
                                  json={**PM, "revision": 0})
        assert installed.status_code == 200, installed.text
        await _switch_email_on(db)
        accepted = (await api.post(f"/api/admin/onboarding/{await _application(db)}/accept", headers=strong(),
                                   json={})).json()
        declined = (await api.post(f"/api/admin/onboarding/{await _application(db, email='other@example.com', dealership='Other Motors')}/decline",
                                   headers=strong(), json={"reason": "x"})).json()
        await _drain()
        rows = await db.notification_deliveries.find({}, {"_id": 0, "event": 1, "provider": 1, "status": 1}).to_list(None)
        return accepted, declined, rows

    accepted, declined, rows = with_governance(monkeypatch, scenario)
    assert accepted["welcome_email"] is True and accepted["password"] is None and declined["applicant_emailed"] is True
    assert sorted((r["event"], r["provider"], r["status"]) for r in rows) == [
        ("application_declined", "postmark", "accepted"), ("dealer_welcome", "postmark", "accepted")]
    assert [m.to for m in cap] == ["jacques@platwheels.co.za", "other@example.com"] or \
        sorted(m.to for m in cap) == ["jacques@platwheels.co.za", "other@example.com"]
    assert fakes["smtp"].sent == []
