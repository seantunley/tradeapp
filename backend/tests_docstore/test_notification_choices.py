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
        # The covering dealer stops the emails about their covers' outcomes (an older app's shape: preferences only).
        await api.put(URL, headers=a, json={"preferences": {"cover_outcome": False}})
        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        await api.post(f"/api/submissions/sub-b/covers/{placed['id']}/decline", headers=b,
                       json={"expected_version": placed["updated_at"]})
        await _drain()
        out["stored"] = await db.users.find_one({"id": "ub"}, {"_id": 0, "notification_email": 1})
        return out

    out = with_governance(monkeypatch, scenario)
    first = out["first"]
    assert first["email"] == {"cover_offer_received": True}  # follows the push switch until chosen
    assert first["catalog"]["cover_offer_received"]["channels"] == ["push", "email"]
    assert first["catalog"]["cover_outcome"] == {**first["catalog"]["cover_outcome"], "channels": ["email"], "always": ["push"]}
    assert first["catalog"]["weekly_summary"]["linked"] is True
    assert out["put"]["email"] == {"cover_offer_received": False}
    assert out["put"]["preferences"]["cover_offer_received"] is True
    assert out["stored"] == {"notification_email": {"cover_offer_received": False}}
    assert cap.messages == [], [m.subject for m in cap.messages]  # neither email went
    assert any(t == "New Cover Offer" for _, t in pushes)  # the owner's push still went
