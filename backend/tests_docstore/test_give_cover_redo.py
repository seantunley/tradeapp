"""#460: a car whose owner declined this dealer's cover is back in Waiting, first, with the declined cover attached,
while it takes covers; a new price moves it to Given and adds no cover. #461: Given lists only covers that still
stand (open); declined, accepted, closed and expired ones are left out."""
from datetime import datetime, timezone

from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401  (pytestmark: skip without a database)


def test_a_declined_cover_comes_back_to_waiting_and_given_lists_standing_covers(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "pending", "make_name": "VW", "model_name": "Polo"}
        await db.submissions.insert_many([
            {**car, "id": "s-new", "reference": "TA-20", "created_at": datetime.now(timezone.utc).isoformat()},
            *[{**car, "id": f"s-{k}", "reference": f"TA-{k}", "created_at": RECENT}
              for k in ("accepted", "closed", "expired", "open")]])
        await db.cover_offers.insert_many([
            {"id": f"c-{k}", "submission_id": f"s-{k}", "agent_user_id": "ua", "price_zar": 1000, "status": k,
             "created_at": RECENT, "updated_at": RECENT} for k in ("accepted", "closed", "expired")]
            + [{"id": "c-open", "submission_id": "s-open", "agent_user_id": "ua", "price_zar": 1000,
                "created_at": RECENT, "updated_at": RECENT}])  # a cover from before statuses: open
        waiting = lambda: api.get("/api/cover/submissions", headers=a)  # noqa: E731
        given = lambda: api.get("/api/cover/mine", headers=a)  # noqa: E731
        ids = lambda resp: [s["id"] for s in resp.json()["submissions"]]  # noqa: E731

        placed = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        r = {"placed": (ids(await waiting()), ids(await given()))}
        await api.post(f"/api/submissions/sub-b/covers/{placed['id']}/decline", headers=b,
                       json={"expected_version": placed["updated_at"]})
        w = (await waiting()).json()["submissions"]
        r["declined"] = ([s["id"] for s in w], w[0]["my_cover"]["status"], w[0]["my_cover"]["price_zar"], ids(await given()))
        again = await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 110000})
        r["priced again"] = (again.status_code, ids(await waiting()), ids(await given()),
                             await db.cover_offers.count_documents({"submission_id": "sub-b"}))
        return r

    r = run(monkeypatch, scenario)
    assert r["placed"] == (["s-new"], ["sub-b", "s-open"])                       # Waiting holds only uncovered cars
    assert r["declined"] == (["sub-b", "s-new"], "declined", 100000, ["s-open"])  # back in Waiting, first
    assert r["priced again"] == (200, ["s-new"], ["sub-b", "s-open"], 1)          # to Given, still one cover


def test_given_follows_the_deal_and_waiting_keeps_owner_declined_cars(monkeypatch):
    """#464 review. Given lists a cover only while its car's deal is open: a stale active (or legacy, status-less)
    cover on a concluded or withdrawn car isn't standing, but one on a car past its 14 days in the feed is (#454).
    `all=1` is the full history. The agent's own swipe-decline hides a car whose owner declined their cover. A car whose
    owner declined the cover is listed even when the newest-cap would leave it out."""
    from datetime import timedelta
    import routes.cover as cover
    monkeypatch.setattr(cover, "WAITING_CAP", 1)

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a = auth(tokens["a"])
        now = datetime.now(timezone.utc)
        day = lambda n: (now - timedelta(days=n)).isoformat()  # noqa: E731
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "make_name": "VW", "model_name": "Polo"}
        await db.submissions.insert_many([
            {**car, "id": "g-done", "reference": "TA-30", "created_at": day(2), "deal": {"done": True}},
            {**car, "id": "g-retracted", "reference": "TA-31", "created_at": day(2), "retracted": True},
            {**car, "id": "g-legacy", "reference": "TA-32", "created_at": day(2), "deal": {"done": False}},
            {**car, "id": "g-day20", "reference": "TA-33", "created_at": day(20)},
            {**car, "id": "w-new", "reference": "TA-34", "created_at": day(0)},
            {**car, "id": "w-redo", "reference": "TA-35", "created_at": day(3)},
            {**car, "id": "w-dismissed", "reference": "TA-36", "created_at": day(4)}])
        cov = lambda sid, **k: {"id": f"c-{sid}", "submission_id": sid, "agent_user_id": "ua", "price_zar": 1000,  # noqa: E731
                                "created_at": day(2), "updated_at": day(2), **k}
        await db.cover_offers.insert_many([cov("g-done", status="active"), cov("g-retracted", status="active"),
                                           cov("g-legacy"), cov("g-day20", status="active"),
                                           cov("w-redo", status="declined"), cov("w-dismissed", status="declined")])
        await db.cover_declines.insert_one({"agent_user_id": "ua", "submission_id": "w-dismissed", "declined_at": day(1)})
        ids = lambda resp: [s["id"] for s in resp.json()["submissions"]]  # noqa: E731
        return (ids(await api.get("/api/cover/mine", headers=a)), sorted(ids(await api.get("/api/cover/mine?all=1", headers=a))),
                ids(await api.get("/api/cover/submissions", headers=a)))

    given, history, waiting = run(monkeypatch, scenario)
    assert given == ["g-day20"]                    # standing after day 14; concluded, withdrawn and legacy ones aren't
    assert history == ["g-day20", "g-done", "g-legacy", "g-retracted", "w-dismissed", "w-redo"]
    assert waiting == ["w-redo", "w-new"]          # owner-declined first, despite the cap of 1; the dismissed one hidden


def test_the_cover_history_comes_a_page_at_a_time(monkeypatch):
    """#464 review: GET /cover/mine?all=1 is the agent's whole history, a page at a time (page + limit, newest first,
    ties broken by id), with `has_more`: nothing repeated or skipped across pages, every outcome included."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        a = auth(tokens["a"])
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "priced", "make_name": "VW", "model_name": "Polo",
               "created_at": RECENT}
        statuses = ["accepted", "closed", "expired", "declined", "active"]
        await db.submissions.insert_many([{**car, "id": f"h-{k}", "reference": f"TA-4{i}"} for i, k in enumerate(statuses)])
        await db.cover_offers.insert_many([
            {"id": f"c-{k}", "submission_id": f"h-{k}", "agent_user_id": "ua", "price_zar": 1000, "status": k,
             "created_at": "2026-12-01T10:00:00+00:00" if i < 3 else f"2026-12-0{i}T10:00:00+00:00"}  # three tie
            for i, k in enumerate(statuses)])
        pages = []
        for p in range(3):
            body = (await api.get(f"/api/cover/mine?all=1&page={p}&limit=2", headers=a)).json()
            pages.append(([(s["id"], s["my_cover"]["status"]) for s in body["submissions"]], body["has_more"]))
        bad = (await api.get("/api/cover/mine?all=1&limit=500", headers=a)).status_code
        return pages, bad

    pages, bad = run(monkeypatch, scenario)
    seen = [row for rows, _ in pages for row in rows]
    assert [len(rows) for rows, _ in pages] == [2, 2, 1] and [more for _, more in pages] == [True, True, False]
    assert sorted(seen) == sorted({(f"h-{k}", k) for k in ["accepted", "closed", "expired", "declined", "active"]})
    assert seen[:2] == [("h-active", "active"), ("h-declined", "declined")]  # newest first
    assert bad == 422  # a page is at most 200


def test_a_swipe_counts_only_until_the_dealer_covers_the_car(monkeypatch):
    """Review S8 (#1499). A car swiped away, then covered, used to leave every tab once the owner declined the cover or a
    condition change cancelled it: the old swipe still hid it. Covering clears the swipe, a row left behind by an
    earlier cover hides nothing, and a swipe made after the owner's decline puts the car under Declined."""
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.users.update_one({"id": "ub"}, {"$set": {"is_manager": True}})
        a, b = auth(tokens["a"]), auth(tokens["b"])

        async def tabs():
            out = {}
            for name, path in {"waiting": "submissions?worklist=1&personal=1&window=40", "declined": "declined-submissions?window=40",
                               "given": "mine?window=40", "home": "submissions?worklist=1&dashboard=1&totals=1&window=8",
                               "old waiting": "submissions", "old declined": "declined-submissions",
                               "next": "submissions?queue_only=1"}.items():
                body = (await api.get("/api/cover/" + path, headers=a)).json()
                out[name] = sorted(body["ids"] if name == "next" else [s["id"] for s in body["submissions"]])
            return out

        r = {}
        await api.post("/api/cover/submissions/sub-b/decline", headers=a)
        r["swiped"] = await tabs()
        cover = (await api.post("/api/submissions/sub-b/covers", headers=a, json={"price_zar": 100000})).json()["cover"]
        r["swipe kept"] = await db.cover_declines.count_documents({})
        r["covered"] = await tabs()
        await api.post(f"/api/submissions/sub-b/covers/{cover['id']}/decline", headers=b,
                       json={"expected_version": cover["updated_at"]})
        r["owner declined"] = await tabs()
        await api.post("/api/cover/submissions/sub-b/decline", headers=a)
        r["swiped again"] = await tabs()
        # Rows left behind before this fix: a swipe older than the cover that followed it.
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"deal": {"done": False}}})
        car = {"dealership_id": "DB", "dealer_id": "ub", "status": "pending", "make_name": "VW", "model_name": "Polo",
               "created_at": RECENT}
        old, new = "2026-12-01T08:00:00+00:00", "2026-12-01T09:00:00+00:00"
        await db.submissions.insert_many([{**car, "id": f"left-{k}", "reference": f"TA-{k}"} for k in ("declined", "cancelled", "active")])
        await db.cover_offers.insert_many([{"id": f"c-{k}", "submission_id": f"left-{k}", "agent_user_id": "ua", "price_zar": 1000,
                                            "status": k, "created_at": new, "updated_at": new} for k in ("declined", "cancelled", "active")])
        await db.cover_declines.insert_many([{"agent_user_id": "ua", "submission_id": f"left-{k}", "declined_at": old}
                                             for k in ("declined", "cancelled", "active")])
        r["left behind"] = await tabs()
        return r

    r = run(monkeypatch, scenario)

    def where(state):
        got = r[state]
        assert got["waiting"] == got["home"] == got["old waiting"] == got["next"], state  # every list agrees
        assert got["declined"] == got["old declined"], state
        return got["waiting"], got["declined"], got["given"]

    assert where("swiped") == ([], ["sub-b"], [])
    assert where("covered") == ([], [], ["sub-b"]) and r["swipe kept"] == 0
    assert where("owner declined") == (["sub-b"], [], [])
    assert where("swiped again") == ([], ["sub-b"], [])
    assert where("left behind") == (["left-cancelled", "left-declined"], [], ["left-active"])
