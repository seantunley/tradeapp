"""A cover sent from another session must invalidate the owner's list and detail."""
import docstore
import governance

from test_api_core import RECENT, auth, pytestmark, run  # noqa: F401


def test_live_received_covers(monkeypatch):
    async def scenario(api, tokens, db):
        monkeypatch.setattr(docstore, "AUDIT_HOOK", governance.change_entries)
        await db.users.update_one({"id": "ub"}, {"$set": {"is_cover_agent": True}})
        car = {"dealership_id": "DA", "dealer_id": "ua", "status": "priced", "created_at": RECENT,
               "year": 2010, "make_name": "Land Rover", "model_name": "Freelander"}
        await db.submissions.insert_many([{**car, "id": sid} for sid in ("open-car", "old-car")])
        await db.cover_offers.insert_many([
            {"id": state, "status": state, "submission_id": "old-car", "price_zar": 90000,
             "agent_user_id": state} for state in ("declined", "cancelled")
        ])
        owner, agent = auth(tokens["a"]), auth(tokens["b"])
        path = "/api/submissions/open-car/covers"

        async def book():
            result = await api.get(path + "?activity=1", headers=owner)
            assert result.status_code == 200, result.text
            return result.json()

        first = await book()
        assert first["counts"] == {"all": 0, "open": 0}
        previous = first["change_version"]
        for amount in (50000, 62000):
            write = await api.post(path, headers=agent, json={"price_zar": amount})
            assert write.status_code == 200, write.text
            version = (await api.get("/api/changes", headers=owner)).json()["dealer_version"]
            assert version and version != previous
            current = await book()
            assert current["change_version"] == version
            assert current["counts"] == {"all": 1, "open": 1}
            assert current["covers"][0]["price_zar"] == amount
            page = await api.post("/api/vehicle-page", headers=owner,
                                  json={"sort": "covers", "direction": -1, "q": "Freelander"})
            rows = page.json()["submissions"]
            assert [(r["id"], r["open_cover_count"]) for r in rows] == [("open-car", 1), ("old-car", 0)]
            assert rows[0]["top_cover_zar"] == amount
            previous = version

    run(monkeypatch, scenario)


def test_live_outcome_snapshot_is_read_only(monkeypatch):
    from unittest.mock import AsyncMock
    from routes import stats

    async def scenario(api, tokens, db):
        sweep = AsyncMock()
        monkeypatch.setattr(stats, "auto_expire_pending_deal_outcomes", sweep)
        response = await api.get("/api/stats/deal-outcomes/list?snapshot=1", headers=auth(tokens["a"]))
        assert response.status_code == 200 and response.json()["change_version"]
        sweep.assert_not_awaited()

    run(monkeypatch, scenario)
