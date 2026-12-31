"""#449 alert centre and #1282 switches: every push a dealer is sent is kept in their alerts, switch on or off; a retry
never adds a second; each dealer reads and marks only their own; the old cover-outcome email choice carries over."""
from test_notifications_stage1 import _drain, db_only
from test_threat import with_governance
from test_api_core import auth

URL = "/api/notifications/preferences"


@db_only
def test_cape_outbox_processes_local_matches_and_owed_audit_only(monkeypatch, tmp_path):
    from test_api_core import RECENT

    async def scenario(api, tokens, db):
        import governance
        from core import alerts, aws_development as dev, business_events, notify_outbox as box
        monkeypatch.setattr(box, "kick", lambda: None)
        await box.enqueue("copied", "saved_search_scan", "car", {})
        monkeypatch.setattr(dev, "ROOT", tmp_path)
        monkeypatch.setenv("APP_STAGE", "development")
        monkeypatch.setenv("TRADEAPP_SCALE_NAMESPACE", dev.NAMESPACE)
        monkeypatch.setenv("APP_PUBLIC_URL", dev.SITE)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.saved_searches.insert_one({"id": "s1", "user_id": "ua", "name": "Polos", "filters": {"q": "polo"},
                                            "channels": ["WhatsApp"], "alerts": True})
        await db.submissions.insert_one({"id": "car", "dealership_id": "DB", "model_name": "Polo", "created_at": RECENT})
        await box.enqueue("local", "saved_search_scan", "car", {})
        entry = governance.event_entry("report.ordered", "Fixture", entity_type="submissions", entity_id="car")
        await box.enqueue("owed", business_events.OWED_CHANNEL, None, {"entry": entry})
        await box.drain()
        await box.drain()
        assert await db[alerts.COLL].count_documents({"user_id": "ua", "kind": "match"}) == 1
        assert await db[governance.AUDIT_COLLECTION].count_documents({"id": entry["id"]}) == 1
        assert await db[box.COLL].count_documents({"id": {"$in": ["local", "owed"]}, "status": "sent"}) == 2
        copied = await db[box.COLL].find_one({"id": "copied"})
        assert copied["status"] == "pending" and copied["attempts"] == 0
        assert await box._send_rows([copied], None) == 0

    with_governance(monkeypatch, scenario)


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
        twice = {"title": "Twice", "message": "m", "kind": "up", "personal": True}
        await notify_outbox.enqueue("again:1", "push", ["ua"], twice)
        await notify_outbox.enqueue("again:1", "push", ["ua"], twice)
        out["a"] = (await api.get("/api/alerts", headers=a)).json()
        out["b"] = (await api.get("/api/alerts", headers=b)).json()
        out["about"] = {d["title"]: d["dealership_id"] for d in await db[alerts.COLL].find({}).to_list(None)}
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
    # Filed under the dealership the news is about: the covering dealer's (DA), the car's (DB); else the home one.
    assert out["about"] == {"Your cover was declined": "DA", "New Cover Offer": "DB", "Twice": "DA"}
    assert out["a"]["items"][0]["created_at"].endswith("+00:00")  # UTC, for the app to show in SAST
    assert [(i["title"], i["kind"], i["read"]) for i in out["a"]["items"]] == [
        ("Twice", "up", False), ("Your cover was declined", "lost", False)]
    assert out["a"]["items"][1]["action_url"] == "/cover/sub-b"
    assert out["a"]["unread"] == 2 and out["a"]["next"] is None and out["count"] == 2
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
        out["matches"] = sorted((i["id"], i["action_url"]) for i in await db[alerts.COLL].find({"user_id": "ua"}).to_list(None))

        async def broken(*_a):
            raise RuntimeError("database away")
        monkeypatch.setattr(notifications, "filter_recipients_by_pref", broken)
        await notifications.send_push_gated(["ua"], "cover_lost", {"title": "Lost one", "kind": "lost", "dealership_id": "DA"})
        out["unreadable"] = await db[alerts.COLL].count_documents({"user_id": "ua", "title": "Lost one"})
        return out

    out = with_governance(monkeypatch, scenario)
    assert out["off"] == 0 and out["on"] == 1  # nothing queued while off; one push queued while on
    # One alert per car either way, and each of two like matches opens its own car, not the whole feed.
    assert out["matches"] == [("ua:search:m1", "/cover/m1"), ("ua:search:m2", "/cover/m2")]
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
            await coll.insert_one({"_id": "ua:old", "id": "ua:old", "user_id": "ua", "dealership_id": "DA",
                                   "kind": "cover", "title": "Old", "message": "", "created_at": old,
                                   "k": alerts._stamp(old) + "|ua:old", "read": False})
        a = auth(tokens["a"])
        unread = (await api.get("/api/alerts/unread", headers=a)).json()
        listed = (await api.get("/api/alerts", headers=a)).json()
        left = await db[alerts.COLL].count_documents({"id": "ua:old"})
        return unread, listed, left

    unread, listed, left = with_governance(monkeypatch, scenario)
    assert unread == {"unread": 0}
    assert listed == {"items": [], "unread": 0, "next": None}
    assert left == 0  # purged by the first read, with no write first


@db_only
def test_alerts_follow_the_dealerships_a_dealer_reaches_now(monkeypatch):
    """Review of #1288: an alert is filed under the dealership its news is about. A dealer who leaves that dealership,
    after the notice or before it, neither counts, lists nor marks it; back there, it is unread as it was."""
    async def scenario(api, tokens, db):
        import push_direct
        from core import notify_outbox

        async def fake_send(_db, users, data, tokens=None):
            return {"delivered": len(users)}
        monkeypatch.setattr(push_direct, "send", fake_send)
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        count = lambda: api.get("/api/alerts/unread", headers=a)  # noqa: E731
        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        await api.post(f"/api/submissions/sub-b/covers/{placed['id']}/decline", headers=b,
                       json={"expected_version": placed["updated_at"]})
        await _drain()
        out = {"at DA": (await count()).json()}
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DC"}})  # moved after the notice
        out["moved"] = ((await count()).json(), (await api.get("/api/alerts", headers=a)).json())
        out["mark all"] = (await api.post("/api/alerts/read", headers=a, json={})).json()
        # Notices about DA queued after the move, and one about DC.
        await notify_outbox.enqueue("late:1", "push", ["ua"], {"title": "About DA", "dealership_id": "DA"})
        await notify_outbox.enqueue("late:2", "push", ["ua"], {"title": "About DC", "dealership_id": "DC"})
        out["at DC"] = [i["title"] for i in (await api.get("/api/alerts", headers=a)).json()["items"]]
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DA"}})
        back = (await api.get("/api/alerts", headers=a)).json()
        out["back"] = (back["unread"], [i["title"] for i in back["items"]])
        return out

    out = with_governance(monkeypatch, scenario)
    assert out["at DA"] == {"unread": 1}
    assert out["moved"] == ({"unread": 0}, {"items": [], "unread": 0, "next": None})
    assert out["mark all"] == {"unread": 0}
    assert out["at DC"] == ["About DC"]
    assert out["back"] == (2, ["About DA", "Your cover was declined"])  # not marked read from DC


@db_only
def test_a_phone_notification_follows_the_same_dealership_rules_as_the_alert(monkeypatch):
    """Review of #1288: a dealer who leaves the dealership a notice is about gets no push when it goes, and its details
    stop opening from a push already delivered; the same recipient id both times. Trading news with no dealership
    (an old cover without its agent's dealership) is neither kept nor pushed; a personal alert keeps its home."""
    sent = []

    async def scenario(api, tokens, db):
        import push_direct
        from core import alerts, notify_outbox
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)

        async def fake_fcm(client, token, title, body, extra):
            sent.append(extra["event_id"])
            return True
        monkeypatch.setattr(push_direct, "_send_fcm", fake_fcm)
        a = auth(tokens["a"])
        await api.post("/api/register-push", headers=a, json={"platform": "android", "device_token": "phone-a"})
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        news = {"title": "Your cover was accepted", "message": "R100,000", "action_url": "/cover/sub-b", "kind": "accepted"}
        out = {}
        # Delivered while at DA, then moved: the details stop opening.
        await notify_outbox.enqueue("won:1", "push", ["ua"], {**news, "dealership_id": "DA"})
        await _drain()
        out["delivered"] = len(sent)
        url = f"/api/push/events/{sent[0]}"
        out["at DA"] = (await api.get(url, headers=a)).json()
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DC"}})
        out["after move"] = (await api.get(url, headers=a)).status_code
        # Queued at DA, moved before it goes: no push, nothing stored to open.
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DA"}})
        await notify_outbox.enqueue("won:2", "push", ["ua"], {**news, "dealership_id": "DA"})
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DC"}})
        events = await db[push_direct.EVENTS].count_documents({})
        await _drain()
        out["moved before send"] = (len(sent), await db[push_direct.EVENTS].count_documents({}) - events)
        # No dealership on the news, null or (as queued before the field existed) absent: no alert, no push.
        await notify_outbox.enqueue("won:3", "push", ["ua"], {**news, "title": "Unknown", "dealership_id": None})
        await notify_outbox.enqueue("won:4", "push", ["ua"], {**news, "title": "Pre-upgrade"})
        await _drain()
        out["unknown"] = (len(sent), await db[alerts.COLL].count_documents({"title": {"$in": ["Unknown", "Pre-upgrade"]}}))
        # An event stored before the field existed: its details don't open, wherever the dealer is.
        await db[push_direct.EVENTS].insert_one({"id": "old-1", "user_ids": ["ua"], "data": news})
        out["old event"] = (await api.get("/api/push/events/old-1", headers=a)).status_code
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DA"}})
        out["old event at DA"] = (await api.get("/api/push/events/old-1", headers=a)).status_code
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DC"}})
        # A message its sender marks personal (a reward): pushed, opens, and filed under the home dealership.
        await notify_outbox.enqueue("reward:1", "push", ["ua"], {"title": "Voucher issued", "message": "R500",
                                                                 "action_url": "/rewards", "personal": True})
        await _drain()
        out["personal"] = (len(sent), (await api.get(f"/api/push/events/{sent[-1]}", headers=a)).json()["title"],
                           (await db[alerts.COLL].find_one({"title": "Voucher issued"}))["dealership_id"])
        return out

    out = with_governance(monkeypatch, scenario)
    assert out["delivered"] == 1
    assert out["at DA"]["title"] == "Your cover was accepted"
    assert out["after move"] == 404
    assert out["moved before send"] == (1, 0)
    assert out["unknown"] == (1, 0)
    assert out["old event"] == 404 and out["old event at DA"] == 404
    assert out["personal"] == (2, "Voucher issued", "DC")


@db_only
def test_a_saved_search_push_keeps_the_dealership_of_its_alert(monkeypatch):
    """Review of #1288: the match push carries the home dealership its alert was filed under, through the queue and
    its retries. A dealer who moves before it goes gets no push; one who moves after it arrives can't open it."""
    from test_api_core import RECENT
    sent = []

    async def scenario(api, tokens, db):
        import push_direct
        from core import alerts, notify_outbox, saved_searches
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)

        async def fake_fcm(client, token, title, body, extra):
            sent.append(extra["event_id"])
            return True
        monkeypatch.setattr(push_direct, "_send_fcm", fake_fcm)
        a = auth(tokens["a"])
        await api.post("/api/register-push", headers=a, json={"platform": "android", "device_token": "phone-a"})
        await db.dealerships.insert_one({"id": "DC", "name": "C Motors"})
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.saved_searches.insert_one({"id": "s1", "user_id": "ua", "name": "Polos", "filters": {"q": "polo"},
                                            "channels": ["Push"], "alerts": True})
        car = {"dealership_id": "DB", "model_name": "Polo", "created_at": RECENT}
        await db.submissions.insert_many([{**car, "id": "m1"}, {**car, "id": "m2"}])
        out = {"queued": await saved_searches.queue_alerts("m1")}
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DC"}})  # moved between queue and send
        await _drain()
        out["moved before send"] = len(sent)
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DA"}})
        out["queued again"] = await saved_searches.queue_alerts("m2")
        await _drain()
        out["sent"] = len(sent)
        url = f"/api/push/events/{sent[-1]}" if sent else "/api/push/events/none"
        out["opens at DA"] = (await api.get(url, headers=a)).json().get("action_url")
        await db.users.update_one({"id": "ua"}, {"$set": {"dealership_id": "DC"}})  # moved between send and open
        out["after move"] = (await api.get(url, headers=a)).status_code
        out["filed"] = sorted(r["dealership_id"] for r in await db[alerts.COLL].find({"user_id": "ua"}).to_list(None))
        return out

    out = with_governance(monkeypatch, scenario)
    assert out["queued"] == 1 and out["queued again"] == 1
    assert out["moved before send"] == 0
    assert out["sent"] == 1 and out["opens at DA"] == "/cover/m2"
    assert out["after move"] == 404
    assert out["filed"] == ["DA", "DA"]


@db_only
def test_alerts_at_one_instant_page_without_a_gap_and_reads_stay_bounded(monkeypatch):
    """Review of #1288: 31 alerts at one instant page 30 + 1 with none skipped. With 2,000 alerts the count is one SQL
    count and a page is one bounded sorted read, not the whole history."""
    from datetime import datetime, timezone

    async def scenario(api, tokens, db):
        import asyncpg
        import docstore
        from core import alerts
        a = auth(tokens["a"])
        now = datetime.now(timezone.utc)

        def row(i):
            aid = f"ua:t{i:04d}"
            return {"_id": aid, "id": aid, "user_id": "ua", "dealership_id": "DA", "kind": "cover", "title": f"t{i}",
                    "message": "", "created_at": now, "k": alerts._stamp(now) + "|" + aid, "read": False}
        async with docstore.transaction(db):
            await db[alerts.COLL].insert_many([row(i) for i in range(31)])
        first = (await api.get("/api/alerts", headers=a)).json()
        second = (await api.get("/api/alerts", headers=a, params={"before": first["next"]})).json()
        out = {"pages": (len(first["items"]), len(second["items"]), second["next"], first["unread"]),
               "ids": len({i["id"] for i in first["items"] + second["items"]})}
        async with docstore.transaction(db):
            await db[alerts.COLL].insert_many([row(i) for i in range(31, 2000)])
        rows = []
        for name in ("fetch", "fetchrow", "fetchval"):
            real = getattr(asyncpg.Connection, name)

            async def counted(self, *args, _real=real, **kw):
                got = await _real(self, *args, **kw)
                rows.append(len(got) if isinstance(got, list) else 1)
                return got
            monkeypatch.setattr(asyncpg.Connection, name, counted)
        out["count"] = await alerts.unread("ua", frozenset({"DA"}))
        out["count rows"], rows[:] = sum(rows), []
        items, _ = await alerts.page("ua", frozenset({"DA"}))
        out["page"] = (len(items), sum(rows))
        return out

    out = with_governance(monkeypatch, scenario)
    assert out["pages"] == (30, 1, None, 31) and out["ids"] == 31
    assert out["count"] == 2000 and out["count rows"] <= 3  # counted by Postgres, not loaded
    # A page is one sorted read of docstore's batch (at least 200 rows, re-checked in Python), whatever the history.
    assert out["page"][0] == 30 and out["page"][1] <= 202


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


@db_only
def test_a_search_for_cars_with_a_trust_report_hears_when_the_first_one_is_stored(monkeypatch):
    """Review L3 (#1499). A car was matched once, as it was loaded, before it could have a Trust Report, so a search for
    cars "With Trust Report" never sent an alert. The first stored report runs those searches, once for each car."""
    from routes import submission_pdfs
    from test_api_core import RECENT
    monkeypatch.setenv("STORED_DOCUMENTS_ENABLED", "1")
    monkeypatch.setenv("PDF_SEAL_ALLOW_UNSIGNED", "true")
    pushes = []

    async def scenario(api, tokens, db):
        import push_direct
        from core import notify_outbox
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)

        async def fake_send(_db, users, data, tokens=None):
            pushes.append((users[0], data["title"]))
            return {"delivered": len(users)}

        async def build(*_a, **_k):
            return b"%PDF-1.4 " + str(len(pushes)).encode()
        monkeypatch.setattr(push_direct, "send", fake_send)
        monkeypatch.setattr(submission_pdfs, "_build_valuation_pdf", build)
        await db.users.insert_one({"id": "uc", "email": "c@example.com", "role": "dealer", "dealership_id": "DA", "active": True})
        await db.users.update_many({"id": {"$in": ["ua", "uc"]}}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "created_at": RECENT, "status": "priced", "make_name": "VW", "model_name": "Polo"}})
        search = {"channels": ["Push"], "alerts": True}
        await db.saved_searches.insert_many([
            {**search, "id": "s1", "user_id": "ua", "name": "Reported Polos", "filters": {"q": "polo", "reports": "with"}},
            {**search, "id": "s2", "user_id": "ua", "name": "Reported Kias", "filters": {"q": "kia", "reports": "with"}},
            {**search, "id": "s3", "user_id": "uc", "name": "Polos", "filters": {"q": "polo"}}])
        await notify_outbox.enqueue("saved-search-scan:sub-b", "saved_search_scan", "sub-b", {})  # as when it was loaded
        await notify_outbox.drain()  # the scan
        await notify_outbox.drain()  # what it queued
        out = [list(pushes)]
        for change in ({}, {"mileage": 5}):  # the second download builds another version
            await db.submissions.update_one({"id": "sub-b"}, {"$set": {"seller_name": "A", **change}})
            pdf = await api.get("/api/submissions/sub-b/valuation.pdf", headers=auth(tokens["b"]))
            assert pdf.status_code == 200, pdf.text
            await notify_outbox.drain()  # the scan
            await notify_outbox.drain()  # what it queued
            out.append(list(pushes))
        return out, await db.stored_documents.count_documents({})

    (loaded, first, second), versions = with_governance(monkeypatch, scenario)
    assert loaded == [("uc", "New match · Polos")]
    assert first == [*loaded, ("ua", "New match · Reported Polos")]
    assert versions == 2 and second == first
