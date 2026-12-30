"""#1616 (owner, 30 December 2026): a car loaded by mistake closes as No deal and no figure of its dealership counts it;
and the sale of a car that closed by itself can still be recorded to a dealer who covered it."""
from datetime import datetime, timedelta, timezone

from test_api_core import auth, pytestmark, run  # noqa: F401

NOW = datetime.now(timezone.utc)
ago = lambda days: (NOW - timedelta(days=days)).isoformat()  # noqa: E731


def test_a_car_loaded_by_mistake_is_kept_but_never_counted(monkeypatch):
    async def scenario(api, tokens, db):
        from core import notify_outbox, weekly_summary
        from routes import admin_rating
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.submissions.delete_many({})
        base = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "created_at": ago(20), "priced_at": ago(20)}
        await db.submissions.insert_many([{**base, "id": "oops"}, {**base, "id": "real", "deal": {"done": False}},
                                          {**base, "id": "sold", "deal": {"done": True, "sold": True}}])
        await db.cover_offers.insert_one({"id": "c", "submission_id": "oops", "agent_user_id": "ua", "status": "active",
                                          "agent_dealership_id": "DA", "price_zar": 1000, "created_at": ago(19)})
        b, admin = auth(tokens["b"]), auth(tokens["admin"])
        me = await db.users.find_one({"id": "ub"})

        async def figures():
            get = lambda path, h: api.get(path, headers=h)  # noqa: E731
            own = (await get("/api/stats/deal-outcomes", b)).json()
            page = (await api.post("/api/stats/deal-outcomes/page", headers=b, json={"bucket": "no_deal"})).json()
            by = (await get("/api/admin/stats/deal-outcomes-by-dealer", admin)).json()["dealers"][0]
            region = (await get("/api/admin/dealer-directory/analytics?days=30", admin)).json()["current"]
            monkeypatch.setattr(admin_rating, "_cache", None)
            rated = (await get("/api/admin/dealer-rating", admin)).json()
            week = await weekly_summary.figures(me, NOW - timedelta(days=25), NOW)
            return {"own": (own["total"], own["no_deal"], own["pending"]), "page": page["counts"],
                    "by": (by["total"], by["no_deal"]), "region": (region["submissions"], region["no_deal"]),
                    "due": [d["counts"] for d in rated["dealerships"] if d["dealership_id"] == "DB"],
                    "week": (week["submitted"], week["covers_received"])}

        before = await figures()
        patch = lambda body: api.patch("/api/submissions/oops/deal", headers=b, json=body)  # noqa: E731
        closed = await patch({"done": False, "no_deal_reason": "Loaded by mistake"})
        assert closed.status_code == 200, closed.text
        after = await figures()
        kept = await db.submissions.find_one({"id": "oops"}), await db.cover_offers.find_one({"id": "c"})
        listed = (await api.post("/api/vehicle-page", headers=b, json={"outcome": "nodeal", "history": True})).json()
        await patch({"done": None})
        return before, after, kept, listed, await figures()

    before, after, (car, cover), listed, again = run(monkeypatch, scenario)
    assert before["own"] == (3, 1, 1) and after["own"] == (2, 1, 0)
    assert before["page"] == {"pending": 1, "deal_done": 1, "no_deal": 1} and after["page"] == {**before["page"], "pending": 0}
    assert (before["by"], after["by"]) == ((3, 1), (2, 1)) and (before["region"], after["region"]) == ((3, 1), (2, 1))
    assert before["week"] == (3, 1) and after["week"] == (2, 0)
    assert before["due"] != after["due"]
    assert car["deal"]["no_deal_reason"] == "Loaded by mistake" and cover["status"] == "closed"  # the record stays
    assert {c["id"] for c in listed["submissions"]} == {"oops", "real"}  # and is still in the dealer's lists
    assert again == before  # a changed outcome counts it again


def test_a_car_that_closed_by_itself_can_still_be_sold_to_a_covering_dealer(monkeypatch):
    async def scenario(api, tokens, db):
        from core import notify_outbox
        from core.deals import auto_expire_pending_deal_outcomes as sweep
        monkeypatch.setattr(notify_outbox, "kick", lambda: None)
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        await db.submissions.insert_many([
            {"id": sid, "dealership_id": "DB", "dealer_id": "ub", "status": "priced", "created_at": ago(days), "priced_at": ago(days)}
            for sid, days in (("aged", 40), ("fresh", 2))])
        cover = {"agent_user_id": "ua", "agent_dealership_id": "DA", "price_zar": 1000, "created_at": ago(39)}
        await db.cover_offers.insert_many([
            {**cover, "id": "good", "submission_id": "aged", "status": "active"},
            {**cover, "id": "other", "submission_id": "aged", "status": "active"},
            {**cover, "id": "no", "submission_id": "aged", "status": "declined"},
            {**cover, "id": "late", "submission_id": "aged", "status": "expired"},
            {**cover, "id": "gone", "submission_id": "aged", "status": "active"},
            {**cover, "id": "shut", "submission_id": "fresh", "status": "active"}])
        assert await sweep({"id": "aged"}) == 1
        await db.cover_offers.update_one({"id": "gone"}, {"$set": {"account_removed": True}})

        async def patch(sid, **body):
            return (await api.patch(f"/api/submissions/{sid}/deal", headers=auth(tokens["b"]), json=body)).status_code

        def sell(sid, cid, price=1000, sale=1100):
            return patch(sid, done=True, sold=True, sale_price_zar=sale, buyer={
                "kind": "cover", "cover_id": cid, "expected_price_zar": price, "expected_version": cover["created_at"]})
        states = lambda: db.cover_offers.find({"submission_id": "aged"}, {"_id": 0}).to_list(None)  # noqa: E731
        r = {"reopened": await patch("aged", done=None)}
        r["refused"] = [await sell("aged", c) for c in ("no", "late", "gone")] + [await sell("aged", "good", 999)]
        r["sold"] = await sell("aged", "good"), {c["id"]: c["status"] for c in await states()}
        # Only the price was wrong: cleared, and recorded again to the same dealer, who isn't told a second time.
        told = lambda: db[notify_outbox.COLL].count_documents({})  # noqa: E731
        first = await told()
        r["same"] = (await patch("aged", done=None), await sell("aged", "good", sale=1200), {c["id"]: c["status"] for c in await states()},
                     (await db.submissions.find_one({"id": "aged"}))["deal"]["sale_price_zar"],
                     await db.audit_events.count_documents({"event": "cover.accepted"}))
        assert first and await told() == first
        # The wrong dealer was picked: cleared, and recorded again to the other one.
        r["again"] = await patch("aged", done=None), await sell("aged", "other"), {c["id"]: c["status"] for c in await states()}
        # A car still in its days keeps the rule: a cover its No deal closed is chosen only after Change outcome.
        await patch("fresh", done=False, no_deal_reason="Other")
        r["fresh"] = await sell("fresh", "shut"), await patch("fresh", done=None), await sell("fresh", "shut")
        return r

    r = run(monkeypatch, scenario)
    rest = {"no": "declined", "late": "expired", "gone": "closed"}
    assert r["reopened"] == 200 and r["refused"] == [409] * 4
    assert r["sold"] == (200, {"good": "accepted", "other": "closed", **rest})
    assert r["same"] == (200, 200, {"good": "accepted", "other": "closed", **rest}, 1200, 1)
    assert r["again"] == (200, 200, {"good": "closed", "other": "accepted", **rest})
    assert r["fresh"] == (409, 200, 200)
