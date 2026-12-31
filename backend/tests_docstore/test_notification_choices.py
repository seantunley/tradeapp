"""#1130 part E: a dealer chooses push and email separately in Profile. An item's email switch follows its push switch
until the dealer sets it; the email switch stops only the email; email-only items keep one switch; older apps that send
only `preferences` keep working."""
from test_cover_emails import _on
from test_notification_emails import _switch_email_on
from test_notifications_stage1 import _drain, _install, db_only
from test_threat import with_governance
from test_api_core import auth

URL = "/api/notifications/preferences"


@db_only
def test_push_and_email_are_chosen_separately(monkeypatch):
    mail, cap = _on(monkeypatch)
    pushes = []

    async def scenario(api, tokens, db):
        import push_direct

        async def fake_send(_db, users, data, tokens=None):
            pushes.append((tuple(users), data.get("title")))
            return {"delivered": len(users)}
        monkeypatch.setattr(push_direct, "send", fake_send)
        out = {}
        await _install(api)
        await _switch_email_on(db)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        first = (await api.get(URL, headers=b)).json()
        out["first"] = first
        # The owner keeps cover pushes but stops cover emails; unknown and linked email keys are ignored.
        out["put"] = (await api.put(URL, headers=b, json={"email": {"cover_offer_received": False, "vehicle_priced": False,
                                                                    "weekly_summary": True, "nonsense": False}})).json()
        # The covering dealer switches off news of lost covers (an older app's shape: preferences only). Its email
        # follows: neither the push nor the email goes (#1282).
        await api.put(URL, headers=a, json={"preferences": {"cover_lost": False}})
        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        await api.post(f"/api/submissions/sub-b/covers/{placed['id']}/decline", headers=b,
                       json={"expected_version": placed["updated_at"]})
        await _drain()
        out["stored"] = await db.users.find_one({"id": "ub"}, {"_id": 0, "notification_email": 1})
        return out

    out = with_governance(monkeypatch, scenario)
    first = out["first"]
    # #1282: the two cover outcomes have their own email switch, and so does a covered car's condition (#1533).
    both = {"cover_accepted": True, "cover_lost": True, "cover_completed": True}
    assert first["email"] == {"cover_offer_received": True, **both}  # follows the push switch until chosen
    assert first["email_follows"] == {"cover_offer_received": True, **both}
    assert out["put"]["email_follows"] == {"cover_offer_received": False, **both}  # set now: no longer follows
    assert first["catalog"]["cover_wanted"]["linked"] is True  # one switch for every saved-search alert
    assert first["catalog"]["cover_offer_received"]["channels"] == ["push", "email"]
    # Every push has its own switch (#1282): nothing is sent "always".
    assert not any(meta.get("always") for meta in first["catalog"].values())
    assert first["catalog"]["cover_lost"]["channels"] == first["catalog"]["cover_accepted"]["channels"] == ["push", "email"]
    assert first["catalog"]["outside_reply"]["channels"] == ["push"]
    assert "valuation_declined" not in first["catalog"]  # nothing sends it any more (#1614)
    assert first["catalog"]["weekly_summary"]["linked"] is True
    assert out["put"]["email"] == {"cover_offer_received": False, **both}
    assert out["put"]["preferences"]["cover_offer_received"] is True
    assert out["stored"] == {"notification_email": {"cover_offer_received": False}}
    assert cap.messages == [], [m.subject for m in cap.messages]  # neither email went
    assert any(t == "New Cover Offer" for _, t in pushes)  # the owner's push still went
    assert not any(t == "Your cover was declined" for _, t in pushes)  # the agent's switch stopped theirs


@db_only
def test_an_unset_email_switch_moves_with_push_and_a_set_one_stays(monkeypatch):
    """PR 1140 review. Push off with the email switch never set: the email is off too, and the reply says it follows.
    Email set on, push still off: the email goes and the push doesn't. Push on again: the set email choice stays."""
    mail, cap = _on(monkeypatch)
    pushes = []

    async def scenario(api, tokens, db):
        import push_direct

        async def fake_send(_db, users, data, tokens=None):
            pushes.append(data.get("title"))
            return {"delivered": len(users)}
        monkeypatch.setattr(push_direct, "send", fake_send)
        await _install(api)
        await _switch_email_on(db)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        off = (await api.put(URL, headers=b, json={"preferences": {"cover_offer_received": False}})).json()
        await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})
        await _drain()
        sent_while_following = len(cap.messages)
        email_on = (await api.put(URL, headers=b, json={"email": {"cover_offer_received": True}})).json()
        await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 110000})
        await _drain()
        push_on = (await api.put(URL, headers=b, json={"preferences": {"cover_offer_received": True}})).json()
        return off, sent_while_following, email_on, push_on

    off, sent_while_following, email_on, push_on = with_governance(monkeypatch, scenario)
    assert off["email"]["cover_offer_received"] is False and off["email_follows"]["cover_offer_received"] is True
    assert sent_while_following == 0
    assert email_on["preferences"]["cover_offer_received"] is False and email_on["email"]["cover_offer_received"] is True
    assert [m.subject for m in cap.messages] == ["Cover raised on 2020 VW Polo"]  # email on, push off
    assert pushes == []
    assert push_on["email"]["cover_offer_received"] is True and push_on["email_follows"]["cover_offer_received"] is False
