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
        await _drain()  # sent before the switch below: sending checks the switch again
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
    assert (owner, "New cover on 2020 VW Polo") in sent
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


@db_only
def test_feed_ending_email_goes_once_the_day_before_the_car_leaves_the_feed(monkeypatch):
    """sub-b was loaded a day ago with 14 days: not due. Loaded 13.5 days ago it leaves within the day: one email,
    once, with its active cover counted and the time in South African time. A dealer who switched it off gets none;
    a car whose feed restarts is due again only near its new end."""
    from datetime import datetime, timedelta, timezone
    from notifications import feed_ending
    mail, cap = _on(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        await _switch_email_on(db)
        # A quiet pass should never open the delivery register.
        with monkeypatch.context() as idle:
            idle.setattr("notifications.deliveries", None)
            none_due = await feed_ending.once()
        loaded = (datetime.now(timezone.utc) - timedelta(days=13, hours=12)).isoformat()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"created_at": loaded}})
        first, again = await feed_ending.once(), await feed_ending.once()
        # A cover given after the email was queued is counted: the count is read again when it is sent.
        await db.cover_offers.insert_one({"id": "c1", "submission_id": "sub-b", "status": "active", "price_zar": 1})
        await _drain()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"cover_relisted_at": datetime.now(timezone.utc).isoformat()}})
        restarted = await feed_ending.once()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"cover_relisted_at": loaded}})
        await db.users.update_one({"id": "ub"}, {"$set": {"notification_preferences.feed_ending": False}})
        await db.notification_deliveries.delete_many({})
        switched_off = await feed_ending.once()
        return none_due, first, again, restarted, switched_off

    none_due, first, again, restarted, switched_off = with_governance(monkeypatch, scenario)
    assert (none_due, first, again, restarted, switched_off) == (0, 1, 0, 0, 0)
    [m] = cap.messages
    assert m.to == "b@example.com" and m.subject == "2020 VW Polo leaves the live feed soon"
    assert "It has 1 active cover." in m.text and "stay valid" in m.text and " at " in m.text
    assert "https://app.tradeapp.example/vehicle/sub-b" in m.html and not [w for w in BANNED if w in m.text]
    assert "expire" not in m.text.lower()


@db_only
def test_a_dealer_who_moved_gets_no_trading_email(monkeypatch):
    """Review of PR 1138: an email body carries the car, the amounts and the other dealer's name, so it goes only to
    a dealer who still reaches the dealership it is about. Moved after queueing (same address): skipped when sent.
    Moved before: nothing queued. Back home, a cover renewed at the same price after a decline is a new offer."""
    mail, cap = _on(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        await _switch_email_on(db)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a = auth(tokens["a"])
        home = (await db.users.find_one({"id": "ub"}, {"_id": 0, "dealership_id": 1}))["dealership_id"]
        await db.dealerships.insert_one({"id": "D-elsewhere", "name": "Elsewhere Motors"})
        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        await db.users.update_one({"id": "ub"}, {"$set": {"dealership_id": "D-elsewhere"}})  # moved, same address
        await _drain()
        moved_at_send = await db.notification_deliveries.find_one({}, {"_id": 0, "status": 1, "reason": 1})
        raised = await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 110000})
        queued_while_moved = await db.notification_deliveries.count_documents({})
        await db.users.update_one({"id": "ub"}, {"$set": {"dealership_id": home}})
        # The owner declines it (straight in the table: the move above ended their sessions).
        await db.cover_offers.update_one({"id": placed["id"]}, {"$set": {"status": "declined", "declined_by": "ub"}})
        renewed = await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 110000})
        await _drain()
        return moved_at_send, raised.status_code, queued_while_moved, renewed.status_code

    moved_at_send, raised, queued_while_moved, renewed = with_governance(monkeypatch, scenario)
    assert moved_at_send == {"status": "skipped", "reason": "recipient_moved"}
    assert (raised, queued_while_moved, renewed) == (200, 1, 200)
    sent = [(m.to, m.subject) for m in cap.messages]
    assert ("b@example.com", "New cover on 2020 VW Polo") in sent  # the renewal at the same price, once home again
    assert not any(s.startswith("Cover raised") for _, s in sent)  # queued while moved: never queued at all


@db_only
def test_trading_email_needs_its_dealership_and_a_live_reach(monkeypatch):
    """Re-review of PR 1138: trading news with no dealership is never queued nor sent; and the reach check is the
    request's own: an archived account, a suspended home dealership, a security hold, or a group branch that is
    no longer live each stop it. A live group branch is reached."""
    from datetime import datetime, timedelta, timezone
    import notifications
    from core import notify_outbox
    from notifications import recipients
    mail, cap = _on(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        await _switch_email_on(db)
        home = (await db.users.find_one({"id": "ub"}, {"_id": 0, "dealership_id": 1}))["dealership_id"]
        out = {"no_binding": await notifications.email("cover_won", user_id="ub", dealership_id=None, key="k0",
                                                        data={"car": "x", "amount": "R1", "path": "/"})}
        try:
            await notifications.notify("cover_won", user_id="ub", channel="email", key="email:k1", data={})
            out["notify_without"] = "queued"
        except notifications.NotSendable:
            out["notify_without"] = "refused"
        # A row queued with its binding, whose binding is then lost (an older row): skipped when sent.
        await notifications.email("cover_won", user_id="ub", dealership_id=home, key="k2",
                                  data={"car": "x", "amount": "R1", "path": "/"})
        await db[notify_outbox.COLL].update_one({"id": "email:k2"}, {"$set": {"to": {"user": "ub"}}})
        await _drain()
        out["lost"] = await db.notification_deliveries.find_one({"id": "email:k2"}, {"_id": 0, "status": 1, "reason": 1})
        out["home"] = await recipients.reaches("ub", home)
        await db.users.update_one({"id": "ub"}, {"$set": {"archived_at": "2026-12-01T00:00:00+00:00"}})
        out["archived"] = await recipients.reaches("ub", home)
        await db.users.update_one({"id": "ub"}, {"$unset": {"archived_at": ""}})
        hold = (datetime.now(timezone.utc) + timedelta(hours=1)).isoformat()
        await db.users.update_one({"id": "ub"}, {"$set": {"security_hold_until": hold}})
        out["held"] = await recipients.reaches("ub", home)
        await db.users.update_one({"id": "ub"}, {"$unset": {"security_hold_until": ""}})
        await db.dealer_groups.insert_one({"id": "G1", "name": "Group", "dealership_ids": [home, "D-branch"]})
        await db.dealerships.insert_one({"id": "D-branch", "name": "Branch Motors"})
        await db.users.update_one({"id": "ub"}, {"$set": {"dealer_group_id": "G1"}})
        out["branch"] = await recipients.reaches("ub", "D-branch")
        await db.dealerships.update_one({"id": "D-branch"}, {"$set": {"active": False}})
        out["branch_suspended"] = await recipients.reaches("ub", "D-branch")
        await db.dealerships.update_one({"id": "D-branch"}, {"$unset": {"active": ""}})
        await db.dealerships.update_one({"id": home}, {"$set": {"active": False}})
        out["home_suspended_branch"] = await recipients.reaches("ub", "D-branch")
        out["home_suspended"] = await recipients.reaches("ub", home)
        return out

    out = with_governance(monkeypatch, scenario)
    assert (out["no_binding"], out["notify_without"]) == (None, "refused")
    assert out["lost"] == {"status": "skipped", "reason": "no_scope"}
    assert (out["home"], out["archived"], out["held"]) == (True, False, False)
    assert (out["branch"], out["branch_suspended"]) == (True, False)
    assert (out["home_suspended_branch"], out["home_suspended"]) == (False, False)
    assert cap.messages == []


@db_only
def test_feed_ending_is_checked_again_before_sending(monkeypatch):
    """Review of PR 1138: the email expires when the car leaves the feed, and a car sold or relisted before it goes
    gets nothing."""
    from datetime import datetime, timedelta, timezone
    from notifications import feed_ending
    mail, cap = _on(monkeypatch)

    async def scenario(api, tokens, db):
        await _install(api)
        await _switch_email_on(db)
        loaded = (datetime.now(timezone.utc) - timedelta(days=13, hours=12)).isoformat()
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"created_at": loaded}})
        assert await feed_ending.once() == 1
        row = await db.notification_deliveries.find_one({}, {"_id": 0, "id": 1, "expires_at": 1})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal": {"done": False, "no_deal_reason": "x"}}})
        await _drain()
        sold = await db.notification_deliveries.find_one({"id": row["id"]}, {"_id": 0, "status": 1, "reason": 1})
        await db.submissions.update_one({"id": "sub-b"}, {"$unset": {"deal": ""}})
        relist = (datetime.fromisoformat(loaded) + timedelta(hours=2)).isoformat()  # a new end, still within the day
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"cover_relisted_at": relist}})
        assert await feed_ending.once() == 1
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"cover_relisted_at": datetime.now(timezone.utc).isoformat()}})
        await _drain()
        relisted = await db.notification_deliveries.find_one({"id": {"$ne": row["id"]}}, {"_id": 0, "status": 1, "reason": 1})
        return loaded, row, sold, relisted

    loaded, row, sold, relisted = with_governance(monkeypatch, scenario)
    until = datetime.fromisoformat(loaded) + timedelta(days=14)
    assert datetime.fromisoformat(row["expires_at"]) == until  # no later than the car's last moment in the feed
    assert sold == {"status": "skipped", "reason": "no_longer_needed"}
    assert relisted == {"status": "skipped", "reason": "no_longer_needed"}
    assert cap.messages == []


def test_feed_ending_time_is_south_african():
    from notifications.feed_ending import when
    assert when("2026-12-16T12:00:00+00:00") == "Wednesday 16 December at 14:00"
