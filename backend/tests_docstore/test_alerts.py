"""#449 alert centre and #1282 switches: every push a dealer is sent is kept in their alerts, switch on or off; a retry
never adds a second; each dealer reads and marks only their own; the old cover-outcome email choice carries over."""
from test_notifications_stage1 import _drain, db_only
from test_threat import with_governance
from test_api_core import auth

URL = "/api/notifications/preferences"


@db_only
def test_alerts_keep_every_push_and_only_the_owner_reads_them(monkeypatch):
    pushes = []

    async def scenario(api, tokens, db):
        import push_direct
        from core import alerts, notify_outbox

        async def fake_send(_db, users, data, tokens=None):
            pushes.append((tuple(users), data.get("title")))
            return {"delivered": len(users)}
        monkeypatch.setattr(push_direct, "send", fake_send)
        out = {}
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        # Both switches off: the covering dealer's lost covers, the owner's new covers.
        await api.put(URL, headers=a, json={"preferences": {"cover_lost": False}})
        await api.put(URL, headers=b, json={"preferences": {"cover_offer_received": False}})
        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        out["declined"] = (await api.post(f"/api/submissions/sub-b/covers/{placed['id']}/decline", headers=b,
                                          json={"expected_version": placed["updated_at"]})).text
        await _drain()
        # The same notice queued twice (a retried request): one alert.
        await notify_outbox.enqueue("again:1", "push", ["ua"], {"title": "Twice", "message": "m", "kind": "up"})
        await notify_outbox.enqueue("again:1", "push", ["ua"], {"title": "Twice", "message": "m", "kind": "up"})
        out["a"] = (await api.get("/api/alerts", headers=a)).json()
        out["b"] = (await api.get("/api/alerts", headers=b)).json()
        # The next page starts after the last one shown.
        out["older"] = (await api.get("/api/alerts", headers=a,
                                      params={"before": out["a"]["items"][0]["created_at"]})).json()["items"]
        first = out["a"]["items"][0]["id"]
        out["b_marks_a"] = (await api.post("/api/alerts/read", headers=b, json={"ids": [first]})).json()
        out["a_after_b"] = (await api.get("/api/alerts/unread", headers=a)).json()
        out["a_one"] = (await api.post("/api/alerts/read", headers=a, json={"ids": [first]})).json()
        out["a_all"] = (await api.post("/api/alerts/read", headers=a, json={})).json()
        out["a_items"] = (await api.get("/api/alerts", headers=a)).json()["items"]
        out["anon"] = (await api.get("/api/alerts")).status_code
        out["count"] = await db[alerts.COLL].count_documents({"user_id": "ua"})
        return out

    out = with_governance(monkeypatch, scenario)
    assert pushes == []  # both switches off: no push at all
    assert '"ok":true' in out["declined"].replace(" ", ""), out["declined"]
    assert [i["title"] for i in out["older"]] == ["Your cover was declined"]
    assert out["a"]["items"][0]["created_at"].endswith("+00:00")  # UTC, for the app to show in SAST
    assert [(i["title"], i["kind"], i["read"]) for i in out["a"]["items"]] == [
        ("Twice", "up", False), ("Your cover was declined", "lost", False)]
    assert out["a"]["items"][1]["action_url"] == "/cover/sub-b"
    assert out["a"]["unread"] == 2 and out["a"]["more"] is False and out["count"] == 2
    assert [(i["title"], i["kind"]) for i in out["b"]["items"]] == [("New Cover Offer", "cover")]
    assert out["b_marks_a"]["unread"] == 1 and out["a_after_b"] == {"unread": 2}  # not theirs to mark
    assert out["a_one"] == {"unread": 1} and out["a_all"] == {"unread": 0}
    assert all(i["read"] for i in out["a_items"])
    assert out["anon"] == 401


@db_only
def test_the_old_cover_outcome_email_choice_carries_over(monkeypatch):
    async def scenario(api, tokens, db):
        from routes.account import carry_over_cover_outcome
        await db.users.update_one({"id": "ua"}, {"$set": {"notification_preferences": {"cover_outcome": False}}})
        await carry_over_cover_outcome()
        before_choice = (await api.get(URL, headers=auth(tokens["a"]))).json()
        await api.put(URL, headers=auth(tokens["a"]), json={"email": {"cover_lost": True}})
        await carry_over_cover_outcome()  # every start: a choice made since stays
        after_choice = (await api.get(URL, headers=auth(tokens["a"]))).json()
        never_chose = (await api.get(URL, headers=auth(tokens["b"]))).json()
        return before_choice, after_choice, never_chose

    a, chosen, b = with_governance(monkeypatch, scenario)
    assert a["preferences"]["cover_accepted"] is True and a["preferences"]["cover_lost"] is True  # the push was always on
    assert a["email"]["cover_accepted"] is False and a["email"]["cover_lost"] is False
    assert a["email_follows"]["cover_accepted"] is False
    assert chosen["email"]["cover_lost"] is True and chosen["email"]["cover_accepted"] is False
    assert b["email"]["cover_accepted"] is True and b["email_follows"]["cover_accepted"] is True  # never chose: unchanged
