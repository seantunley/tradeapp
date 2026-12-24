"""#442 and the review of #443: the car's owner declines one cover while the deal is open, exactly as they saw it;
its dealer is told (a queued push) and may give another price, which the owner is told of (a queued push, sent once,
the owner's preference applying). A declined cover can't be sold to and isn't the highest; the decline is kept in the
cover's history; once the deal is concluded, no cover is declined or re-priced; admins can't decline for a
dealership; a decline and a new price at once never leave the cover inconsistent."""
import asyncio
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_the_owner_declines_a_cover_and_its_dealer_can_price_again(monkeypatch):
    async def scenario(api, tokens, db):
        from core import notify_outbox
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        url = f"/api/submissions/sub-b/covers/{placed['id']}/decline"
        seen = {"expected_version": placed["updated_at"]}

        def sell(cover):
            return api.patch("/api/submissions/sub-b/deal", headers=b, json={
                "done": True, "sold": True, "sale_price_zar": cover["price_zar"],
                "buyer": {"kind": "cover", "cover_id": cover["id"], "expected_price_zar": cover["price_zar"],
                          "expected_version": cover["updated_at"]}})

        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": False}})
        not_manager = (await api.post(url, headers=b, json=seen)).status_code
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        r = {"not a manager": not_manager, "no version": (await api.post(url, headers=b, json={})).status_code,
             "not the owner": (await api.post(url, headers=a, json=seen)).status_code,
             "an admin": (await api.post(url, headers=auth(tokens["admin"]), json=seen)).status_code,
             "changed since seen": (await api.post(url, headers=b, json={"expected_version": "older"})).status_code}
        declined = await api.post(url, headers=b, json=seen)
        r["declined"] = (declined.status_code, declined.json()["cover"]["status"])
        r["declined again"] = (await api.post(url, headers=b, json=seen)).status_code
        r["highest"] = (await api.get("/api/submissions/sub-b", headers=b)).json()["submission"].get("highest_cover_zar")
        r["counts"] = (await api.get("/api/submissions/sub-b/covers", headers=b)).json()["counts"]
        r["sold to declined"] = (await sell(placed)).status_code
        again = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 120000})).json()["cover"]
        r["priced again"] = (again["status"], again["price_zar"],
                             [(h.get("event"), h.get("declined_by")) for h in again["history"]])
        r["told"] = sorted((row["to"][0], row["payload"]["title"], row["payload"]["action_url"],
                            row["payload"].get("pref")) for row in await db.notify_outbox.find({"channel": "push"}).to_list(None))
        import push_direct

        async def fake_send(_db, users, data, tokens=None):  # no provider in tests: delivered
            return {"delivered": len(users)}
        monkeypatch.setattr(push_direct, "send", fake_send)
        r["drained twice"] = (await notify_outbox.drain(), await notify_outbox.drain())
        r["highest after"] = (await api.get("/api/submissions/sub-b", headers=b)).json()["submission"].get(
            "highest_cover_zar")
        r["sold"] = (await sell(again)).status_code
        r["declined after the deal"] = (await api.post(url, headers=b, json={"expected_version": again["updated_at"]})).status_code
        r["priced after the deal"] = (await api.post("/api/submissions/sub-b/covers", headers=a,
                                                      json={"price_zar": 130000})).status_code
        return r

    r = run(monkeypatch, scenario)
    assert r["not a manager"] == 403 and r["counts"] == {"open": 0, "all": 1}
    assert r["no version"] == 422 and r["not the owner"] == 403 and r["an admin"] == 403
    assert r["changed since seen"] == 409
    assert r["declined"] == (200, "declined") and r["declined again"] == 409
    assert r["highest"] is None and r["sold to declined"] == 409
    assert r["priced again"] == ("active", 120000, [("declined", "ub")])  # the declined price kept, with who declined
    assert r["told"] == [("ua", "Your cover was declined", "/cover/sub-b", "cover_lost"),  # its own switch (#1282)
                         ("ub", "New Cover Offer", "/vehicle/sub-b", "cover_offer_received"),  # queued with the cover (#1444)
                         ("ub", "New price on a cover you declined", "/vehicle/sub-b", "cover_offer_received")]
    assert r["drained twice"][1] == 0                                       # each notice sent once
    assert r["highest after"] == 120000 and r["sold"] == 200
    assert r["declined after the deal"] == 409 and r["priced after the deal"] == 409


def test_a_decline_and_a_new_price_at_once_and_an_old_cover(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        url = f"/api/submissions/sub-b/covers/{placed['id']}/decline"
        declined, repriced = await asyncio.gather(
            api.post(url, headers=b, json={"expected_version": placed["updated_at"]}),
            api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 110000}))
        cover = await db.cover_offers.find_one({"id": placed["id"]}, {"_id": 0})
        old = (datetime.now(timezone.utc) - timedelta(days=20)).isoformat()
        await db.cover_offers.update_one({"id": placed["id"]}, {"$set": {"updated_at": old, "status": "active"}})
        old_cover = (await api.post(url, headers=b, json={"expected_version": old})).status_code
        return declined.status_code, repriced.status_code, cover["status"], cover["price_zar"], old_cover

    declined, repriced, status, price, old_cover = run(monkeypatch, scenario)
    # Serialised by the car's cover lock: a decline first is then re-priced (active, the new price); a new price
    # first means the decline saw an older version and is refused. Either way the cover ends active at the new price.
    assert repriced == 200 and declined in (200, 409) and (status, price) == ("active", 110000)
    assert old_cover == 200                                                 # covers have no timer (#454)


def test_the_owner_never_misses_a_cover_or_its_new_price(monkeypatch):
    """Review of #1522: the alert and the push are stored with the cover, so a server that stops right after its answer
    loses neither. A change that is undone tells nobody, a repeated request tells once, and a failed push is retried."""
    async def scenario(api, tokens, db):
        import push_direct
        from core import business_events, notify_outbox
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        pushed, working = [], False

        async def provider(_db, users, data, tokens=None):
            if not working:
                raise ConnectionError("push provider down")
            pushed.append((users, data["title"], data["message"], data["kind"], data["dealership_id"]))
            return {"delivered": len(users)}
        monkeypatch.setattr(push_direct, "send", provider)

        async def give(price):
            return (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": price})).status_code

        async def stored():  # as another process would find it: nothing has been delivered yet
            return (len((await api.get("/api/alerts", headers=b)).json()["items"]),
                    await db.notify_outbox.count_documents({"channel": "push", "status": "pending"}))

        r = {"after": []}
        for price in (100000, 105000, 95000):
            assert await give(price) == 200
            r["after"].append(await stored())
        assert await give(95000) == 200  # the answer was lost, so the app sends the same price again
        r["repeated"] = await stored()

        real = notify_outbox.enqueue

        async def boom(*_a, **_k):
            raise RuntimeError("injected")
        monkeypatch.setattr(notify_outbox, "enqueue", boom)
        try:
            await give(90000)
        except RuntimeError:
            pass
        monkeypatch.setattr(notify_outbox, "enqueue", real)
        r["alert refused"] = (await db.cover_offers.find_one({"submission_id": "sub-b"}))["price_zar"], await stored()

        async def late(*_a, **_k):
            raise RuntimeError("injected")
        monkeypatch.setattr(business_events, "emit", late)
        try:
            await give(90000)
        except RuntimeError:
            pass
        r["change undone"] = (await db.cover_offers.find_one({"submission_id": "sub-b"}))["price_zar"], await stored()

        await notify_outbox.drain()  # the provider is down: every push waits for its next try
        r["while down"] = await stored()
        working = True
        await db.notify_outbox.update_many({}, {"$set": {"next_at": "2026-01-01T00:00:00+00:00"}})
        await notify_outbox.drain(), await notify_outbox.drain()
        r["pushed"], r["left"] = sorted(pushed, key=lambda p: p[1:3]), (await stored())[1]
        r["keys"] = sorted(row["id"].split(":")[0] for row in await db.notify_outbox.find({"channel": "push"}).to_list(None))
        return r

    r = run(monkeypatch, scenario)
    assert r["after"] == [(1, 1), (2, 2), (3, 3)] and r["repeated"] == (3, 3)
    assert r["alert refused"] == (95000, (3, 3)) and r["change undone"] == (95000, (3, 3))
    assert r["while down"] == (3, 3) and r["left"] == 0
    assert [(users, title, kind, home) for users, title, _, kind, home in r["pushed"]] == [
        (["ub"], "Cover raised", "up", "DB"), (["ub"], "Cover reduced", "down", "DB"), (["ub"], "New Cover Offer", "cover", "DB")]
    assert "from R105,000 to R95,000" in r["pushed"][1][2] and r["keys"] == ["cover-changed", "cover-changed", "cover-new"]


def test_an_old_cover_without_a_status_can_be_declined(monkeypatch):
    """Review L19 (#1499). A cover from before covers had a status is open, and declining it always answered "That cover
    changed since you opened it"."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        old = {"submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 90000, "created_at": "2026-12-20T08:00:00+00:00"}
        await db.cover_offers.insert_many([{**old, "id": "none"}, {**old, "id": "null", "agent_user_id": "ux", "status": None}])
        out = []
        for cid in ("none", "null"):
            for _ in range(2):
                r = await api.post(f"/api/submissions/sub-b/covers/{cid}/decline", headers=auth(tokens["b"]),
                                   json={"expected_version": old["created_at"]})
                out.append((r.status_code, (r.json().get("cover") or {}).get("status")))
        return out

    assert run(monkeypatch, scenario) == [(200, "declined"), (409, None)] * 2
