from test_api_core import RECENT, auth, run

def test_dashboard_home_scope_projection_and_cover_policy(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "status": "priced", "dealer_email": "private@example.com", "deal": {"done": None, "sale_price_zar": 999999},
            "reconditioning_items": [{"amount_zar": 900}], "market_values": {"secret": "never-return"},
        }})
        await db.submissions.insert_one({"id": "sub-a", "dealership_id": "DA", "dealer_id": "ua",
            "status": "priced", "created_at": RECENT, "make_name": "Ford", "model_name": "Ranger"})
        await db.cover_offers.insert_many([
            {"id": "c1", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 300000},
            {"id": "c2", "submission_id": "sub-b", "agent_user_id": "other", "price_zar": 400000, "status": "declined"},
        ])
        ordinary = await api.get("/api/dashboard/home", headers=auth(tokens["b"]))
        full = await api.get("/api/submissions/my", headers=auth(tokens["b"]))
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        agent = await api.get("/api/dashboard/home", headers=auth(tokens["a"]))
        queue = await api.get("/api/cover/submissions", headers=auth(tokens["a"]))
        unsigned = await api.get("/api/dashboard/home")
        return ordinary, full, agent, queue, unsigned
    ordinary, full, agent, queue, unsigned = run(monkeypatch, scenario)
    assert ordinary.status_code == full.status_code == agent.status_code == queue.status_code == 200
    assert unsigned.status_code == 401
    assert {"private", "no-store"} <= {part.strip() for part in ordinary.headers["cache-control"].split(",")}
    assert ordinary.json()["queue"] is None
    rows = ordinary.json()["mine"]["submissions"]
    assert [r["id"] for r in rows] == ["sub-b"]
    row = rows[0]
    for key in ("cover_count", "open_cover_count", "top_cover_zar", "feed_until"):
        assert row[key] == full.json()["submissions"][0][key]
    assert row["top_cover_zar"] == 300000 and row["open_cover_count"] == 1
    assert not {"vin", "dealer_email", "reconditioning_items", "market_values"} & row.keys()
    assert "sale_price_zar" not in row["deal"]
    assert [r["id"] for r in agent.json()["mine"]["submissions"]] == ["sub-a"]
    assert [r["id"] for r in agent.json()["queue"]["submissions"]] == [r["id"] for r in queue.json()["submissions"]]
    assert not agent.json()["coverage"]["history_complete"]

def test_dashboard_agent_sees_only_allowed_queue_fields(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "status": "priced", "price": 555555, "dealer_email": "private@example.com",
            "deal": {"done": None, "dealer_offer_zar": 111111},
        }})
        return await api.get("/api/dashboard/home", headers=auth(tokens["a"]))
    response = run(monkeypatch, scenario)
    assert response.status_code == 200
    rows = response.json()["queue"]["submissions"]
    assert [r["id"] for r in rows] == ["sub-b"]
    assert not {"price", "dealer_email", "deal", "dealer_offer_zar", "market_values"} & rows[0].keys()

def test_month_summary_preserves_active_membership_and_is_independent_of_display_cap(monkeypatch):
    from datetime import datetime, timedelta, timezone
    from routes import submissions
    from core.config import ARCHIVE_AFTER_DAYS

    monkeypatch.setattr(submissions, "MY_CAP", 1)

    async def scenario(api, tokens, db):
        now = datetime.now(timezone.utc)
        start = now.astimezone(timezone(timedelta(hours=2))).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        now_iso = now.isoformat()
        await db.submissions.delete_many({})
        def row(id, stamp, **extra):
            return {"id": id, "dealer_id": "ub", "dealership_id": "DB",
                    "status": "pending", "created_at": stamp, **extra}
        await db.submissions.insert_many([
            row("new", now_iso, deal={"done": True, "sold_at": start.isoformat(), "sale_price_zar": 99999}),
            row("boundary", start.isoformat(), deal={"done": True, "sold_at": (start - timedelta(seconds=1)).isoformat()}),
            row("prior", (start - timedelta(seconds=1)).isoformat(), deal={"done": True, "purchased_at": now_iso}),
            row("retracted", now_iso, retracted=True),
            row("archived", (now - timedelta(days=ARCHIVE_AFTER_DAYS + 1)).isoformat(), status="priced",
                deal={"done": True, "sold_at": now_iso}),
            row("foreign", now_iso, dealership_id="DA", dealer_id="ua", deal={"done": True, "sold_at": now_iso}),
            row("future", (now + timedelta(days=2)).isoformat()),
            row("legacy-owner", now_iso, dealership_id="", deal={"done": False}),
        ])
        reply = await api.get("/api/dashboard/home", headers=auth(tokens["b"]))
        assert reply.status_code == 200
        mine = reply.json()["mine"]
        assert mine["truncated"] and len(mine["submissions"]) == 1
        assert mine["month_summary"]["submitted"] == 3
        assert mine["month_summary"]["done"] == 2
        assert mine["month_summary"]["month"] == start.strftime("%Y-%m")
        assert reply.json()["as_of"] == mine["month_summary"]["as_of"]
        await db.submissions.update_one({"id": "new"}, {"$set": {"deal.sold_at": "unreadable legacy date"}})
        reply = await api.get("/api/dashboard/home", headers=auth(tokens["b"]))
        assert reply.json()["mine"]["month_summary"]["submitted"] == 3
        assert reply.json()["mine"]["month_summary"]["done"] is None
    run(monkeypatch, scenario)


def test_compact_board_preserves_list_cards_scope_status_and_cover_amounts(monkeypatch):
    async def scenario(api, tokens, db):
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {
            "status": "priced", "dealer_email": "private@example.invalid", "vin": "SYNTHETICVIN",
            "deal": {"done": True, "sale_price_zar": 120000, "buyer": {"kind": "stock", "name": "Private Buyer"}},
            "reconditioning_items": [{"amount_zar": 900}], "market_values": {"secret": "never-return"},
        }})
        await db.submissions.insert_one({"id": "sub-a", "dealership_id": "DA", "dealer_id": "ua",
            "status": "priced", "created_at": RECENT, "make_name": "Ford", "model_name": "Ranger"})
        await db.cover_offers.insert_many([
            {"id": "c1", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 100000, "status": "active"},
            {"id": "c2", "submission_id": "sub-b", "agent_user_id": "other", "price_zar": 110000, "status": "withdrawn"},
            {"id": "c3", "submission_id": "sub-b", "agent_user_id": "other2", "price_zar": 140000, "status": "declined"},
        ])
        legacy = (await api.get("/api/submissions/my", headers=auth(tokens["b"]))).json()["submissions"][0]
        result = await api.get("/api/submissions/board", headers=auth(tokens["b"]))
        assert result.status_code == 200 and "no-store" in result.headers["cache-control"]
        board = result.json()
        assert [r["id"] for r in board["submissions"]] == ["sub-b"]
        row = board["submissions"][0]
        for key in ("id", "status", "vin", "cover_count", "top_cover_zar", "highest_cover_zar", "feed_until"):
            assert row[key] == legacy[key]
        assert row["top_cover_zar"] == 100000 and row["highest_cover_zar"] == 110000
        assert row["deal"] == {"done": True, "sale_price_zar": 120000, "buyer": {"kind": "stock"}}
        assert not {"dealer_email", "reconditioning_items", "market_values", "top_cover_id", "top_cover_by"} & row.keys()
        assert "Private Buyer" not in str(board)
        # Legacy falsy status/missing prices trigger the old exact sorting path.
        await db.cover_offers.update_one({"id": "c1"}, {"$set": {"status": False}, "$unset": {"price_zar": ""}})
        a = (await api.get("/api/submissions/my", headers=auth(tokens["b"]))).json()["submissions"][0]
        b = (await api.get("/api/submissions/board", headers=auth(tokens["b"]))).json()["submissions"][0]
        for key in ("cover_count", "top_cover_zar", "highest_cover_zar"):
            assert a[key] == b[key]
        assert (await api.get("/api/submissions/board")).status_code == 401
    run(monkeypatch, scenario)
