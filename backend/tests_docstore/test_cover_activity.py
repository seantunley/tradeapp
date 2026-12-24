"""#801: placement, real revisions, capped comparisons and stale sale protection."""
from datetime import datetime, timedelta, timezone

from core.cover_activity import COVER_HISTORY_CAP, latest_revision
from test_api_core import auth, pytestmark, run  # noqa: F401


def test_cover_controls_and_small_books_skip_redundant_reads(monkeypatch, sent):
    import docstore

    async def scenario(api, tokens, db):
        await db.users.update_many({"id": {"$in": ["ua", "ub"]}}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"cover_revision": 3}})
        await db.cover_offers.insert_many([
            {"id": uid, "submission_id": "sub-b", "agent_user_id": uid, "status": status, "price_zar": price}
            for uid, status, price in [("ua", "active", 85000), ("higher", "active", 90000),
                                       ("winner", "accepted", 80000), ("old", "closed", 125000)]
        ])
        await db.user_media.insert_one({"id": "ua", "profile_pic": {
            "display": {"key": "display/" + "a" * 40, "type": "image/webp"}}})
        calls = []
        find = docstore.Collection.find

        def spy(self, *args, **kwargs):
            calls.append(self.name)
            return find(self, *args, **kwargs)

        monkeypatch.setattr(docstore.Collection, "find", spy)
        path = "/api/cover/submissions/sub-b"
        agent, owner = auth(tokens["a"]), auth(tokens["b"])
        meta = await api.get(path + "?meta=1", headers=agent)
        assert meta.status_code == 200, meta.text
        assert not {"report_orders", "stored_documents"} & set(calls)
        assert set(meta.json()) == {"my_cover", "cover_revision", "can_place_cover", "can_download_certificate"}
        assert meta.json()["my_cover"]["id"] == "ua" and meta.json()["cover_revision"] == 3
        detail = (await api.get(path, headers=agent)).json()
        assert meta.json() == {k: detail[k] for k in meta.json()}
        assert (await api.get(path + "?meta=1", headers=owner)).status_code == 403
        sent.clear()
        result = (await api.get("/api/submissions/sub-b/covers", headers=owner)).json()
        assert result["counts"] == {"open": 2, "all": 4}
        assert [c["id"] for c in result["covers"]] == ["higher", "ua", "winner", "old"]
        assert "/sub-b/people/ua/photos/" in result["covers"][1]["agent_profile_pic"]
        assert result["covers"][1]["agent_dealership_name"] == "A Motors"
        assert len(sent) == 2, sent  # who is asking, then the car, its covers and their people (#1444)
        sent.clear()
        timed = (await api.get("/api/submissions/sub-b/covers?activity=1", headers=owner)).json()
        assert len(sent) == 2 and [c["id"] for c in timed["covers"]] == ["higher", "ua", "winner", "old"] and timed["activity"]
        assert (await api.get("/api/submissions/nope/covers", headers=owner)).status_code == 404
        mine = (await api.get("/api/submissions/sub-b/covers", headers=agent)).json()
        assert [c["id"] for c in mine["covers"]] == ["ua"] and set(mine) == {"covers"}  # never another agent's
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": False}})
        assert (await api.get("/api/submissions/sub-b/covers", headers=agent)).status_code == 403

    run(monkeypatch, scenario)


def test_activity_excludes_renewals_and_refuses_to_guess_legacy_or_capped_history():
    placed = "2026-12-01T08:00:00+00:00"
    revised = "2026-12-01T09:00:00+00:00"
    renewed = "2026-12-01T10:00:00+00:00"
    base = {"created_at": placed, "updated_at": renewed, "price_zar": 90000}
    assert latest_revision({**base, "history": []}) == (None, True)
    assert latest_revision({**base, "updated_at": placed}) == (None, False)
    assert latest_revision({**base, "history": [{"price_zar": 100000, "at": None}]}) == (None, True)
    assert latest_revision({**base, "history": [
        {"price_zar": 100000, "at": placed},
        {"price_zar": 90000, "at": revised},
    ]}) == ({"at": revised, "from_zar": 100000, "to_zar": 90000}, False)
    tail = [{"price_zar": 90000, "at": revised}] * COVER_HISTORY_CAP
    assert latest_revision({**base, "history": tail}) == (None, True)


def test_desk_read_distinguishes_placement_revision_and_renewal_and_sale_remains_versioned(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        offer_url, owner, agent = "/api/submissions/sub-b/covers", auth(tokens["b"]), auth(tokens["a"])

        async def give(amount):
            r = await api.post(offer_url, headers=agent, json={"price_zar": amount})
            assert r.status_code == 200, r.text
            return r.json()["cover"]

        async def book():
            r = await api.get(offer_url, headers=owner, params={"activity": 1})
            assert r.status_code == 200, r.text
            return r.json()

        async def list_activity():
            result = await api.get("/api/submissions/my?cover_activity=1", headers=owner)
            assert result.status_code == 200
            row = next(s for s in result.json()["submissions"] if s["id"] == "sub-b")
            assert "last_price_change" not in row
            return row["last_cover_activity"]

        assert await list_activity() is None
        empty = (await book())["activity"]
        assert empty["latest_placed_at"] is None and empty["latest_revision_at"] is None
        original = await give(100000)
        assert await list_activity() == "first"
        viewed = await book()
        assert viewed["activity"]["latest_placed_at"] == original["created_at"]
        assert viewed["activity"]["latest_revision_at"] is None
        revised = await give(110000)
        assert await list_activity() == "raised"
        await give(110000)
        assert await list_activity() == "updated"
        current = await book()
        assert current["activity"]["latest_placed_at"] == original["created_at"]
        assert current["activity"]["latest_revision_at"] == revised["updated_at"]
        assert current["covers"][0]["price_revision"] == {
            "at": revised["updated_at"], "from_zar": 100000, "to_zar": 110000,
        }
        bare = (await api.get(offer_url, headers=owner)).json()
        assert "activity" not in bare and "price_revision" not in bare["covers"][0]
        blind = (await api.get(offer_url, headers=agent, params={"activity": 1})).json()
        assert set(blind) == {"covers"} and len(blind["covers"]) == 1

        async def sell(cover):
            return await api.patch("/api/submissions/sub-b/deal", headers=owner, json={
                "done": True, "sold": True, "sale_price_zar": cover["price_zar"],
                "buyer": {"kind": "cover", "cover_id": cover["id"], "expected_price_zar": cover["price_zar"],
                          "expected_version": cover["updated_at"]},
            })

        assert (await sell(viewed["covers"][0])).status_code == 409
        assert (await sell(revised)).status_code == 409  # same price, stale version after the renewal
        assert (await sell(current["covers"][0])).status_code == 200

    run(monkeypatch, scenario)


def test_list_activity_requires_a_confirmed_current_revision():
    from core.deals import _cover_activity

    start, end = "2026-12-11T06:00:00Z", "2026-12-11T07:00:00Z"
    last = {"price_zar": 95000, "created_at": start, "updated_at": start}
    assert _cover_activity(last, 2) == "new"
    last["updated_at"] = end
    assert _cover_activity(last, 2) == "updated"
    last["last_price_change"] = {"at": end, "previous": 100000, "amount": 95000}
    assert _cover_activity(last, 2) == "lowered"
    assert _cover_activity({**last, "price_zar": 120000}, 2) == "updated"


def test_a_decline_is_the_latest_event_until_the_cover_is_repriced(monkeypatch):
    """#902 review: the decline's own time decides which cover the list describes."""
    async def scenario(api, tokens, db):
        nine, ten, eleven, noon = (f"2026-12-11T{h:02}:00:00+00:00" for h in (9, 10, 11, 12))
        cover = {"submission_id": "sub-b", "status": "active", "history": []}
        await db.cover_offers.insert_one({**cover, "id": "a", "agent_user_id": "ua", "price_zar": 90000,
                                          "created_at": nine, "updated_at": nine, "status": "declined", "declined_at": eleven})

        async def latest(query="?cover_activity=1"):
            r = await api.get(f"/api/submissions/my{query}", headers=auth(tokens["b"]))
            row = next(s for s in r.json()["submissions"] if s["id"] == "sub-b")
            assert "declined_at" not in row or row["declined_at"] is None
            return row.get("last_cover_activity"), row["last_cover_at"]

        assert await latest() == ("declined", eleven)
        await db.cover_offers.insert_one({**cover, "id": "b", "agent_user_id": "ux", "price_zar": 80000,
                                          "created_at": ten, "updated_at": ten})
        assert await latest() == ("declined", eleven)
        assert await latest("") == (None, ten)  # the other lists read as before
        # As give_cover re-prices a declined cover: active again, the decline's time removed.
        await db.cover_offers.update_one({"id": "a"}, {
            "$set": {"status": "active", "price_zar": 95000, "updated_at": noon,
                     "last_price_change": {"at": noon, "previous": 90000, "amount": 95000}},
            "$unset": {"declined_at": ""}})
        assert await latest() == ("raised", noon)

    run(monkeypatch, scenario)


def test_timing_summary_includes_unshown_covers_and_compares_real_instants(monkeypatch):
    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        older = (now - timedelta(days=2)).isoformat()
        placed = (now - timedelta(hours=1)).astimezone(timezone(timedelta(hours=2))).isoformat()
        revised = now.isoformat()
        await db.cover_offers.insert_many([
            {"id": f"higher-{i}", "submission_id": "sub-b", "agent_user_id": f"dealer-{i}", "status": "active",
             "price_zar": 110000 + i, "created_at": older, "updated_at": older, "history": []}
            for i in range(100)
        ] + [{
            "id": "latest", "submission_id": "sub-b", "agent_user_id": "ua", "status": "active",
            "price_zar": 97000, "created_at": placed, "updated_at": revised,
            "history": [{"at": placed, "price_zar": 96000}],
        }])
        r = await api.get("/api/submissions/sub-b/covers", headers=auth(tokens["b"]), params={"activity": 1})
        assert r.status_code == 200, r.text
        data = r.json()
        assert len(data["covers"]) == 100 and all(c["id"] != "latest" for c in data["covers"])
        assert data["counts"] == {"open": 101, "all": 101}
        assert data["activity"] == {
            "latest_placed_at": placed, "latest_revision_at": revised,
            "placement_incomplete": False, "revision_incomplete": False, "truncated": True,
        }

    run(monkeypatch, scenario)


def test_the_accepted_cover_is_listed_past_a_hundred_closed_ones(monkeypatch):
    """#1126 review: a sold car's buyer is always in the list, however many higher covers closed, and the counts are the
    whole book's."""
    async def scenario(api, tokens, db):
        at = datetime.now(timezone.utc).isoformat()
        await db.cover_offers.insert_many([
            {"id": f"closed-{i}", "submission_id": "sub-b", "agent_user_id": f"dealer-{i}", "status": "closed",
             "price_zar": 120000 + i, "created_at": at} for i in range(100)
        ] + [{"id": "won", "submission_id": "sub-b", "agent_user_id": "ua", "status": "accepted", "price_zar": 90000,
              "created_at": at}])
        r = await api.get("/api/submissions/sub-b/covers", headers=auth(tokens["b"]))
        assert r.status_code == 200, r.text
        data = r.json()
        assert len(data["covers"]) == 100 and data["covers"][0]["id"] == "won"
        assert data["counts"] == {"open": 0, "all": 101}

    run(monkeypatch, scenario)
