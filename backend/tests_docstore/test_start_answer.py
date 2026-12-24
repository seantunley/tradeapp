"""The session answer carries what every screen asks for first (#1444): the same as each request says on its own."""
from test_api_core import auth, pytestmark, run  # noqa: F401
from test_sec11_cookie_session import LOGIN

START = "/api/auth/me?startup=1"


async def _alert(user_id, dealership_id, key):
    from core import alerts
    await alerts.record([user_id], {"title": "Cover received", "message": "m", "dealership_id": dealership_id}, key)


def test_a_dealer_gets_the_same_switches_desk_and_count_as_from_each_request(monkeypatch):
    monkeypatch.setenv("TRADING_DESK_ENABLED", "1")
    monkeypatch.setenv("TRADING_DESK_DEALERSHIPS", "DA")

    async def scenario(api, tokens, db):
        await db.users.update_one({"id": "ua"}, {"$set": {"is_cover_agent": True}})
        for user, shop, key in (("ua", "DA", "1"), ("ua", "DA", "2"), ("ub", "DB", "3")):
            await _alert(user, shop, key)
        for who, desk, unread in (("a", {"receiving": True, "giving": True}, 2), ("b", {"receiving": False, "giving": False}, 1)):
            start = (await api.get(START, headers=auth(tokens[who]))).json()["start"]
            assert start["desk"] == desk == (await api.get("/api/trading-desk/access", headers=auth(tokens[who]))).json()
            assert {"unread": start["unread"]} == {"unread": unread} == (await api.get("/api/alerts/unread", headers=auth(tokens[who]))).json()
            assert start["features"] == (await api.get("/api/app-config")).json()["features"]
        signed = (await api.post("/api/auth/login?startup=1", json=LOGIN)).json()
        assert signed["start"] == (await api.get(START, headers=auth(signed["token"]))).json()["start"]
        # Nothing about dealers for an admin, and an app that didn't ask gets the answer it always got.
        assert set((await api.get(START, headers=auth(tokens["admin"]))).json()["start"]) == {"features"}
        assert "start" not in (await api.get("/api/auth/me", headers=auth(tokens["a"]))).json()

    run(monkeypatch, scenario)


def test_a_failed_count_never_stops_a_sign_in(monkeypatch):
    async def scenario(api, tokens, db):
        from core import alerts

        async def broken(*_):
            raise RuntimeError("alerts unavailable")

        monkeypatch.setattr(alerts, "unread", broken)
        restored = await api.get(START, headers=auth(tokens["a"]))
        signed = await api.post("/api/auth/login?startup=1", json=LOGIN)
        for answer in (restored, signed):
            assert answer.status_code == 200 and answer.json()["user"]["id"] and "start" not in answer.json()

    run(monkeypatch, scenario)
