"""#1130 part C: cover events by email, beside the existing push. New cover and price changes (up and down) go to the
car's owner, whose "New cover on my vehicles" switch applies; a decline and a win go to the covering dealer. Off while
the notification layer is off. Faked mail server, as in test_notifications_stage1."""
from notifications import catalogue
from test_notification_emails import BANNED, Capture, _switch_email_on  # noqa: F401
from test_notifications_stage1 import _drain, _install, _mail, db_only
from test_threat import with_governance
from test_api_core import auth


def test_cover_templates_render_with_a_button_to_the_car():
    out = catalogue.render("cover_changed", "email", {
        "name": "Ben", "who": "Ann · A Motors", "was": "R100,000", "amount": "R120,000", "car": "2019 Toyota Hilux",
        "direction": "raised", "link": "https://app.example/vehicle/sub-b"})
    assert out["subject"] == "Cover raised on 2019 Toyota Hilux"
    assert "Ann · A Motors changed their cover on 2019 Toyota Hilux from R100,000 to R120,000." in out["text"]
    assert 'href="https://app.example/vehicle/sub-b"' in out["html"] and "Open the car</a>" in out["html"]


def _on(monkeypatch):
    mail = _mail(monkeypatch)
    from notifications import dispatch
    cap = Capture(mail)
    monkeypatch.setattr(dispatch.ADAPTERS["smtp"], "send", cap.send)
    monkeypatch.setenv("NOTIFICATIONS_ENABLED", "true")
    monkeypatch.setenv("APP_BASE_URL", "https://app.tradeapp.example")
    import push_direct

    async def fake_send(_db, users, data, tokens=None):  # no push provider in tests: delivered
        return {"delivered": len(users)}
    monkeypatch.setattr(push_direct, "send", fake_send)
    return mail, cap


@db_only
def test_cover_events_are_emailed_to_the_right_dealer(monkeypatch):
    mail, cap = _on(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        await _switch_email_on(db)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        owner = (await db.users.find_one({"id": "ub"}, {"_id": 0, "email": 1}))["email"]
        agent = (await db.users.find_one({"id": "ua"}, {"_id": 0, "email": 1}))["email"]
        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        raised = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 110000})).json()["cover"]
        await api.post(f"/api/submissions/sub-b/covers/{placed['id']}/decline", headers=b,
                       json={"expected_version": raised["updated_at"]})
        # The owner switches cover emails off: a new price after the decline sends them no email.
        await db.users.update_one({"id": "ub"}, {"$set": {"notification_preferences.cover_offer_received": False}})
        again = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 120000})).json()["cover"]
        sold = await api.patch("/api/submissions/sub-b/deal", headers=b, json={
            "done": True, "sold": True, "sale_price_zar": 120000,
            "buyer": {"kind": "cover", "cover_id": again["id"], "expected_price_zar": 120000,
                      "expected_version": again["updated_at"]}})
        await _drain()
        rows = await db.notification_deliveries.find({}, {"_id": 0, "event": 1, "status": 1}).to_list(None)
        return owner, agent, sold.status_code, rows

    owner, agent, sold, rows = with_governance(monkeypatch, scenario)
    assert sold == 200, sold
    assert rows, "no deliveries"
    assert cap.messages, rows
    sent = [(m.to, m.subject) for m in cap.messages]
    assert (owner, "New cover on 2020 Toyota Hilux") in sent or any(s.startswith("New cover on") and t == owner
                                                                   for t, s in sent)
    assert any(t == owner and s.startswith("Cover raised on") for t, s in sent)
    assert any(t == agent and s.startswith("Your cover was declined") for t, s in sent)
    assert any(t == agent and s.startswith("Your cover was accepted") for t, s in sent)
    assert not any(t == owner and "120,000" in m.text for m, (t, s) in zip(cap.messages, sent))  # switched off
    assert all(r["status"] == "accepted" for r in rows), rows
    for m in cap.messages:
        assert "https://app.tradeapp.example/" in m.html and not [w for w in BANNED if w in m.text]


@db_only
def test_no_cover_email_while_the_layer_is_off(monkeypatch):
    mail, _ = _on(monkeypatch)
    monkeypatch.delenv("NOTIFICATIONS_ENABLED")

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await api.post("/api/submissions/sub-b/covers", headers=auth(tokens["a"]), json={"price_zar": 100000})
        return await db.notification_deliveries.count_documents({})

    assert with_governance(monkeypatch, scenario) == 0 and mail.sent == []
