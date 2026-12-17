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
def test_a_switched_off_match_or_an_unreadable_switch_keeps_the_alert_and_sends_nothing(monkeypatch):
    """Review of #1288: the saved-search switch stops the push, never the alert, whether it is off when the car is
    scanned or turned off before the push goes; a switch that can't be read sends nothing."""
    from test_api_core import RECENT
    pushes = []

    async def scenario(api, tokens, db):
        import push_direct
        from core import alerts, notifications, notify_outbox, saved_searches
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)

        async def fake_send(_db, users, data, tokens=None):
            pushes.append((tuple(users), data.get("title")))
            return {"delivered": len(users)}
        monkeypatch.setattr(push_direct, "send", fake_send)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True,
                                                         "notification_preferences": {"cover_wanted": False}}})
        await db.saved_searches.insert_one({"id": "s1", "user_id": "ua", "name": "Polos", "filters": {"q": "polo"},
                                            "channels": ["Push"], "alerts": True})
        car = {"dealership_id": "DB", "model_name": "Polo", "created_at": RECENT}
        await db.submissions.insert_many([{**car, "id": "m1"}, {**car, "id": "m2"}])
        out = {"off": await saved_searches.queue_alerts("m1")}
        await notify_outbox.drain()
        await db.users.update_one({"id": "ua"}, {"$set": {"notification_preferences.cover_wanted": True}})
        out["on"] = await saved_searches.queue_alerts("m2")
        await db.users.update_one({"id": "ua"}, {"$set": {"notification_preferences.cover_wanted": False}})
        await notify_outbox.drain()  # turned off between queueing and sending
        out["matches"] = sorted(i["id"] for i in await db[alerts.COLL].find({"user_id": "ua"}).to_list(None))

        async def broken(*_a):
            raise RuntimeError("database away")
        monkeypatch.setattr(notifications, "filter_recipients_by_pref", broken)
        await notifications.send_push_gated(["ua"], "cover_lost", {"title": "Lost one", "kind": "lost"})
        out["unreadable"] = await db[alerts.COLL].count_documents({"user_id": "ua", "title": "Lost one"})
        return out

    out = with_governance(monkeypatch, scenario)
    assert out["off"] == 0 and out["on"] == 1  # nothing queued while off; one push queued while on
    assert out["matches"] == ["ua:search:m1", "ua:search:m2"]  # one alert per car either way
    assert out["unreadable"] == 1
    assert pushes == []  # no push for any of the three


@db_only
def test_an_expired_unread_alert_counts_for_nothing_before_any_new_alert(monkeypatch):
    """Review of #1288: a 91-day-old unread alert, in a process that has written no alert yet, is not in the count, the
    list or Mark all read, and the first read purges it."""
    from datetime import datetime, timedelta, timezone

    async def scenario(api, tokens, db):
        import docstore
        from core import alerts
        coll = db[alerts.COLL]
        coll._ttl.clear()  # as a fresh process: no expiry registered yet
        coll._last_purge = float("-inf")
        old = datetime.now(timezone.utc) - timedelta(days=91)
        async with docstore.transaction(db):
            await coll.insert_one({"_id": "ua:old", "id": "ua:old", "user_id": "ua", "kind": "cover", "title": "Old",
                                   "message": "", "created_at": old, "read": False})
        a = auth(tokens["a"])
        unread = (await api.get("/api/alerts/unread", headers=a)).json()
        listed = (await api.get("/api/alerts", headers=a)).json()
        left = await db[alerts.COLL].count_documents({"id": "ua:old"})
        return unread, listed, left

    unread, listed, left = with_governance(monkeypatch, scenario)
    assert unread == {"unread": 0}
    assert listed == {"items": [], "unread": 0, "more": False}
    assert left == 0  # purged by the first read, with no write first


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
