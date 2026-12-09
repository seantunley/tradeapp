from datetime import datetime, timedelta, timezone
from test_api_core import auth, run


def test_monthly_history_sast_scope_and_deleted_car(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        now = datetime.now(timezone.utc)
        start = now.astimezone(timezone(timedelta(hours=2))).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        start = start.astimezone(timezone.utc)
        rows = [
            {"id": "in", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 1000, "created_at": start.isoformat(), "status": "declined"},
            {"id": "out", "submission_id": "sub-b", "agent_user_id": "ua", "price_zar": 2000, "created_at": (start - timedelta(seconds=1)).isoformat()},
            {"id": "future", "submission_id": "sub-b", "agent_user_id": "ua", "created_at": (now + timedelta(days=1)).isoformat()},
            {"id": "deleted", "submission_id": "deleted-car", "agent_user_id": "ua", "created_at": now.isoformat()},
            {"id": "other", "submission_id": "sub-b", "agent_user_id": "ub", "created_at": now.isoformat()},
        ]
        await db.cover_offers.insert_many(rows)
        good = await api.get("/api/cover/home-history", headers=auth(tokens["a"]))
        denied = await api.get("/api/cover/home-history", headers=auth(tokens["b"]))
        await db.cover_offers.update_one({"id": "in"}, {"$set": {"created_at": "legacy date"}})
        legacy = await api.get("/api/cover/home-history", headers=auth(tokens["a"]))
        return good, denied, legacy
    good, denied, legacy = run(monkeypatch, scenario)
    assert good.status_code == 200 and good.json()["complete"] is True
    assert good.json()["count"] == 1
    assert {r["my_cover"]["id"] for r in good.json()["recent"]} == {"in", "out"}
    assert all("vin" not in r for r in good.json()["recent"])
    assert denied.status_code == 403
    assert legacy.status_code == 200 and legacy.json()["complete"] is False
    assert legacy.json()["count"] is None

def test_sql_home_summary_matches_legacy_and_has_bounded_output(monkeypatch):
    async def scenario(api, tokens, db):
        rows = [{"id": f"offer-{i}", "submission_id": "sub-b",
                 "status": "active" if i % 2 else "declined", "price_zar": i} for i in range(1100)]
        rows += [{"id": "missing-status", "submission_id": "sub-b", "price_zar": 4000},
                 {"id": "empty-status", "submission_id": "sub-b", "price_zar": True},
                 {"id": "other", "submission_id": "different", "price_zar": 999999}]
        await db.cover_offers.insert_many(rows)
        assert await db.cover_offers.home_cover_summary(["sub-b", "absent"]) == {"sub-b": [1102, 552, 4000]}
        await db.cover_offers.update_one({"id": "missing-status"}, {"$set": {"status": False}})
        assert await db.cover_offers.home_cover_summary(["sub-b"]) is None
        from core.deals import enrich_home_cover_summary
        car = {"id": "sub-b"}
        await enrich_home_cover_summary([car])
        assert (car["cover_count"], car["open_cover_count"], car["top_cover_zar"]) == (1102, 552, 4000)
    run(monkeypatch, scenario)


def test_history_sanitizes_legacy_activity_labels_and_prices(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": {"private": "secret"}, "model_name": "a@example.com"}})
        await db.cover_offers.insert_one({"id": "offer", "submission_id": "sub-b", "agent_user_id": "ua",
                                          "created_at": datetime.now(timezone.utc).isoformat(), "price_zar": {"private": "secret"}})
        result = (await api.get("/api/cover/home-history", headers=auth(tokens["a"]))).json()
        assert result["complete"] and result["count"] == 1
        row = result["recent"][0]
        assert "make_name" not in row
        assert row["model_name"] == "[hidden]"
        assert row["my_cover"]["price_zar"] is None
        assert "secret" not in str(result)
    run(monkeypatch, scenario)


def test_history_duplicate_cover_ids_missing_ids_and_typed_car_id_parity(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        now = datetime.now(timezone.utc)
        at = (now - timedelta(seconds=1)).isoformat()
        await db.submissions.insert_many([
            {"id": "another-car", "dealer_id": "ub", "dealership_id": "DB"},
            {"id": 123, "dealer_id": "ub", "dealership_id": "DB", "make_name": "Not a string ID"},
        ])
        await db.cover_offers.insert_many([
            {"id": "duplicate", "submission_id": "sub-b", "agent_user_id": "ua", "created_at": at},
            {"id": "duplicate", "submission_id": "another-car", "agent_user_id": "ua", "created_at": at},
            {"submission_id": "sub-b", "agent_user_id": "ua", "created_at": at},
            {"submission_id": "sub-b", "agent_user_id": "ua", "created_at": at},
            {"id": "false-join", "submission_id": "123", "agent_user_id": "ua", "created_at": at},
        ])
        response = await api.get("/api/cover/home-history", headers=auth(tokens["a"]))
        assert response.status_code == 200
        data = response.json()
        assert data["complete"] and data["count"] == 2
        assert {x["my_cover"]["id"] for x in data["recent"]} == {"duplicate", None}
        assert "123" not in {x["id"] for x in data["recent"]}
        # The legacy card query can match an array ID, and page-local duplicate
        # car resolution is not a reliable basis for an exact SQL result.
        await db.submissions.insert_one({"id": "sub-b", "dealer_id": "ub", "dealership_id": "DB"})
        data = (await api.get("/api/cover/home-history", headers=auth(tokens["a"]))).json()
        assert data["legacy"] and not data["complete"] and data["count"] is None
    run(monkeypatch, scenario)


def test_history_over_1000_canonical_offers_and_noncanonical_car_fallback(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        now = datetime.now(timezone.utc)
        start = now.astimezone(timezone(timedelta(hours=2))).replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        stamp = start.isoformat()
        await db.cover_offers.insert_many([
            {"id": f"perf-{i:04}", "submission_id": "sub-b", "agent_user_id": "ua",
             "created_at": stamp, "status": ("active", "declined", "withdrawn", "accepted")[i % 4]}
            for i in range(1001)
        ])
        data = (await api.get("/api/cover/home-history", headers=auth(tokens["a"]))).json()
        assert data["complete"] and data["count"] == 1001 and len(data["recent"]) == 6
        assert [x["my_cover"]["id"] for x in data["recent"]] == [f"perf-{i:04}" for i in range(1000, 994, -1)]
        await db.submissions.update_one({"id": "sub-b"}, {"$set": {"make_name": "legacy" + chr(0) + "value"}})
        data = (await api.get("/api/cover/home-history", headers=auth(tokens["a"]))).json()
        assert data["legacy"] and not data["complete"] and data["count"] is None
    run(monkeypatch, scenario)


def test_history_set_join_ignores_unrelated_legacy_and_falls_back_for_matching_array(monkeypatch):
    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        await db.cover_offers.insert_one({
            "id": "own-cover", "submission_id": "sub-b", "agent_user_id": "ua",
            "created_at": datetime.now(timezone.utc).isoformat(),
        })
        await db.submissions.insert_many([
            {"id": ["unrelated"], "dealer_id": "ub", "dealership_id": "DB"},
            {"id": "unrelated-raw", "make_name": "legacy" + chr(0) + "value"},
        ])
        good = (await api.get("/api/cover/home-history", headers=auth(tokens["a"]))).json()
        assert good["complete"] and good["count"] == 1
        await db.submissions.insert_one({"id": ["sub-b", "other"], "dealer_id": "ub", "dealership_id": "DB"})
        legacy = (await api.get("/api/cover/home-history", headers=auth(tokens["a"]))).json()
        assert legacy["legacy"] and not legacy["complete"] and legacy["count"] is None
    run(monkeypatch, scenario)
